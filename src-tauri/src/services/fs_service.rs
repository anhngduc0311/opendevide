use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub is_directory: bool,
    pub size: u64,
    pub mtime: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlatFileEntry {
    pub path: String,
    pub relative_path: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadFileResult {
    pub content: String,
    pub is_binary: bool,
    pub size: u64,
    pub eol: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub line: usize,
    pub column: usize,
    pub length: usize,
    pub line_text: String,
    pub match_text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchResult {
    pub file_path: String,
    pub relative_path: String,
    pub matches: Vec<SearchMatch>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    pub query: String,
    pub is_regex: Option<bool>,
    pub case_sensitive: Option<bool>,
    pub whole_word: Option<bool>,
    pub include_pattern: Option<String>,
    pub exclude_pattern: Option<String>,
    pub max_results: Option<usize>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceOptions {
    pub query: String,
    pub replacement: String,
    pub is_regex: Option<bool>,
    pub case_sensitive: Option<bool>,
    pub whole_word: Option<bool>,
    pub include_pattern: Option<String>,
    pub exclude_pattern: Option<String>,
    pub file_paths: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub results: Vec<FileSearchResult>,
    pub total_matches: usize,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceResult {
    pub files_changed: usize,
    pub replacements: usize,
    pub changed_paths: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceChangedPayload {
    pub root_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changed_path: Option<String>,
}

const IGNORED_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    "dist",
    "dist-electron",
    "release",
    ".next",
    ".nuxt",
    "build",
    "out",
    "coverage",
    "__pycache__",
    ".venv",
    "venv",
    "target",
    ".cache",
    ".idea",
];

const BINARY_EXTENSIONS: &[&str] = &[
    ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".ico", ".webp", ".avif", ".mp3", ".mp4", ".wav",
    ".avi", ".mov", ".mkv", ".flac", ".zip", ".tar", ".gz", ".7z", ".rar", ".jar", ".war", ".pdf",
    ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".exe", ".dll", ".so", ".dylib", ".bin",
    ".obj", ".o", ".pdb", ".node", ".woff", ".woff2", ".ttf", ".eot", ".otf", ".sqlite", ".db",
    ".asar",
];

fn is_ignored_dir(name: &str) -> bool {
    IGNORED_DIRS.iter().any(|&d| d.eq_ignore_ascii_case(name))
}

fn is_binary_ext(path: &Path) -> bool {
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        let dotted = format!(".{}", ext.to_lowercase());
        return BINARY_EXTENSIONS.contains(&dotted.as_str());
    }
    false
}

pub fn is_binary_buffer(buf: &[u8]) -> bool {
    let sample_len = buf.len().min(4096);
    buf[..sample_len].contains(&0)
}

pub fn read_directory(dir_path: &str) -> Result<Vec<FileEntry>, String> {
    let dir = PathBuf::from(dir_path);
    let read_dir = fs::read_dir(&dir).map_err(|e| e.to_string())?;
    let mut entries = Vec::new();

    for entry in read_dir.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let full_path = entry.path();
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let (size, mtime) = match fs::metadata(&full_path) {
            Ok(meta) => {
                let mtime_ms = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs_f64() * 1000.0)
                    .unwrap_or(0.0);
                (meta.len(), mtime_ms)
            }
            Err(_) => (0, 0.0),
        };
        entries.push(FileEntry {
            name,
            path: full_path.to_string_lossy().to_string(),
            is_directory: is_dir,
            size,
            mtime,
        });
    }

    entries.sort_by(|a, b| {
        b.is_directory
            .cmp(&a.is_directory)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(entries)
}

pub fn list_all_files(root_path: &str, max_files: usize) -> Vec<FlatFileEntry> {
    let root = PathBuf::from(root_path);
    let mut results = Vec::new();
    let ignored: HashSet<&str> = IGNORED_DIRS.iter().copied().collect();

    fn walk(
        current: &Path,
        root: &Path,
        max_files: usize,
        ignored: &HashSet<&str>,
        results: &mut Vec<FlatFileEntry>,
    ) {
        if results.len() >= max_files {
            return;
        }
        let Ok(entries) = fs::read_dir(current) else {
            return;
        };
        for entry in entries.flatten() {
            if results.len() >= max_files {
                return;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let path = entry.path();
            if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                if ignored.contains(name.as_str()) {
                    continue;
                }
                walk(&path, root, max_files, ignored, results);
            } else {
                let rel = path
                    .strip_prefix(root)
                    .unwrap_or(&path)
                    .to_string_lossy()
                    .replace('\\', "/");
                results.push(FlatFileEntry {
                    path: path.to_string_lossy().to_string(),
                    relative_path: rel,
                    name,
                });
            }
        }
    }

    walk(&root, &root, max_files, &ignored, &mut results);
    results
}

pub fn read_file_content(file_path: &str) -> Result<ReadFileResult, String> {
    let path = PathBuf::from(file_path);
    let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
    let size = meta.len();

    if is_binary_ext(&path) || size > 15 * 1024 * 1024 {
        return Ok(ReadFileResult {
            content: String::new(),
            is_binary: true,
            size,
            eol: "LF".to_string(),
        });
    }

    let buf = fs::read(&path).map_err(|e| e.to_string())?;
    if is_binary_buffer(&buf) {
        return Ok(ReadFileResult {
            content: String::new(),
            is_binary: true,
            size,
            eol: "LF".to_string(),
        });
    }

    let content = String::from_utf8_lossy(&buf).into_owned();
    let eol = if content.contains("\r\n") { "CRLF" } else { "LF" }.to_string();
    Ok(ReadFileResult {
        content,
        is_binary: false,
        size,
        eol,
    })
}

pub fn write_file_content(file_path: &str, content: &str) -> OpResult {
    let path = PathBuf::from(file_path);
    if let Some(parent) = path.parent() {
        if !parent.exists() {
            if let Err(e) = fs::create_dir_all(parent) {
                return OpResult {
                    success: false,
                    error: Some(e.to_string()),
                };
            }
        }
    }
    match fs::write(&path, content) {
        Ok(_) => OpResult {
            success: true,
            error: None,
        },
        Err(e) => OpResult {
            success: false,
            error: Some(e.to_string()),
        },
    }
}

pub fn create_file(file_path: &str, initial_content: &str) -> OpResult {
    let path = PathBuf::from(file_path);
    if path.exists() {
        return OpResult {
            success: false,
            error: Some("File already exists".to_string()),
        };
    }
    write_file_content(file_path, initial_content)
}

pub fn create_folder(dir_path: &str) -> OpResult {
    match fs::create_dir_all(dir_path) {
        Ok(_) => OpResult {
            success: true,
            error: None,
        },
        Err(e) => OpResult {
            success: false,
            error: Some(e.to_string()),
        },
    }
}

pub fn rename_path(old_path: &str, new_path: &str) -> OpResult {
    let from = PathBuf::from(old_path);
    let to = PathBuf::from(new_path);
    if to.exists() && from.to_string_lossy().to_lowercase() != to.to_string_lossy().to_lowercase() {
        return OpResult {
            success: false,
            error: Some("Destination already exists".to_string()),
        };
    }
    match fs::rename(&from, &to) {
        Ok(_) => OpResult {
            success: true,
            error: None,
        },
        Err(e) => OpResult {
            success: false,
            error: Some(e.to_string()),
        },
    }
}

pub fn delete_path(target_path: &str) -> OpResult {
    let path = PathBuf::from(target_path);
    if trash::delete(&path).is_ok() {
        return OpResult {
            success: true,
            error: None,
        };
    }
    let res = if path.is_dir() {
        fs::remove_dir_all(&path)
    } else {
        fs::remove_file(&path)
    };
    match res {
        Ok(_) => OpResult {
            success: true,
            error: None,
        },
        Err(e) => OpResult {
            success: false,
            error: Some(e.to_string()),
        },
    }
}

pub fn reveal_in_explorer(target_path: &str) {
    let resolved = fs::canonicalize(target_path)
        .map(|p| {
            let s = p.to_string_lossy().to_string();
            s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
        })
        .unwrap_or_else(|_| target_path.to_string());

    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer")
            .arg(format!("/select,{}", resolved))
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open")
            .args(["-R", &resolved])
            .spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(parent) = Path::new(&resolved).parent() {
            let _ = std::process::Command::new("xdg-open").arg(parent).spawn();
        }
    }
}

fn glob_to_regex(glob: &str) -> Option<Regex> {
    let parts: Vec<String> = glob
        .split(',')
        .map(|p| p.trim())
        .filter(|p| !p.is_empty())
        .map(|pattern| {
            let mut out = String::from("(^|/)");
            let chars: Vec<char> = pattern.chars().collect();
            let mut i = 0;
            while i < chars.len() {
                match chars[i] {
                    '*' => {
                        if i + 1 < chars.len() && chars[i + 1] == '*' {
                            out.push_str(".*");
                            i += 2;
                            continue;
                        } else {
                            out.push_str("[^/]*");
                        }
                    }
                    '?' => out.push('.'),
                    c if ".+^${}()|[]\\".contains(c) => {
                        out.push('\\');
                        out.push(c);
                    }
                    c => out.push(c),
                }
                i += 1;
            }
            out.push('$');
            out
        })
        .collect();
    if parts.is_empty() {
        return None;
    }
    RegexBuilder::new(&parts.join("|"))
        .case_insensitive(true)
        .build()
        .ok()
}

fn build_search_regex(
    query: &str,
    is_regex: bool,
    case_sensitive: bool,
    whole_word: bool,
) -> Result<Regex, regex::Error> {
    let mut pattern = if is_regex {
        query.to_string()
    } else {
        regex::escape(query)
    };
    if whole_word {
        pattern = format!(r"\b{}\b", pattern);
    }
    RegexBuilder::new(&pattern)
        .case_insensitive(!case_sensitive)
        .build()
}

pub fn search_workspace(root_path: &str, options: &SearchOptions) -> SearchResult {
    if options.query.is_empty() {
        return SearchResult {
            results: Vec::new(),
            total_matches: 0,
            truncated: false,
            error: None,
        };
    }

    let regex = match build_search_regex(
        &options.query,
        options.is_regex.unwrap_or(false),
        options.case_sensitive.unwrap_or(false),
        options.whole_word.unwrap_or(false),
    ) {
        Ok(r) => r,
        Err(e) => {
            return SearchResult {
                results: Vec::new(),
                total_matches: 0,
                truncated: false,
                error: Some(e.to_string()),
            };
        }
    };

    let include_re = options
        .include_pattern
        .as_deref()
        .and_then(glob_to_regex);
    let exclude_re = options
        .exclude_pattern
        .as_deref()
        .and_then(glob_to_regex);
    let max_results = options.max_results.unwrap_or(1000);

    let files = list_all_files(root_path, 8000);
    let mut results = Vec::new();
    let mut total_matches = 0;
    let mut truncated = false;

    for file in files {
        if total_matches >= max_results {
            truncated = true;
            break;
        }
        let path = Path::new(&file.path);
        if is_binary_ext(path) {
            continue;
        }
        if let Some(ref inc) = include_re {
            if !inc.is_match(&file.relative_path) {
                continue;
            }
        }
        if let Some(ref exc) = exclude_re {
            if exc.is_match(&file.relative_path) {
                continue;
            }
        }

        let Ok(meta) = fs::metadata(path) else {
            continue;
        };
        if meta.len() > 2 * 1024 * 1024 {
            continue;
        }
        let Ok(buf) = fs::read(path) else {
            continue;
        };
        if is_binary_buffer(&buf) {
            continue;
        }
        let text = String::from_utf8_lossy(&buf);
        let mut file_matches = Vec::new();

        for (idx, line) in text.lines().enumerate() {
            for m in regex.find_iter(line) {
                if m.as_str().is_empty() {
                    continue;
                }
                let col_chars = line[..m.start()].chars().count() + 1;
                let len_chars = m.as_str().chars().count();
                let truncated_line = if line.chars().count() > 300 {
                    let s: String = line.chars().take(300).collect();
                    format!("{}…", s)
                } else {
                    line.to_string()
                };
                file_matches.push(SearchMatch {
                    line: idx + 1,
                    column: col_chars,
                    length: len_chars,
                    line_text: truncated_line,
                    match_text: m.as_str().to_string(),
                });
                total_matches += 1;
                if total_matches >= max_results {
                    truncated = true;
                    break;
                }
            }
            if truncated {
                break;
            }
        }

        if !file_matches.is_empty() {
            results.push(FileSearchResult {
                file_path: file.path,
                relative_path: file.relative_path,
                matches: file_matches,
            });
        }
    }

    SearchResult {
        results,
        total_matches,
        truncated,
        error: None,
    }
}

pub fn replace_in_workspace(root_path: &str, options: &ReplaceOptions) -> ReplaceResult {
    if options.query.is_empty() {
        return ReplaceResult {
            files_changed: 0,
            replacements: 0,
            changed_paths: Vec::new(),
            error: None,
        };
    }

    let is_regex = options.is_regex.unwrap_or(false);
    let regex = match build_search_regex(
        &options.query,
        is_regex,
        options.case_sensitive.unwrap_or(false),
        options.whole_word.unwrap_or(false),
    ) {
        Ok(r) => r,
        Err(e) => {
            return ReplaceResult {
                files_changed: 0,
                replacements: 0,
                changed_paths: Vec::new(),
                error: Some(e.to_string()),
            };
        }
    };

    let target_paths: Vec<String> = match &options.file_paths {
        Some(paths) => paths.clone(),
        None => {
            let sr = search_workspace(
                root_path,
                &SearchOptions {
                    query: options.query.clone(),
                    is_regex: options.is_regex,
                    case_sensitive: options.case_sensitive,
                    whole_word: options.whole_word,
                    include_pattern: options.include_pattern.clone(),
                    exclude_pattern: options.exclude_pattern.clone(),
                    max_results: Some(5000),
                },
            );
            sr.results.into_iter().map(|r| r.file_path).collect()
        }
    };

    let mut files_changed = 0;
    let mut replacements = 0;
    let mut changed_paths = Vec::new();

    for file_path in target_paths {
        let Ok(read_res) = read_file_content(&file_path) else {
            continue;
        };
        if read_res.is_binary {
            continue;
        }
        let count = regex.find_iter(&read_res.content).count();
        if count == 0 {
            continue;
        }
        let next = if is_regex {
            regex
                .replace_all(&read_res.content, options.replacement.as_str())
                .into_owned()
        } else {
            regex
                .replace_all(&read_res.content, regex::NoExpand(options.replacement.as_str()))
                .into_owned()
        };
        if next != read_res.content && fs::write(&file_path, next).is_ok() {
            files_changed += 1;
            replacements += count;
            changed_paths.push(file_path);
        }
    }

    ReplaceResult {
        files_changed,
        replacements,
        changed_paths,
        error: None,
    }
}

struct ActiveWatcher {
    _watcher: RecommendedWatcher,
}

static WATCHER_STATE: OnceLock<Mutex<Option<ActiveWatcher>>> = OnceLock::new();

fn watcher_lock() -> &'static Mutex<Option<ActiveWatcher>> {
    WATCHER_STATE.get_or_init(|| Mutex::new(None))
}

pub fn watch_workspace(app: AppHandle, root_path: String) -> bool {
    stop_watching_workspace();
    let root = PathBuf::from(&root_path);
    if !root.exists() {
        return false;
    }

    let root_for_cb = root_path.clone();
    let root_path_buf = root.clone();
    let last_emit = Arc::new(Mutex::new(Instant::now() - Duration::from_secs(1)));

    let watcher_res = RecommendedWatcher::new(
        move |res: notify::Result<Event>| {
            let Ok(event) = res else { return };
            let mut relevant_path: Option<String> = None;
            for p in &event.paths {
                if let Ok(rel) = p.strip_prefix(&root_path_buf) {
                    if let Some(first) = rel.components().next() {
                        let seg = first.as_os_str().to_string_lossy();
                        if is_ignored_dir(&seg) {
                            continue;
                        }
                    }
                }
                relevant_path = Some(p.to_string_lossy().to_string());
                break;
            }
            if relevant_path.is_none() && !event.paths.is_empty() {
                return;
            }
            if let Ok(mut guard) = last_emit.lock() {
                if guard.elapsed() < Duration::from_millis(250) {
                    return;
                }
                *guard = Instant::now();
            }
            let _ = app.emit(
                "fs:workspace-changed",
                WorkspaceChangedPayload {
                    root_path: root_for_cb.clone(),
                    changed_path: relevant_path,
                },
            );
        },
        Config::default(),
    );

    match watcher_res {
        Ok(mut watcher) => {
            if watcher.watch(&root, RecursiveMode::Recursive).is_ok() {
                if let Ok(mut guard) = watcher_lock().lock() {
                    *guard = Some(ActiveWatcher { _watcher: watcher });
                }
                return true;
            }
            false
        }
        Err(_) => false,
    }
}

pub fn stop_watching_workspace() -> bool {
    if let Ok(mut guard) = watcher_lock().lock() {
        *guard = None;
    }
    true
}
