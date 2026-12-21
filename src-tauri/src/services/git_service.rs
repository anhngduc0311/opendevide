use regex::Regex;
use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use tokio::process::Command;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileChange {
    pub path: String,
    pub relative_path: String,
    pub index_status: String,
    pub working_status: String,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
    pub label: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusResult {
    pub is_git_repo: bool,
    pub branch: String,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<GitFileChange>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffResult {
    pub original: String,
    pub modified: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitOpResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stdout: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

struct CmdOut {
    stdout: String,
    stderr: String,
    code: i32,
}

async fn run_git(cwd: &str, args: &[&str]) -> CmdOut {
    let mut cmd = Command::new("git");
    cmd.args(args).current_dir(cwd);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    match cmd.output().await {
        Ok(out) => CmdOut {
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
            code: out.status.code().unwrap_or(1),
        },
        Err(e) => CmdOut {
            stdout: String::new(),
            stderr: e.to_string(),
            code: 1,
        },
    }
}

fn map_status_label(x: char, y: char) -> String {
    if x == '?' && y == '?' {
        return "U".to_string();
    }
    if x == 'A' || y == 'A' {
        return "A".to_string();
    }
    if x == 'D' || y == 'D' {
        return "D".to_string();
    }
    if x == 'R' || y == 'R' {
        return "R".to_string();
    }
    if x == 'M' || y == 'M' {
        return "M".to_string();
    }
    if y != ' ' {
        y.to_string()
    } else if x != ' ' {
        x.to_string()
    } else {
        "M".to_string()
    }
}

pub async fn get_git_status(cwd: &str) -> GitStatusResult {
    let check = run_git(cwd, &["rev-parse", "--is-inside-work-tree"]).await;
    if check.code != 0 || check.stdout.trim() != "true" {
        return GitStatusResult {
            is_git_repo: false,
            branch: String::new(),
            ahead: 0,
            behind: 0,
            files: Vec::new(),
            error: None,
        };
    }

    let status_res = run_git(cwd, &["status", "--porcelain=v1", "-b", "-uall"]).await;
    if status_res.code != 0 {
        return GitStatusResult {
            is_git_repo: true,
            branch: String::new(),
            ahead: 0,
            behind: 0,
            files: Vec::new(),
            error: Some(status_res.stderr),
        };
    }

    let mut branch = "HEAD".to_string();
    let mut ahead = 0u32;
    let mut behind = 0u32;
    let mut files = Vec::new();

    let branch_re = Regex::new(r"^([^\s.]+)").ok();
    let ahead_re = Regex::new(r"ahead (\d+)").ok();
    let behind_re = Regex::new(r"behind (\d+)").ok();

    for line in status_res.stdout.lines().filter(|l| !l.is_empty()) {
        if let Some(header) = line.strip_prefix("## ") {
            if let Some(rest) = header.strip_prefix("No commits yet on ") {
                branch = rest.trim().to_string();
            } else if let Some(ref re) = branch_re {
                if let Some(caps) = re.captures(header) {
                    branch = caps[1].to_string();
                }
            }
            if let Some(ref re) = ahead_re {
                if let Some(caps) = re.captures(header) {
                    ahead = caps[1].parse().unwrap_or(0);
                }
            }
            if let Some(ref re) = behind_re {
                if let Some(caps) = re.captures(header) {
                    behind = caps[1].parse().unwrap_or(0);
                }
            }
            continue;
        }

        let chars: Vec<char> = line.chars().collect();
        if chars.len() < 4 {
            continue;
        }
        let x = chars[0];
        let y = chars[1];
        let mut rel_path: String = chars[3..].iter().collect::<String>().trim().to_string();
        if let Some((_, rhs)) = rel_path.rsplit_once(" -> ") {
            rel_path = rhs.trim().to_string();
        }
        if rel_path.starts_with('"') && rel_path.ends_with('"') && rel_path.len() >= 2 {
            rel_path = rel_path[1..rel_path.len() - 1].to_string();
        }

        let untracked = x == '?' && y == '?';
        let staged = !untracked && x != ' ';
        let unstaged = untracked || y != ' ';
        let full_path = PathBuf::from(cwd).join(&rel_path);

        files.push(GitFileChange {
            path: full_path.to_string_lossy().to_string(),
            relative_path: rel_path.replace('\\', "/"),
            index_status: x.to_string(),
            working_status: y.to_string(),
            staged,
            unstaged,
            untracked,
            label: map_status_label(x, y),
        });
    }

    GitStatusResult {
        is_git_repo: true,
        branch,
        ahead,
        behind,
        files,
        error: None,
    }
}

pub async fn get_git_file_diff(cwd: &str, relative_path: &str, staged: bool) -> GitDiffResult {
    let norm_rel = relative_path.replace('\\', "/");
    let head_spec = format!("HEAD:{}", norm_rel);
    let head_res = run_git(cwd, &["show", &head_spec]).await;
    let original = if head_res.code == 0 {
        head_res.stdout
    } else {
        String::new()
    };

    if staged {
        let idx_spec = format!(":{}", norm_rel);
        let idx_res = run_git(cwd, &["show", &idx_spec]).await;
        let modified = if idx_res.code == 0 {
            idx_res.stdout
        } else {
            String::new()
        };
        return GitDiffResult { original, modified };
    }

    let full_path = PathBuf::from(cwd).join(&norm_rel);
    let modified = fs::read_to_string(&full_path).unwrap_or_default();
    GitDiffResult { original, modified }
}

pub async fn git_stage(cwd: &str, relative_path: &str) -> GitOpResult {
    let res = run_git(cwd, &["add", "--", relative_path]).await;
    GitOpResult {
        success: res.code == 0,
        stdout: None,
        error: if res.code != 0 { Some(res.stderr) } else { None },
    }
}

pub async fn git_stage_all(cwd: &str) -> GitOpResult {
    let res = run_git(cwd, &["add", "-A"]).await;
    GitOpResult {
        success: res.code == 0,
        stdout: None,
        error: if res.code != 0 { Some(res.stderr) } else { None },
    }
}

pub async fn git_unstage(cwd: &str, relative_path: &str) -> GitOpResult {
    let res = run_git(cwd, &["reset", "HEAD", "--", relative_path]).await;
    GitOpResult {
        success: res.code == 0,
        stdout: None,
        error: if res.code != 0 { Some(res.stderr) } else { None },
    }
}

pub async fn git_discard(cwd: &str, relative_path: &str, untracked: bool) -> GitOpResult {
    if untracked {
        let full_path = PathBuf::from(cwd).join(relative_path);
        let res = if full_path.is_dir() {
            fs::remove_dir_all(&full_path)
        } else if full_path.exists() {
            fs::remove_file(&full_path)
        } else {
            Ok(())
        };
        return match res {
            Ok(_) => GitOpResult {
                success: true,
                stdout: None,
                error: None,
            },
            Err(e) => GitOpResult {
                success: false,
                stdout: None,
                error: Some(e.to_string()),
            },
        };
    }
    let res = run_git(cwd, &["checkout", "--", relative_path]).await;
    GitOpResult {
        success: res.code == 0,
        stdout: None,
        error: if res.code != 0 { Some(res.stderr) } else { None },
    }
}

pub async fn git_commit(cwd: &str, message: &str) -> GitOpResult {
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return GitOpResult {
            success: false,
            stdout: None,
            error: Some("Commit message cannot be empty".to_string()),
        };
    }
    let res = run_git(cwd, &["commit", "-m", trimmed]).await;
    GitOpResult {
        success: res.code == 0,
        stdout: Some(res.stdout.clone()),
        error: if res.code != 0 {
            Some(if !res.stderr.is_empty() {
                res.stderr
            } else {
                res.stdout
            })
        } else {
            None
        },
    }
}

pub async fn git_init(cwd: &str) -> GitOpResult {
    let res = run_git(cwd, &["init"]).await;
    GitOpResult {
        success: res.code == 0,
        stdout: None,
        error: if res.code != 0 { Some(res.stderr) } else { None },
    }
}
