use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalCreateOptions {
    pub id: String,
    pub cwd: Option<String>,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
    pub profile: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalCreateResult {
    pub id: String,
    pub title: String,
    pub shell: String,
    pub mode: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalDataEvent {
    id: String,
    data: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TerminalExitEvent {
    id: String,
    exit_code: i32,
}

struct PtySession {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
}

static SESSIONS: OnceLock<Mutex<HashMap<String, Arc<Mutex<PtySession>>>>> = OnceLock::new();

fn sessions_map() -> &'static Mutex<HashMap<String, Arc<Mutex<PtySession>>>> {
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn resolve_shell(profile: Option<&str>) -> (String, Vec<String>, String) {
    #[cfg(target_os = "windows")]
    {
        if profile == Some("cmd") {
            return ("cmd.exe".to_string(), vec![], "Command Prompt".to_string());
        }
        if profile == Some("bash") {
            let candidates = [
                r"C:\Program Files\Git\bin\bash.exe",
                r"C:\Program Files (x86)\Git\bin\bash.exe",
            ];
            for p in candidates {
                if Path::new(p).exists() {
                    return (
                        p.to_string(),
                        vec!["--login".to_string(), "-i".to_string()],
                        "Git Bash".to_string(),
                    );
                }
            }
        }
        (
            "powershell.exe".to_string(),
            vec!["-NoLogo".to_string()],
            "PowerShell".to_string(),
        )
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = profile;
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_string());
        let title = Path::new(&shell)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("Shell")
            .to_string();
        (shell, vec!["-i".to_string()], title)
    }
}

pub fn create_terminal(
    app: AppHandle,
    options: TerminalCreateOptions,
) -> Result<TerminalCreateResult, String> {
    let id = options.id.clone();
    kill_terminal(&id);

    let cols = options.cols.unwrap_or(100).max(20);
    let rows = options.rows.unwrap_or(28).max(5);
    let cwd = options
        .cwd
        .filter(|p| Path::new(p).exists())
        .unwrap_or_else(|| {
            dirs::home_dir()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|| ".".to_string())
        });

    let (exe, args, title) = resolve_shell(options.profile.as_deref());
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Failed to open PTY: {}", e))?;

    let mut cmd = CommandBuilder::new(&exe);
    for arg in &args {
        cmd.arg(arg);
    }
    cmd.cwd(&cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Failed to spawn shell: {}", e))?;
    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("Failed to clone PTY reader: {}", e))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("Failed to take PTY writer: {}", e))?;

    let session = Arc::new(Mutex::new(PtySession {
        master: pair.master,
        writer,
        child,
    }));

    if let Ok(mut map) = sessions_map().lock() {
        map.insert(id.clone(), Arc::clone(&session));
    }

    let id_for_thread = id.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let data = String::from_utf8_lossy(&buf[..n]).into_owned();
                    let _ = app.emit(
                        "terminal:data",
                        TerminalDataEvent {
                            id: id_for_thread.clone(),
                            data,
                        },
                    );
                }
                Err(_) => break,
            }
        }
        let exit_code = if let Ok(mut guard) = session.lock() {
            guard
                .child
                .try_wait()
                .ok()
                .flatten()
                .map(|s| s.exit_code() as i32)
                .unwrap_or(0)
        } else {
            0
        };
        if let Ok(mut map) = sessions_map().lock() {
            map.remove(&id_for_thread);
        }
        let _ = app.emit(
            "terminal:exit",
            TerminalExitEvent {
                id: id_for_thread,
                exit_code,
            },
        );
    });

    Ok(TerminalCreateResult {
        id,
        title,
        shell: exe,
        mode: "pty".to_string(),
    })
}

pub fn write_terminal(id: &str, data: &str) {
    let session = sessions_map()
        .lock()
        .ok()
        .and_then(|m| m.get(id).cloned());
    if let Some(sess) = session {
        if let Ok(mut guard) = sess.lock() {
            let _ = guard.writer.write_all(data.as_bytes());
            let _ = guard.writer.flush();
        }
    }
}

pub fn resize_terminal(id: &str, cols: u16, rows: u16) {
    let session = sessions_map()
        .lock()
        .ok()
        .and_then(|m| m.get(id).cloned());
    if let Some(sess) = session {
        if let Ok(guard) = sess.lock() {
            let _ = guard.master.resize(PtySize {
                rows: rows.max(5),
                cols: cols.max(20),
                pixel_width: 0,
                pixel_height: 0,
            });
        }
    }
}

pub fn kill_terminal(id: &str) -> bool {
    let removed = sessions_map().lock().ok().and_then(|mut m| m.remove(id));
    if let Some(sess) = removed {
        if let Ok(mut guard) = sess.lock() {
            let _ = guard.child.kill();
        }
        return true;
    }
    false
}

pub fn kill_all_terminals() {
    let all: Vec<Arc<Mutex<PtySession>>> = sessions_map()
        .lock()
        .ok()
        .map(|mut m| m.drain().map(|(_, v)| v).collect())
        .unwrap_or_default();
    for sess in all {
        if let Ok(mut guard) = sess.lock() {
            let _ = guard.child.kill();
        }
    }
}
