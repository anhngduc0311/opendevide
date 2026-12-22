use crate::services::config_service::{load_opencode_config, load_settings};
use crate::services::fs_service::{
    read_directory, read_file_content, search_workspace, write_file_content, OpResult,
    SearchOptions,
};
use futures_util::StreamExt;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{oneshot, watch};

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatHistoryMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachedSelection {
    pub start_line: usize,
    pub end_line: usize,
    pub text: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachedContextFile {
    pub path: String,
    pub relative_path: String,
    pub content: Option<String>,
    pub is_image: Option<bool>,
    #[allow(dead_code)]
    pub mime_type: Option<String>,
    pub data_url: Option<String>,
    pub selection: Option<AttachedSelection>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunRequest {
    pub run_id: String,
    pub mode: String,
    pub model: String,
    pub provider_id: Option<String>,
    pub variant: Option<String>,
    pub workspace_path: Option<String>,
    pub messages: Vec<ChatHistoryMessage>,
    pub attached_files: Option<Vec<AttachedContextFile>>,
    pub auto_approve_commands: Option<bool>,
    pub cli_session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChangeRecord {
    pub path: String,
    pub relative_path: String,
    pub action: String,
    pub before_content: String,
    pub after_content: String,
    pub existed_before: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InlineEditParams {
    pub model: String,
    pub provider_id: Option<String>,
    pub variant: Option<String>,
    pub language: String,
    pub file_path: String,
    pub selected_code: String,
    pub surrounding_context: String,
    pub instruction: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InlineEditResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestConnectionResult {
    pub ok: bool,
    pub status: u16,
    pub latency_ms: u64,
    pub models_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub models: Option<Vec<ModelInfo>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone)]
struct PendingToolCall {
    call_id: String,
    name: String,
    arguments: String,
}

struct TurnStreamResult {
    text: String,
    reasoning: String,
    tool_calls: Vec<PendingToolCall>,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
}

struct ApiError {
    message: String,
    status: Option<u16>,
    raw_body: String,
}

static ACTIVE_RUNS: OnceLock<Mutex<HashMap<String, watch::Sender<bool>>>> = OnceLock::new();
static PENDING_APPROVALS: OnceLock<Mutex<HashMap<String, oneshot::Sender<bool>>>> =
    OnceLock::new();
static HTTP_CLIENT: OnceLock<Client> = OnceLock::new();

fn active_runs() -> &'static Mutex<HashMap<String, watch::Sender<bool>>> {
    ACTIVE_RUNS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn pending_approvals() -> &'static Mutex<HashMap<String, oneshot::Sender<bool>>> {
    PENDING_APPROVALS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn http_client() -> &'static Client {
    HTTP_CLIENT.get_or_init(|| {
        Client::builder()
            .connect_timeout(Duration::from_secs(30))
            .build()
            .unwrap_or_else(|_| Client::new())
    })
}

fn build_tools() -> Vec<Value> {
    vec![
        json!({
            "name": "list_directory",
            "description": "List files and folders inside a directory relative to the workspace root.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Relative directory path inside workspace (empty or \".\" for root)." },
                    "depth": { "type": "number", "description": "Optional max traversal depth (1 to 3, default 2)." }
                }
            }
        }),
        json!({
            "name": "read_file",
            "description": "Read a text file in the workspace with line numbers.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Relative or absolute path to the file." },
                    "start_line": { "type": "number", "description": "1-based start line (optional)." },
                    "end_line": { "type": "number", "description": "1-based end line inclusive (optional)." }
                },
                "required": ["path"]
            }
        }),
        json!({
            "name": "search_files",
            "description": "Search text or regex patterns across files in the workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Text or regex pattern to search." },
                    "is_regex": { "type": "boolean", "description": "Treat query as regular expression." },
                    "include": { "type": "string", "description": "Optional glob include filter, e.g. \"*.ts,*.tsx\"." }
                },
                "required": ["query"]
            }
        }),
        json!({
            "name": "write_file",
            "description": "Create a new file or completely overwrite an existing file inside the workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Relative file path inside workspace." },
                    "content": { "type": "string", "description": "Full file contents to write." }
                },
                "required": ["path", "content"]
            }
        }),
        json!({
            "name": "edit_file",
            "description": "Replace an exact snippet of text inside an existing workspace file.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Relative file path inside workspace." },
                    "old_text": { "type": "string", "description": "Exact existing text to replace (must uniquely match)." },
                    "new_text": { "type": "string", "description": "Replacement text." }
                },
                "required": ["path", "old_text", "new_text"]
            }
        }),
        json!({
            "name": "delete_file",
            "description": "Delete a file inside the workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Relative file path inside workspace." }
                },
                "required": ["path"]
            }
        }),
        json!({
            "name": "run_command",
            "description": "Run a shell command in the workspace root directory (PowerShell on Windows).",
            "parameters": {
                "type": "object",
                "properties": {
                    "command": { "type": "string", "description": "Command string to execute." },
                    "cwd": { "type": "string", "description": "Optional relative working directory inside workspace." }
                },
                "required": ["command"]
            }
        }),
    ]
}

fn plan_tools() -> Vec<Value> {
    build_tools()
        .into_iter()
        .filter(|t| {
            matches!(
                t.get("name").and_then(|v| v.as_str()),
                Some("list_directory" | "read_file" | "search_files")
            )
        })
        .collect()
}

fn normalize_path_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            c => out.push(c.as_os_str()),
        }
    }
    out
}

fn resolve_workspace_path(workspace_path: &str, input_path: &str) -> Result<(PathBuf, String), String> {
    let root = normalize_path_lexical(&PathBuf::from(workspace_path));
    let candidate = if Path::new(input_path).is_absolute() {
        normalize_path_lexical(&PathBuf::from(input_path))
    } else {
        let rel_in = if input_path.is_empty() { "." } else { input_path };
        normalize_path_lexical(&root.join(rel_in))
    };

    // Case-insensitive prefix check on Windows
    let root_str = root.to_string_lossy().to_string();
    let cand_str = candidate.to_string_lossy().to_string();
    let inside = if cfg!(target_os = "windows") {
        let r_low = root_str.to_lowercase();
        let c_low = cand_str.to_lowercase();
        c_low == r_low || c_low.starts_with(&format!("{}\\", r_low.trim_end_matches('\\')))
    } else {
        candidate.starts_with(&root)
    };

    if !inside {
        return Err(format!(
            "Access denied: \"{}\" is outside the active workspace.",
            input_path
        ));
    }

    let rel = if cand_str.len() <= root_str.len() {
        ".".to_string()
    } else {
        cand_str[root_str.len()..]
            .trim_start_matches(['\\', '/'])
            .replace('\\', "/")
    };

    Ok((candidate, if rel.is_empty() { ".".to_string() } else { rel }))
}

struct ProviderCreds {
    provider_id: String,
    base_url: String,
    api_key: String,
    store_option: bool,
    provider_api_mode: Option<String>,
}

fn get_provider_credentials(provider_id: Option<&str>, model_id: Option<&str>) -> ProviderCreds {
    let loaded = load_opencode_config();
    let providers = loaded
        .config
        .get("provider")
        .and_then(|v| v.as_object());

    let selected_id = match (provider_id, providers) {
        (Some(pid), Some(map)) if map.contains_key(pid) => pid.to_string(),
        (_, Some(map)) => map
            .keys()
            .next()
            .cloned()
            .unwrap_or_else(|| "openai".to_string()),
        _ => "openai".to_string(),
    };

    let provider = providers.and_then(|m| m.get(&selected_id));
    let base_url = provider
        .and_then(|p| p.pointer("/options/baseURL"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .trim_end_matches('/')
        .to_string();
    let api_key = provider
        .and_then(|p| p.pointer("/options/apiKey"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    let store_option = loaded
        .config
        .pointer("/agent/build/options/store")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let model_mode = model_id.and_then(|mid| {
        provider
            .and_then(|p| p.get("models"))
            .and_then(|m| m.get(mid))
            .and_then(|mc| mc.pointer("/options/apiMode"))
            .and_then(|v| v.as_str())
    });
    let prov_mode = provider
        .and_then(|p| p.pointer("/options/apiMode"))
        .and_then(|v| v.as_str());
    let raw_mode = model_mode.or(prov_mode);
    let provider_api_mode = match raw_mode {
        Some("responses" | "chat_completions" | "opencode_cli" | "auto") => {
            raw_mode.map(|s| s.to_string())
        }
        _ => None,
    };

    ProviderCreds {
        provider_id: selected_id,
        base_url,
        api_key,
        store_option,
        provider_api_mode,
    }
}

fn should_use_opencode_cli(settings_mode: &str, provider_mode: Option<&str>, provider_id: &str) -> bool {
    if provider_mode == Some("opencode_cli") || settings_mode == "opencode_cli" {
        return true;
    }
    if matches!(provider_mode, Some("responses" | "chat_completions")) {
        return false;
    }
    provider_id.eq_ignore_ascii_case("opencode")
}

fn resolve_use_responses_api(
    settings_mode: &str,
    provider_mode: Option<&str>,
    base_url: &str,
    provider_id: &str,
) -> bool {
    let effective = match provider_mode {
        Some(m) if m != "auto" => m,
        _ => settings_mode,
    };
    if effective == "responses" {
        return true;
    }
    if effective == "chat_completions" {
        return false;
    }
    let lower_url = base_url.to_lowercase();
    let lower_id = provider_id.to_lowercase();
    if lower_id.contains("deepseek") || lower_url.contains("deepseek.com") {
        return false;
    }
    if lower_url.contains("omniai.cc") || lower_url.contains("codex") {
        return true;
    }
    false
}

fn build_system_instructions(
    mode: &str,
    workspace_path: Option<&str>,
    attached_files: Option<&[AttachedContextFile]>,
) -> String {
    let os_name = if cfg!(target_os = "windows") {
        "win32"
    } else if cfg!(target_os = "macos") {
        "darwin"
    } else {
        "linux"
    };

    let workspace_info = match workspace_path {
        Some(wp) => format!("Active workspace root: {}\nOS: {}", wp, os_name),
        None => format!("No workspace folder is currently open.\nOS: {}", os_name),
    };

    let role_prompt = match mode {
        "build" => concat!(
            "You are OpenDevIDE AI Coding Agent running in BUILD mode inside a VS Code-style desktop IDE.\n",
            "You can inspect files, search code, create/edit/delete workspace files, and run terminal commands using your tools.\n",
            "Always read existing files before editing them. Prefer surgical edit_file calls over full write_file rewrites when modifying existing files.\n",
            "After making edits, briefly summarize what you changed and suggest verification steps if appropriate.\n",
            "Reply in the same language as the user (e.g. Vietnamese if the user writes in Vietnamese)."
        ),
        "plan" => concat!(
            "You are OpenDevIDE AI Coding Agent running in PLAN mode (read-only analysis & architecture).\n",
            "Inspect the codebase thoroughly using list_directory, read_file, and search_files, then produce a clear, actionable step-by-step implementation plan.\n",
            "Do NOT claim to have edited files. Reply in the same language as the user."
        ),
        _ => concat!(
            "You are OpenDevIDE AI Coding Assistant running in ASK mode.\n",
            "Answer coding questions clearly, concisely, and accurately using Markdown code blocks with language tags.\n",
            "Reply in the same language as the user."
        ),
    };

    let mut context_block = String::new();
    if let Some(files) = attached_files {
        if !files.is_empty() {
            let mut parts = vec!["\nAttached IDE Context:".to_string()];
            for file in files {
                if file.is_image.unwrap_or(false) {
                    parts.push(format!("\n[Attached Image: {}]", file.relative_path));
                    continue;
                }
                if let Some(ref sel) = file.selection {
                    if !sel.text.is_empty() {
                        parts.push(format!(
                            "\n--- Selection from {} (lines {}-{}) ---\n{}\n--- End Selection ---",
                            file.relative_path, sel.start_line, sel.end_line, sel.text
                        ));
                        continue;
                    }
                }
                if let Some(ref content) = file.content {
                    let snippet = if content.chars().count() > 16000 {
                        let s: String = content.chars().take(16000).collect();
                        format!("{}\n... [truncated]", s)
                    } else {
                        content.clone()
                    };
                    parts.push(format!(
                        "\n--- File: {} ---\n{}\n--- End File ---",
                        file.relative_path, snippet
                    ));
                } else if let Some(wp) = workspace_path {
                    if let Ok((full, _)) = resolve_workspace_path(wp, &file.path) {
                        if let Ok(read_res) = read_file_content(&full.to_string_lossy()) {
                            if !read_res.is_binary {
                                let snippet = if read_res.content.chars().count() > 16000 {
                                    let s: String = read_res.content.chars().take(16000).collect();
                                    format!("{}\n... [truncated]", s)
                                } else {
                                    read_res.content
                                };
                                parts.push(format!(
                                    "\n--- File: {} ---\n{}\n--- End File ---",
                                    file.relative_path, snippet
                                ));
                            }
                        }
                    }
                }
            }
            context_block = parts.join("\n");
        }
    }

    format!("{}\n\n{}{}", role_prompt, workspace_info, context_block)
}

fn list_tree_recursive(dir_path: &Path, depth: usize, current_depth: usize, lines: &mut Vec<String>) {
    if current_depth >= depth || lines.len() >= 300 {
        return;
    }
    let Ok(entries) = read_directory(&dir_path.to_string_lossy()) else {
        return;
    };
    let ignored: HashSet<&str> = [
        "node_modules",
        ".git",
        "dist",
        "dist-electron",
        "release",
        "__pycache__",
        "target",
    ]
    .into_iter()
    .collect();

    for entry in entries {
        if lines.len() >= 300 {
            break;
        }
        if entry.is_directory && ignored.contains(entry.name.as_str()) {
            continue;
        }
        let indent = "  ".repeat(current_depth);
        lines.push(format!(
            "{}{}{}",
            indent,
            if entry.is_directory { "[dir] " } else { "" },
            entry.name
        ));
        if entry.is_directory {
            list_tree_recursive(Path::new(&entry.path), depth, current_depth + 1, lines);
        }
    }
}

async fn run_shell_command(
    command: &str,
    cwd: &Path,
    cancel_rx: &mut watch::Receiver<bool>,
) -> (String, String, i32) {
    let mut cmd = if cfg!(target_os = "windows") {
        let mut c = Command::new("powershell.exe");
        c.args(["-NoLogo", "-NoProfile", "-Command", command]);
        #[cfg(target_os = "windows")]
        c.creation_flags(CREATE_NO_WINDOW);
        c
    } else {
        let mut c = Command::new("/bin/bash");
        c.args(["-c", command]);
        c
    };
    cmd.current_dir(cwd)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    let Ok(mut child) = cmd.spawn() else {
        return (String::new(), "Failed to spawn shell command".to_string(), 1);
    };

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let out_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut s) = stdout_pipe {
            let _ = tokio::io::AsyncReadExt::read_to_end(&mut s, &mut buf).await;
        }
        String::from_utf8_lossy(&buf).into_owned()
    });
    let err_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut s) = stderr_pipe {
            let _ = tokio::io::AsyncReadExt::read_to_end(&mut s, &mut buf).await;
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let status_code = tokio::select! {
        res = child.wait() => res.ok().and_then(|s| s.code()).unwrap_or(1),
        _ = tokio::time::sleep(Duration::from_secs(60)) => {
            let _ = child.kill().await;
            124
        }
        _ = cancel_rx.changed() => {
            let _ = child.kill().await;
            130
        }
    };

    let stdout = out_task.await.unwrap_or_default();
    let stderr = err_task.await.unwrap_or_default();
    (stdout, stderr, status_code)
}

async fn execute_agent_tool(
    name: &str,
    raw_args: &str,
    app: &AppHandle,
    run_id: &str,
    tool_call_id: &str,
    workspace_path: Option<&str>,
    auto_approve_commands: bool,
    cancel_rx: &mut watch::Receiver<bool>,
) -> (String, bool, Option<FileChangeRecord>) {
    let args: Value = if raw_args.trim().is_empty() {
        json!({})
    } else {
        match serde_json::from_str(raw_args) {
            Ok(v) => v,
            Err(e) => return (format!("Invalid JSON arguments: {}", e), false, None),
        }
    };

    let Some(wp) = workspace_path else {
        return (
            "Error: No workspace folder is currently open in OpenDevIDE.".to_string(),
            false,
            None,
        );
    };

    match name {
        "list_directory" => {
            let target = args.get("path").and_then(|v| v.as_str()).unwrap_or(".");
            let depth = args
                .get("depth")
                .and_then(|v| v.as_u64())
                .unwrap_or(2)
                .clamp(1, 3) as usize;
            match resolve_workspace_path(wp, target) {
                Ok((full, rel)) => {
                    let mut lines = Vec::new();
                    list_tree_recursive(&full, depth, 0, &mut lines);
                    let body = if lines.is_empty() {
                        "(empty)".to_string()
                    } else {
                        lines.join("\n")
                    };
                    (format!("Directory {}:\n{}", rel, body), true, None)
                }
                Err(e) => (format!("Tool error: {}", e), false, None),
            }
        }

        "read_file" => {
            let file_arg = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            match resolve_workspace_path(wp, file_arg) {
                Ok((full, rel)) => match read_file_content(&full.to_string_lossy()) {
                    Ok(res) => {
                        if res.is_binary {
                            return (
                                format!("File \"{}\" is a binary file and cannot be read as text.", rel),
                                false,
                                None,
                            );
                        }
                        let all_lines: Vec<&str> = res.content.lines().collect();
                        let total = all_lines.len();
                        let start_line = args
                            .get("start_line")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(1)
                            .max(1) as usize;
                        let default_end = total.min(start_line + 399);
                        let end_line = args
                            .get("end_line")
                            .and_then(|v| v.as_u64())
                            .map(|v| (v as usize).min(total))
                            .unwrap_or(default_end);
                        let numbered: Vec<String> = if start_line <= end_line && total > 0 {
                            all_lines[start_line - 1..end_line]
                                .iter()
                                .enumerate()
                                .map(|(idx, line)| format!("{}: {}", start_line + idx, line))
                                .collect()
                        } else {
                            Vec::new()
                        };
                        (
                            format!(
                                "File: {} (lines {}-{} of {})\n{}",
                                rel,
                                start_line,
                                end_line,
                                total,
                                numbered.join("\n")
                            ),
                            true,
                            None,
                        )
                    }
                    Err(e) => (format!("Tool error: {}", e), false, None),
                },
                Err(e) => (format!("Tool error: {}", e), false, None),
            }
        }

        "search_files" => {
            let query = args
                .get("query")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let res = search_workspace(
                wp,
                &SearchOptions {
                    query: query.clone(),
                    is_regex: args.get("is_regex").and_then(|v| v.as_bool()),
                    case_sensitive: Some(false),
                    whole_word: Some(false),
                    include_pattern: args
                        .get("include")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    exclude_pattern: None,
                    max_results: Some(120),
                },
            );
            if let Some(err) = res.error {
                return (format!("Search error: {}", err), false, None);
            }
            if res.total_matches == 0 {
                return (format!("No matches found for \"{}\".", query), true, None);
            }
            let formatted: Vec<String> = res
                .results
                .iter()
                .map(|f| {
                    let ms: Vec<String> = f
                        .matches
                        .iter()
                        .take(15)
                        .map(|m| format!("  L{}:{}: {}", m.line, m.column, m.line_text.trim()))
                        .collect();
                    format!("{}:\n{}", f.relative_path, ms.join("\n"))
                })
                .collect();
            (
                format!(
                    "Found {} matches{}:\n\n{}",
                    res.total_matches,
                    if res.truncated { " (truncated)" } else { "" },
                    formatted.join("\n\n")
                ),
                true,
                None,
            )
        }

        "write_file" => {
            let file_arg = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let content = args.get("content").and_then(|v| v.as_str()).unwrap_or("");
            match resolve_workspace_path(wp, file_arg) {
                Ok((full, rel)) => {
                    let existed = full.exists();
                    let before = if existed {
                        fs::read_to_string(&full).unwrap_or_default()
                    } else {
                        String::new()
                    };
                    let res = write_file_content(&full.to_string_lossy(), content);
                    if !res.success {
                        return (
                            format!("Failed to write {}: {}", rel, res.error.unwrap_or_default()),
                            false,
                            None,
                        );
                    }
                    let line_count = content.lines().count();
                    (
                        format!(
                            "{} {} ({} lines).",
                            if existed { "Updated" } else { "Created" },
                            rel,
                            line_count
                        ),
                        true,
                        Some(FileChangeRecord {
                            path: full.to_string_lossy().to_string(),
                            relative_path: rel,
                            action: "write".to_string(),
                            before_content: before,
                            after_content: content.to_string(),
                            existed_before: existed,
                        }),
                    )
                }
                Err(e) => (format!("Tool error: {}", e), false, None),
            }
        }

        "edit_file" => {
            let file_arg = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let old_text = args.get("old_text").and_then(|v| v.as_str()).unwrap_or("");
            let new_text = args.get("new_text").and_then(|v| v.as_str()).unwrap_or("");
            match resolve_workspace_path(wp, file_arg) {
                Ok((full, rel)) => {
                    if !full.exists() {
                        return (format!("File not found: {}", rel), false, None);
                    }
                    let before = match fs::read_to_string(&full) {
                        Ok(s) => s,
                        Err(e) => return (format!("Tool error: {}", e), false, None),
                    };
                    let has_crlf = before.contains("\r\n");
                    let norm_content = before.replace("\r\n", "\n");
                    let norm_old = old_text.replace("\r\n", "\n");
                    let norm_new = new_text.replace("\r\n", "\n");
                    if norm_old.is_empty() {
                        return ("old_text cannot be empty.".to_string(), false, None);
                    }
                    let Some(first_idx) = norm_content.find(&norm_old) else {
                        return (
                            format!(
                                "Could not find exact old_text match in {}. Please read_file and verify exact text.",
                                rel
                            ),
                            false,
                            None,
                        );
                    };
                    if norm_content[first_idx + norm_old.len()..].contains(&norm_old) {
                        return (
                            format!(
                                "old_text matched multiple locations in {}. Provide more surrounding context.",
                                rel
                            ),
                            false,
                            None,
                        );
                    }
                    let after_norm = format!(
                        "{}{}{}",
                        &norm_content[..first_idx],
                        norm_new,
                        &norm_content[first_idx + norm_old.len()..]
                    );
                    let after = if has_crlf {
                        after_norm.replace('\n', "\r\n")
                    } else {
                        after_norm
                    };
                    let res = write_file_content(&full.to_string_lossy(), &after);
                    if !res.success {
                        return (
                            format!("Failed to save {}: {}", rel, res.error.unwrap_or_default()),
                            false,
                            None,
                        );
                    }
                    (
                        format!("Successfully edited {}.", rel),
                        true,
                        Some(FileChangeRecord {
                            path: full.to_string_lossy().to_string(),
                            relative_path: rel,
                            action: "edit".to_string(),
                            before_content: before,
                            after_content: after,
                            existed_before: true,
                        }),
                    )
                }
                Err(e) => (format!("Tool error: {}", e), false, None),
            }
        }

        "delete_file" => {
            let file_arg = args.get("path").and_then(|v| v.as_str()).unwrap_or("");
            match resolve_workspace_path(wp, file_arg) {
                Ok((full, rel)) => {
                    if !full.exists() {
                        return (format!("File not found: {}", rel), false, None);
                    }
                    let before = if full.is_file() {
                        fs::read_to_string(&full).unwrap_or_default()
                    } else {
                        String::new()
                    };
                    if let Err(e) = fs::remove_file(&full) {
                        return (format!("Tool error: {}", e), false, None);
                    }
                    (
                        format!("Deleted {}.", rel),
                        true,
                        Some(FileChangeRecord {
                            path: full.to_string_lossy().to_string(),
                            relative_path: rel,
                            action: "delete".to_string(),
                            before_content: before,
                            after_content: String::new(),
                            existed_before: true,
                        }),
                    )
                }
                Err(e) => (format!("Tool error: {}", e), false, None),
            }
        }

        "run_command" => {
            let command = args
                .get("command")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if command.is_empty() {
                return ("Command cannot be empty.".to_string(), false, None);
            }
            let cwd_arg = args
                .get("cwd")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(".");
            let cwd_path = match resolve_workspace_path(wp, cwd_arg) {
                Ok((full, _)) => full,
                Err(e) => return (format!("Tool error: {}", e), false, None),
            };

            if !auto_approve_commands {
                let _ = app.emit(
                    "ai:event",
                    json!({
                        "runId": run_id,
                        "type": "tool-approval-required",
                        "toolCallId": tool_call_id,
                        "name": name,
                        "args": args
                    }),
                );
                let (tx, rx) = oneshot::channel::<bool>();
                if let Ok(mut map) = pending_approvals().lock() {
                    map.insert(tool_call_id.to_string(), tx);
                }
                let approved = tokio::select! {
                    res = rx => res.unwrap_or(false),
                    _ = cancel_rx.changed() => {
                        if let Ok(mut map) = pending_approvals().lock() {
                            map.remove(tool_call_id);
                        }
                        false
                    }
                };
                if !approved {
                    return (
                        "Command execution was denied by the user.".to_string(),
                        false,
                        None,
                    );
                }
            }

            let (stdout, stderr, exit_code) = run_shell_command(&command, &cwd_path, cancel_rx).await;
            let mut parts = vec![format!("Exit code: {}", exit_code)];
            if !stdout.is_empty() {
                let s: String = stdout.chars().take(12000).collect();
                parts.push(format!("STDOUT:\n{}", s));
            }
            if !stderr.is_empty() {
                let s: String = stderr.chars().take(6000).collect();
                parts.push(format!("STDERR:\n{}", s));
            }
            (parts.join("\n\n"), exit_code == 0, None)
        }

        _ => (format!("Unknown tool: {}", name), false, None),
    }
}

async fn parse_sse_stream<F>(
    response: reqwest::Response,
    cancel_rx: &mut watch::Receiver<bool>,
    mut on_event: F,
) -> Result<(), ApiError>
where
    F: FnMut(&str, &str) -> Result<(), ApiError>,
{
    let mut stream = response.bytes_stream();
    let mut buffer = String::new();
    let mut current_event = String::new();
    let mut current_data_lines: Vec<String> = Vec::new();

    let flush = |ev: &mut String, lines: &mut Vec<String>, cb: &mut F| -> Result<(), ApiError> {
        if !lines.is_empty() {
            let data_str = lines.join("\n");
            let ev_name = if ev.is_empty() { "message" } else { ev.as_str() };
            cb(ev_name, &data_str)?;
        }
        ev.clear();
        lines.clear();
        Ok(())
    };

    loop {
        let next_chunk = tokio::select! {
            chunk = stream.next() => chunk,
            _ = cancel_rx.changed() => {
                if *cancel_rx.borrow() {
                    return Err(ApiError {
                        message: "Aborted".to_string(),
                        status: None,
                        raw_body: String::new(),
                    });
                }
                continue;
            }
        };

        let Some(chunk_res) = next_chunk else {
            break;
        };
        let bytes = chunk_res.map_err(|e| ApiError {
            message: e.to_string(),
            status: None,
            raw_body: String::new(),
        })?;
        buffer.push_str(&String::from_utf8_lossy(&bytes));

        while let Some(pos) = buffer.find('\n') {
            let mut line = buffer[..pos].to_string();
            buffer.drain(..=pos);
            if line.ends_with('\r') {
                line.pop();
            }
            if line.is_empty() {
                flush(&mut current_event, &mut current_data_lines, &mut on_event)?;
            } else if let Some(rest) = line.strip_prefix("event:") {
                current_event = rest.trim().to_string();
            } else if let Some(rest) = line.strip_prefix("data:") {
                current_data_lines.push(rest.trim_start().to_string());
            }
        }
    }

    flush(&mut current_event, &mut current_data_lines, &mut on_event)?;
    Ok(())
}

async fn stream_responses_api_turn(
    base_url: &str,
    api_key: &str,
    model: &str,
    instructions: &str,
    input: &[Value],
    tools: &[Value],
    variant: Option<&str>,
    store: bool,
    cancel_rx: &mut watch::Receiver<bool>,
    mut on_text_delta: impl FnMut(&str),
    mut on_reasoning_delta: impl FnMut(&str),
) -> Result<TurnStreamResult, ApiError> {
    let mut body = json!({
        "model": model,
        "instructions": instructions,
        "input": input,
        "stream": true,
        "store": store
    });

    if !tools.is_empty() {
        let mapped: Vec<Value> = tools
            .iter()
            .map(|t| {
                json!({
                    "type": "function",
                    "name": t["name"],
                    "description": t["description"],
                    "parameters": t["parameters"]
                })
            })
            .collect();
        body["tools"] = Value::Array(mapped);
    }

    if let Some(v) = variant {
        if !v.is_empty() && v != "none" {
            body["reasoning"] = json!({ "effort": v });
        }
    }

    let req_fut = http_client()
        .post(format!("{}/responses", base_url))
        .header("Content-Type", "application/json")
        .header("Accept", "text/event-stream")
        .bearer_auth(api_key)
        .json(&body)
        .send();

    let res = tokio::select! {
        r = req_fut => r.map_err(|e| ApiError { message: e.to_string(), status: None, raw_body: String::new() })?,
        _ = cancel_rx.changed() => {
            return Err(ApiError { message: "Aborted".to_string(), status: None, raw_body: String::new() });
        }
    };

    if !res.status().is_success() {
        let status = res.status().as_u16();
        let err_text = res.text().await.unwrap_or_default();
        let msg = serde_json::from_str::<Value>(&err_text)
            .ok()
            .and_then(|v| {
                v.pointer("/error/message")
                    .or_else(|| v.get("message"))
                    .and_then(|m| m.as_str())
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| {
                if err_text.is_empty() {
                    format!("HTTP {}", status)
                } else {
                    err_text.chars().take(400).collect()
                }
            });
        return Err(ApiError {
            message: msg,
            status: Some(status),
            raw_body: err_text,
        });
    }

    let mut text = String::new();
    let mut reasoning = String::new();
    let mut tool_calls_map: HashMap<String, PendingToolCall> = HashMap::new();
    let mut tool_call_order: Vec<String> = Vec::new();
    let mut input_tokens: Option<u64> = None;
    let mut output_tokens: Option<u64> = None;

    parse_sse_stream(res, cancel_rx, |event_name, data_str| {
        if data_str == "[DONE]" {
            return Ok(());
        }
        let Ok(payload) = serde_json::from_str::<Value>(data_str) else {
            return Ok(());
        };
        let ev_type = payload
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or(event_name);

        match ev_type {
            "response.output_text.delta" => {
                if let Some(d) = payload.get("delta").and_then(|v| v.as_str()) {
                    text.push_str(d);
                    on_text_delta(d);
                }
            }
            "response.reasoning_summary_text.delta"
            | "response.reasoning_text.delta"
            | "response.reasoning.delta" => {
                if let Some(d) = payload.get("delta").and_then(|v| v.as_str()) {
                    reasoning.push_str(d);
                    on_reasoning_delta(d);
                }
            }
            "response.output_item.added" => {
                if let Some(item) = payload.get("item") {
                    if item.get("type").and_then(|v| v.as_str()) == Some("function_call") {
                        let key = item
                            .get("id")
                            .or_else(|| item.get("call_id"))
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| tool_call_order.len().to_string());
                        let call_id = item
                            .get("call_id")
                            .or_else(|| item.get("id"))
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| format!("call_{}", tool_call_order.len()));
                        tool_calls_map.insert(
                            key.clone(),
                            PendingToolCall {
                                call_id,
                                name: item
                                    .get("name")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string(),
                                arguments: item
                                    .get("arguments")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string(),
                            },
                        );
                        if !tool_call_order.contains(&key) {
                            tool_call_order.push(key);
                        }
                    }
                }
            }
            "response.function_call_arguments.delta" => {
                let key = payload
                    .get("item_id")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .or_else(|| tool_call_order.last().cloned())
                    .unwrap_or_default();
                if let (Some(existing), Some(d)) = (
                    tool_calls_map.get_mut(&key),
                    payload.get("delta").and_then(|v| v.as_str()),
                ) {
                    existing.arguments.push_str(d);
                }
            }
            "response.output_item.done" => {
                if let Some(item) = payload.get("item") {
                    if item.get("type").and_then(|v| v.as_str()) == Some("function_call") {
                        let key = item
                            .get("id")
                            .or_else(|| item.get("call_id"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let call_id = item
                            .get("call_id")
                            .or_else(|| item.get("id"))
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| format!("call_{}", tool_call_order.len()));
                        tool_calls_map.insert(
                            key.clone(),
                            PendingToolCall {
                                call_id,
                                name: item
                                    .get("name")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string(),
                                arguments: item
                                    .get("arguments")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("{}")
                                    .to_string(),
                            },
                        );
                        if !tool_call_order.contains(&key) {
                            tool_call_order.push(key);
                        }
                    }
                }
            }
            "response.completed" => {
                if let Some(usage) = payload.pointer("/response/usage") {
                    input_tokens = usage.get("input_tokens").and_then(|v| v.as_u64());
                    output_tokens = usage.get("output_tokens").and_then(|v| v.as_u64());
                }
            }
            "response.failed" | "error" => {
                let msg = payload
                    .pointer("/error/message")
                    .or_else(|| payload.pointer("/response/error/message"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("Responses API stream failed")
                    .to_string();
                return Err(ApiError {
                    message: msg,
                    status: None,
                    raw_body: data_str.to_string(),
                });
            }
            _ => {}
        }
        Ok(())
    })
    .await?;

    let tool_calls = tool_call_order
        .into_iter()
        .filter_map(|k| tool_calls_map.remove(&k))
        .collect();

    Ok(TurnStreamResult {
        text,
        reasoning,
        tool_calls,
        input_tokens,
        output_tokens,
    })
}

async fn stream_chat_completions_turn(
    base_url: &str,
    api_key: &str,
    model: &str,
    messages: &[Value],
    tools: &[Value],
    variant: Option<&str>,
    store: bool,
    cancel_rx: &mut watch::Receiver<bool>,
    mut on_text_delta: impl FnMut(&str),
    mut on_reasoning_delta: impl FnMut(&str),
) -> Result<TurnStreamResult, ApiError> {
    let mut body = json!({
        "model": model,
        "messages": messages,
        "stream": true,
        "store": store
    });

    if !tools.is_empty() {
        let mapped: Vec<Value> = tools
            .iter()
            .map(|t| {
                json!({
                    "type": "function",
                    "function": {
                        "name": t["name"],
                        "description": t["description"],
                        "parameters": t["parameters"]
                    }
                })
            })
            .collect();
        body["tools"] = Value::Array(mapped);
    }

    if let Some(v) = variant {
        if !v.is_empty() && v != "none" {
            body["reasoning_effort"] = Value::String(v.to_string());
        }
    }

    let req_fut = http_client()
        .post(format!("{}/chat/completions", base_url))
        .header("Content-Type", "application/json")
        .header("Accept", "text/event-stream")
        .bearer_auth(api_key)
        .json(&body)
        .send();

    let res = tokio::select! {
        r = req_fut => r.map_err(|e| ApiError { message: e.to_string(), status: None, raw_body: String::new() })?,
        _ = cancel_rx.changed() => {
            return Err(ApiError { message: "Aborted".to_string(), status: None, raw_body: String::new() });
        }
    };

    if !res.status().is_success() {
        let status = res.status().as_u16();
        let err_text = res.text().await.unwrap_or_default();
        let msg = serde_json::from_str::<Value>(&err_text)
            .ok()
            .and_then(|v| {
                v.pointer("/error/message")
                    .or_else(|| v.get("message"))
                    .and_then(|m| m.as_str())
                    .map(|s| s.to_string())
            })
            .unwrap_or_else(|| {
                if err_text.is_empty() {
                    format!("HTTP {}", status)
                } else {
                    err_text.chars().take(400).collect()
                }
            });
        return Err(ApiError {
            message: msg,
            status: Some(status),
            raw_body: err_text,
        });
    }

    let mut text = String::new();
    let mut reasoning = String::new();
    let mut tc_by_index: HashMap<usize, PendingToolCall> = HashMap::new();
    let mut input_tokens: Option<u64> = None;
    let mut output_tokens: Option<u64> = None;

    parse_sse_stream(res, cancel_rx, |_event_name, data_str| {
        if data_str == "[DONE]" {
            return Ok(());
        }
        let Ok(payload) = serde_json::from_str::<Value>(data_str) else {
            return Ok(());
        };
        if let Some(usage) = payload.get("usage") {
            input_tokens = usage.get("prompt_tokens").and_then(|v| v.as_u64());
            output_tokens = usage.get("completion_tokens").and_then(|v| v.as_u64());
        }
        let Some(delta) = payload.pointer("/choices/0/delta") else {
            return Ok(());
        };
        if let Some(c) = delta.get("content").and_then(|v| v.as_str()) {
            if !c.is_empty() {
                text.push_str(c);
                on_text_delta(c);
            }
        }
        if let Some(r) = delta.get("reasoning_content").and_then(|v| v.as_str()) {
            if !r.is_empty() {
                reasoning.push_str(r);
                on_reasoning_delta(r);
            }
        }
        if let Some(delta_tcs) = delta.get("tool_calls").and_then(|v| v.as_array()) {
            for tc in delta_tcs {
                let idx = tc.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                let entry = tc_by_index.entry(idx).or_insert_with(|| PendingToolCall {
                    call_id: tc
                        .get("id")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| format!("call_{}", idx)),
                    name: String::new(),
                    arguments: String::new(),
                });
                if let Some(id) = tc.get("id").and_then(|v| v.as_str()) {
                    entry.call_id = id.to_string();
                }
                if let Some(fn_name) = tc.pointer("/function/name").and_then(|v| v.as_str()) {
                    entry.name.push_str(fn_name);
                }
                if let Some(fn_args) = tc.pointer("/function/arguments").and_then(|v| v.as_str()) {
                    entry.arguments.push_str(fn_args);
                }
            }
        }
        Ok(())
    })
    .await?;

    let mut pairs: Vec<(usize, PendingToolCall)> = tc_by_index.into_iter().collect();
    pairs.sort_by_key(|(idx, _)| *idx);
    let tool_calls = pairs.into_iter().map(|(_, tc)| tc).collect();

    Ok(TurnStreamResult {
        text,
        reasoning,
        tool_calls,
        input_tokens,
        output_tokens,
    })
}

async fn run_opencode_cli_chat(
    app: &AppHandle,
    req: &AgentRunRequest,
    resolved_provider_id: &str,
    cancel_rx: &mut watch::Receiver<bool>,
) {
    let emit = |mut payload: Value| {
        if let Value::Object(ref mut map) = payload {
            map.insert("runId".to_string(), Value::String(req.run_id.clone()));
        }
        let _ = app.emit("ai:event", payload);
    };

    let last_user_msg = req
        .messages
        .iter()
        .rev()
        .find(|m| m.role == "user")
        .map(|m| m.content.as_str())
        .unwrap_or("");
    if last_user_msg.trim().is_empty() {
        emit(json!({ "type": "done" }));
        return;
    }

    let mut prompt_parts = Vec::new();
    if let Some(ref files) = req.attached_files {
        for f in files {
            if let Some(ref sel) = f.selection {
                if !sel.text.is_empty() {
                    prompt_parts.push(format!(
                        "[Context selection from {} lines {}-{}]\n```\n{}\n```",
                        f.relative_path, sel.start_line, sel.end_line, sel.text
                    ));
                    continue;
                }
            }
            prompt_parts.push(format!("[Active/Attached file: {}]", f.relative_path));
        }
    }
    if req.mode == "ask" {
        prompt_parts.push(
            "(Answer directly without modifying files unless explicitly asked.)".to_string(),
        );
    }
    prompt_parts.push(last_user_msg.to_string());
    let full_prompt = prompt_parts.join("\n\n");

    let variant_suffix = match req.variant.as_deref() {
        Some(v) if !v.is_empty() && v != "none" => format!("#{}", v),
        _ => String::new(),
    };
    let model_spec = format!("{}/{}{}", resolved_provider_id, req.model, variant_suffix);
    let agent_name = if req.mode == "plan" { "plan" } else { "build" };

    let mut cli_args = vec![
        "run".to_string(),
        "--format".to_string(),
        "json".to_string(),
        "--thinking".to_string(),
        "--model".to_string(),
        model_spec,
        "--auto".to_string(),
        "--agent".to_string(),
        agent_name.to_string(),
    ];
    if let Some(ref sid) = req.cli_session_id {
        if !sid.is_empty() {
            cli_args.push("--session".to_string());
            cli_args.push(sid.clone());
        }
    }

    let cwd = req
        .workspace_path
        .as_deref()
        .filter(|p| Path::new(p).exists())
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));

    let mut cmd = if cfg!(target_os = "windows") {
        let mut c = Command::new("cmd.exe");
        c.arg("/c").arg("opencode").args(&cli_args);
        #[cfg(target_os = "windows")]
        c.creation_flags(CREATE_NO_WINDOW);
        c
    } else {
        let mut c = Command::new("opencode");
        c.args(&cli_args);
        c
    };
    cmd.current_dir(&cwd)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            emit(json!({
                "type": "error",
                "message": format!("Failed to launch opencode CLI: {}. Make sure \"opencode\" is installed and in PATH.", e)
            }));
            return;
        }
    };

    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(full_prompt.as_bytes()).await;
        let _ = stdin.shutdown().await;
    }

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut s) = stderr {
            let _ = tokio::io::AsyncReadExt::read_to_end(&mut s, &mut buf).await;
        }
        String::from_utf8_lossy(&buf).into_owned()
    });

    let mut emitted_text = false;
    let mut total_in = 0u64;
    let mut total_out = 0u64;
    let mut captured_session_id = req.cli_session_id.clone().unwrap_or_default();

    if let Some(out) = stdout {
        let mut reader = BufReader::new(out).lines();
        loop {
            let line_opt = tokio::select! {
                l = reader.next_line() => l.ok().flatten(),
                _ = cancel_rx.changed() => {
                    let _ = child.kill().await;
                    emit(json!({ "type": "done", "aborted": true }));
                    return;
                }
            };
            let Some(line) = line_opt else { break };
            let trimmed = line.trim();
            if !trimmed.starts_with('{') {
                continue;
            }
            let Ok(ev) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            if let Some(sid) = ev.get("sessionID").and_then(|v| v.as_str()) {
                if !sid.is_empty() && sid != captured_session_id {
                    captured_session_id = sid.to_string();
                    emit(json!({ "type": "cli-session", "cliSessionId": captured_session_id }));
                }
            }
            let ev_type = ev.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let part = ev.get("part");
            match ev_type {
                "text" => {
                    if let Some(t) = part.and_then(|p| p.get("text")).and_then(|v| v.as_str()) {
                        if !t.is_empty() {
                            emitted_text = true;
                            emit(json!({ "type": "text-delta", "delta": t }));
                        }
                    }
                }
                "reasoning" | "thinking" => {
                    if let Some(t) = part.and_then(|p| p.get("text")).and_then(|v| v.as_str()) {
                        if !t.is_empty() {
                            emit(json!({ "type": "reasoning-delta", "delta": t }));
                        }
                    }
                }
                "tool_use" => {
                    let tool_call_id = part
                        .and_then(|p| p.get("id").or_else(|| p.get("partID")))
                        .and_then(|v| v.as_str())
                        .unwrap_or("oc_tool")
                        .to_string();
                    let tool_name = part
                        .and_then(|p| p.get("tool"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("tool")
                        .to_string();
                    let state = part.and_then(|p| p.get("state"));
                    let input_args = state
                        .and_then(|s| s.get("input"))
                        .cloned()
                        .unwrap_or_else(|| json!({}));
                    let status = state
                        .and_then(|s| s.get("status"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("completed");
                    let output = match state.and_then(|s| s.get("output")) {
                        Some(Value::String(s)) => s.clone(),
                        Some(other) => other.to_string(),
                        None => String::new(),
                    };
                    let success = status != "error" && status != "failed";
                    emit(json!({
                        "type": "tool-start",
                        "toolCallId": tool_call_id,
                        "name": tool_name,
                        "args": input_args
                    }));
                    emit(json!({
                        "type": "tool-result",
                        "toolCallId": tool_call_id,
                        "name": tool_name,
                        "args": input_args,
                        "result": output,
                        "success": success
                    }));
                    if matches!(
                        tool_name.to_lowercase().as_str(),
                        "write" | "edit" | "patch" | "bash" | "delete" | "multiedit"
                    ) {
                        emit(json!({ "type": "workspace-refresh" }));
                    }
                }
                "step_finish" => {
                    if let Some(tokens) = part.and_then(|p| p.get("tokens")) {
                        total_in += tokens.get("input").and_then(|v| v.as_u64()).unwrap_or(0);
                        total_out += tokens.get("output").and_then(|v| v.as_u64()).unwrap_or(0);
                        emit(json!({
                            "type": "usage",
                            "inputTokens": total_in,
                            "outputTokens": total_out
                        }));
                    }
                }
                "error" => {
                    let msg = match ev.get("error") {
                        Some(Value::String(s)) => s.clone(),
                        Some(obj) => obj
                            .get("message")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| obj.to_string()),
                        None => ev.to_string(),
                    };
                    emit(json!({ "type": "error", "message": msg }));
                }
                _ => {}
            }
        }
    }

    let exit_code = child.wait().await.ok().and_then(|s| s.code()).unwrap_or(0);
    let stderr_text = stderr_task.await.unwrap_or_default();

    if *cancel_rx.borrow() {
        emit(json!({ "type": "done", "aborted": true }));
    } else if exit_code != 0 && !emitted_text {
        let msg = if !stderr_text.trim().is_empty() {
            stderr_text.trim().to_string()
        } else {
            format!("opencode CLI exited with code {}", exit_code)
        };
        emit(json!({ "type": "error", "message": msg }));
    } else {
        emit(json!({ "type": "done" }));
    }
}

pub fn spawn_agent_chat(app: AppHandle, req: AgentRunRequest) {
    let (cancel_tx, mut cancel_rx) = watch::channel(false);
    if let Ok(mut map) = active_runs().lock() {
        map.insert(req.run_id.clone(), cancel_tx);
    }

    tauri::async_runtime::spawn(async move {
        let run_id = req.run_id.clone();
        let emit = |mut payload: Value| {
            if let Value::Object(ref mut map) = payload {
                map.insert("runId".to_string(), Value::String(run_id.clone()));
            }
            let _ = app.emit("ai:event", payload);
        };

        let settings = load_settings();
        let creds = get_provider_credentials(
            req.provider_id
                .as_deref()
                .or(Some(settings.ai_provider_id.as_str())),
            Some(req.model.as_str()),
        );
        let api_mode = if settings.ai_api_mode.is_empty() {
            "auto"
        } else {
            settings.ai_api_mode.as_str()
        };

        if should_use_opencode_cli(
            api_mode,
            creds.provider_api_mode.as_deref(),
            &creds.provider_id,
        ) {
            run_opencode_cli_chat(&app, &req, &creds.provider_id, &mut cancel_rx).await;
            if let Ok(mut map) = active_runs().lock() {
                map.remove(&run_id);
            }
            return;
        }

        if creds.base_url.is_empty() || creds.api_key.is_empty() {
            emit(json!({
                "type": "error",
                "message": "API Base URL or API Key is missing. Open Settings (Ctrl+,) -> AI Provider to configure opencode.json."
            }));
            if let Ok(mut map) = active_runs().lock() {
                map.remove(&run_id);
            }
            return;
        }

        let tools = match req.mode.as_str() {
            "build" => build_tools(),
            "plan" => plan_tools(),
            _ => Vec::new(),
        };
        let instructions = build_system_instructions(
            &req.mode,
            req.workspace_path.as_deref(),
            req.attached_files.as_deref(),
        );
        let mut use_responses_api = resolve_use_responses_api(
            api_mode,
            creds.provider_api_mode.as_deref(),
            &creds.base_url,
            &creds.provider_id,
        );

        let image_attachments: Vec<&AttachedContextFile> = req
            .attached_files
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .filter(|f| {
                f.is_image.unwrap_or(false)
                    && f.data_url
                        .as_deref()
                        .map(|u| u.starts_with("data:"))
                        .unwrap_or(false)
            })
            .collect();
        let last_user_idx = req.messages.iter().rposition(|m| m.role == "user");

        let mut responses_input: Vec<Value> = req
            .messages
            .iter()
            .enumerate()
            .map(|(idx, m)| {
                if m.role == "user" {
                    let mut parts = vec![json!({ "type": "input_text", "text": m.content })];
                    if Some(idx) == last_user_idx && !image_attachments.is_empty() {
                        for img in &image_attachments {
                            if let Some(ref url) = img.data_url {
                                parts.push(json!({ "type": "input_image", "image_url": url }));
                            }
                        }
                    }
                    json!({ "role": "user", "content": parts })
                } else {
                    json!({
                        "role": m.role,
                        "content": [{ "type": "output_text", "text": m.content }]
                    })
                }
            })
            .collect();

        let mut chat_messages: Vec<Value> = vec![json!({
            "role": "system",
            "content": instructions
        })];
        for (idx, m) in req.messages.iter().enumerate() {
            if m.role == "user" && Some(idx) == last_user_idx && !image_attachments.is_empty() {
                let text = if m.content.trim().is_empty() {
                    "Please inspect the attached image(s)."
                } else {
                    m.content.as_str()
                };
                let mut parts = vec![json!({ "type": "text", "text": text })];
                for img in &image_attachments {
                    if let Some(ref url) = img.data_url {
                        parts.push(json!({
                            "type": "image_url",
                            "image_url": { "url": url }
                        }));
                    }
                }
                chat_messages.push(json!({ "role": "user", "content": parts }));
            } else {
                chat_messages.push(json!({ "role": m.role, "content": m.content }));
            }
        }

        let max_iterations = if req.mode == "ask" { 1 } else { 15 };
        let mut total_in = 0u64;
        let mut total_out = 0u64;
        let auto_approve = req
            .auto_approve_commands
            .unwrap_or(settings.ai_auto_approve_commands);

        let mut run_error: Option<String> = None;

        for _step in 0..max_iterations {
            if *cancel_rx.borrow() {
                break;
            }

            let turn_res = if use_responses_api {
                let r = stream_responses_api_turn(
                    &creds.base_url,
                    &creds.api_key,
                    &req.model,
                    &instructions,
                    &responses_input,
                    &tools,
                    req.variant.as_deref(),
                    creds.store_option,
                    &mut cancel_rx,
                    |d| emit(json!({ "type": "text-delta", "delta": d })),
                    |d| emit(json!({ "type": "reasoning-delta", "delta": d })),
                )
                .await;

                match r {
                    Ok(ok) => Ok(ok),
                    Err(err)
                        if api_mode == "auto" && matches!(err.status, Some(404 | 405)) =>
                    {
                        use_responses_api = false;
                        stream_chat_completions_turn(
                            &creds.base_url,
                            &creds.api_key,
                            &req.model,
                            &chat_messages,
                            &tools,
                            req.variant.as_deref(),
                            creds.store_option,
                            &mut cancel_rx,
                            |d| emit(json!({ "type": "text-delta", "delta": d })),
                            |d| emit(json!({ "type": "reasoning-delta", "delta": d })),
                        )
                        .await
                    }
                    Err(err) => Err(err),
                }
            } else {
                let r = stream_chat_completions_turn(
                    &creds.base_url,
                    &creds.api_key,
                    &req.model,
                    &chat_messages,
                    &tools,
                    req.variant.as_deref(),
                    creds.store_option,
                    &mut cancel_rx,
                    |d| emit(json!({ "type": "text-delta", "delta": d })),
                    |d| emit(json!({ "type": "reasoning-delta", "delta": d })),
                )
                .await;

                match r {
                    Ok(ok) => Ok(ok),
                    Err(err)
                        if err.raw_body.contains("chat_completions_disabled")
                            || err.raw_body.contains("/v1/responses") =>
                    {
                        use_responses_api = true;
                        stream_responses_api_turn(
                            &creds.base_url,
                            &creds.api_key,
                            &req.model,
                            &instructions,
                            &responses_input,
                            &tools,
                            req.variant.as_deref(),
                            creds.store_option,
                            &mut cancel_rx,
                            |d| emit(json!({ "type": "text-delta", "delta": d })),
                            |d| emit(json!({ "type": "reasoning-delta", "delta": d })),
                        )
                        .await
                    }
                    Err(err) => Err(err),
                }
            };

            let turn = match turn_res {
                Ok(t) => t,
                Err(e) => {
                    run_error = Some(e.message);
                    break;
                }
            };

            if let Some(i) = turn.input_tokens {
                total_in += i;
            }
            if let Some(o) = turn.output_tokens {
                total_out += o;
            }
            if total_in > 0 || total_out > 0 {
                emit(json!({
                    "type": "usage",
                    "inputTokens": total_in,
                    "outputTokens": total_out
                }));
            }

            if turn.tool_calls.is_empty() {
                break;
            }

            if use_responses_api {
                if !turn.text.is_empty() {
                    responses_input.push(json!({
                        "role": "assistant",
                        "content": [{ "type": "output_text", "text": turn.text }]
                    }));
                }
                for tc in &turn.tool_calls {
                    responses_input.push(json!({
                        "type": "function_call",
                        "call_id": tc.call_id,
                        "name": tc.name,
                        "arguments": if tc.arguments.is_empty() { "{}" } else { tc.arguments.as_str() }
                    }));
                }
            } else {
                let mut msg = json!({
                    "role": "assistant",
                    "content": if turn.text.is_empty() { Value::Null } else { Value::String(turn.text.clone()) },
                    "tool_calls": turn.tool_calls.iter().map(|tc| json!({
                        "id": tc.call_id,
                        "type": "function",
                        "function": {
                            "name": tc.name,
                            "arguments": if tc.arguments.is_empty() { "{}" } else { tc.arguments.as_str() }
                        }
                    })).collect::<Vec<_>>()
                });
                if !turn.reasoning.is_empty() {
                    msg["reasoning_content"] = Value::String(turn.reasoning.clone());
                }
                chat_messages.push(msg);
            }

            for tc in &turn.tool_calls {
                if *cancel_rx.borrow() {
                    break;
                }
                let parsed_args: Value = serde_json::from_str(&tc.arguments)
                    .unwrap_or_else(|_| json!({ "raw": tc.arguments }));

                emit(json!({
                    "type": "tool-start",
                    "toolCallId": tc.call_id,
                    "name": tc.name,
                    "args": parsed_args
                }));

                let (output, success, file_change) = execute_agent_tool(
                    &tc.name,
                    &tc.arguments,
                    &app,
                    &run_id,
                    &tc.call_id,
                    req.workspace_path.as_deref(),
                    auto_approve,
                    &mut cancel_rx,
                )
                .await;

                emit(json!({
                    "type": "tool-result",
                    "toolCallId": tc.call_id,
                    "name": tc.name,
                    "args": parsed_args,
                    "result": output,
                    "success": success,
                    "fileChange": file_change
                }));

                if use_responses_api {
                    responses_input.push(json!({
                        "type": "function_call_output",
                        "call_id": tc.call_id,
                        "output": output
                    }));
                } else {
                    chat_messages.push(json!({
                        "role": "tool",
                        "tool_call_id": tc.call_id,
                        "content": output
                    }));
                }
            }
        }

        if *cancel_rx.borrow() {
            emit(json!({ "type": "done", "aborted": true }));
        } else if let Some(msg) = run_error {
            emit(json!({ "type": "error", "message": msg }));
        } else {
            emit(json!({ "type": "done" }));
        }

        if let Ok(mut map) = active_runs().lock() {
            map.remove(&run_id);
        }
    });
}

pub fn cancel_agent_run(run_id: &str) -> bool {
    if let Ok(mut map) = active_runs().lock() {
        if let Some(tx) = map.remove(run_id) {
            let _ = tx.send(true);
            return true;
        }
    }
    true
}

pub fn resolve_tool_approval(tool_call_id: &str, approved: bool) -> bool {
    if let Ok(mut map) = pending_approvals().lock() {
        if let Some(tx) = map.remove(tool_call_id) {
            let _ = tx.send(approved);
            return true;
        }
    }
    true
}

pub async fn run_inline_edit(params: InlineEditParams) -> InlineEditResult {
    let settings = load_settings();
    let creds = get_provider_credentials(
        params
            .provider_id
            .as_deref()
            .or(Some(settings.ai_provider_id.as_str())),
        Some(params.model.as_str()),
    );
    if creds.base_url.is_empty() || creds.api_key.is_empty() {
        return InlineEditResult {
            success: false,
            code: None,
            error: Some(
                "AI Provider is not configured. Open Settings -> AI Provider.".to_string(),
            ),
        };
    }

    let instructions = concat!(
        "You are an inline code editor inside an IDE.\n",
        "Return ONLY the replacement code for the selected region. Do NOT include explanations, markdown code fences (```), or extra commentary.\n",
        "Preserve indentation and style matching the surrounding file."
    );
    let ctx_snippet: String = params.surrounding_context.chars().take(4000).collect();
    let user_prompt = format!(
        "File: {} ({})\nInstruction: {}\n\nSelected code to replace:\n{}\n\nSurrounding context:\n{}",
        params.file_path, params.language, params.instruction, params.selected_code, ctx_snippet
    );

    let (_tx, mut cancel_rx) = watch::channel(false);
    let use_responses = resolve_use_responses_api(
        if settings.ai_api_mode.is_empty() {
            "auto"
        } else {
            settings.ai_api_mode.as_str()
        },
        creds.provider_api_mode.as_deref(),
        &creds.base_url,
        &creds.provider_id,
    );

    let res = if use_responses {
        let input = vec![json!({
            "role": "user",
            "content": [{ "type": "input_text", "text": user_prompt }]
        })];
        stream_responses_api_turn(
            &creds.base_url,
            &creds.api_key,
            &params.model,
            instructions,
            &input,
            &[],
            params.variant.as_deref(),
            creds.store_option,
            &mut cancel_rx,
            |_| {},
            |_| {},
        )
        .await
    } else {
        let messages = vec![
            json!({ "role": "system", "content": instructions }),
            json!({ "role": "user", "content": user_prompt }),
        ];
        stream_chat_completions_turn(
            &creds.base_url,
            &creds.api_key,
            &params.model,
            &messages,
            &[],
            params.variant.as_deref(),
            creds.store_option,
            &mut cancel_rx,
            |_| {},
            |_| {},
        )
        .await
    };

    match res {
        Ok(turn) => {
            let trimmed = turn.text.trim();
            let cleaned = if trimmed.starts_with("```") && trimmed.ends_with("```") {
                if let Some(first_nl) = trimmed.find('\n') {
                    let inner = &trimmed[first_nl + 1..trimmed.len() - 3];
                    inner.trim_end_matches(['\r', '\n']).to_string()
                } else {
                    trimmed.to_string()
                }
            } else {
                trimmed.to_string()
            };
            InlineEditResult {
                success: true,
                code: Some(cleaned),
                error: None,
            }
        }
        Err(e) => InlineEditResult {
            success: false,
            code: None,
            error: Some(e.message),
        },
    }
}

pub async fn test_provider_connection(
    base_url: Option<String>,
    api_key: Option<String>,
    provider_id: Option<String>,
) -> TestConnectionResult {
    let settings = load_settings();
    let creds = get_provider_credentials(
        provider_id
            .as_deref()
            .or(Some(settings.ai_provider_id.as_str())),
        None,
    );
    let url = base_url
        .unwrap_or(creds.base_url)
        .trim()
        .trim_end_matches('/')
        .to_string();
    let key = api_key.unwrap_or(creds.api_key).trim().to_string();
    if url.is_empty() || key.is_empty() {
        return TestConnectionResult {
            ok: false,
            status: 0,
            latency_ms: 0,
            models_count: 0,
            models: None,
            error: Some("Missing Base URL or API Key".to_string()),
        };
    }

    let start = Instant::now();
    match http_client()
        .get(format!("{}/models", url))
        .bearer_auth(&key)
        .send()
        .await
    {
        Ok(res) => {
            let latency_ms = start.elapsed().as_millis() as u64;
            let status = res.status().as_u16();
            let ok_http = res.status().is_success();
            let body = res.text().await.unwrap_or_default();
            if !ok_http {
                return TestConnectionResult {
                    ok: false,
                    status,
                    latency_ms,
                    models_count: 0,
                    models: None,
                    error: Some(body.chars().take(300).collect()),
                };
            }
            let models: Vec<ModelInfo> = serde_json::from_str::<Value>(&body)
                .ok()
                .and_then(|v| v.get("data").and_then(|d| d.as_array()).cloned())
                .unwrap_or_default()
                .into_iter()
                .filter_map(|m| {
                    let id = m.get("id").and_then(|v| v.as_str())?.to_string();
                    let name = m
                        .get("display_name")
                        .or_else(|| m.get("name"))
                        .and_then(|v| v.as_str())
                        .unwrap_or(&id)
                        .to_string();
                    Some(ModelInfo { id, name })
                })
                .collect();
            let count = models.len();
            TestConnectionResult {
                ok: true,
                status,
                latency_ms,
                models_count: count,
                models: Some(models),
                error: None,
            }
        }
        Err(e) => TestConnectionResult {
            ok: false,
            status: 0,
            latency_ms: start.elapsed().as_millis() as u64,
            models_count: 0,
            models: None,
            error: Some(e.to_string()),
        },
    }
}

pub fn revert_file_change(change: FileChangeRecord) -> OpResult {
    if !change.existed_before {
        let path = Path::new(&change.path);
        if path.exists() {
            if let Err(e) = fs::remove_file(path) {
                return OpResult {
                    success: false,
                    error: Some(e.to_string()),
                };
            }
        }
        return OpResult {
            success: true,
            error: None,
        };
    }
    write_file_content(&change.path, &change.before_content)
}
