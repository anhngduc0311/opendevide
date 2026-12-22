mod services;

use serde_json::{json, Value};
use services::ai_agent_service::{
    self, AgentRunRequest, FileChangeRecord, InlineEditParams, InlineEditResult,
    TestConnectionResult,
};
use services::config_service::{self, IdeSettings, OpenCodeLoadResult, OpenCodeSaveResult};
use services::fs_service::{
    self, FileEntry, FlatFileEntry, OpResult, ReadFileResult, ReplaceOptions, ReplaceResult,
    SearchOptions, SearchResult,
};
use services::git_service::{self, GitDiffResult, GitOpResult, GitStatusResult};
use services::terminal_service::{self, TerminalCreateOptions, TerminalCreateResult};
use std::path::Path;
use tauri::{AppHandle, Emitter, Manager, Window, WindowEvent};

// ---- Window commands ----
#[tauri::command]
fn window_minimize(window: Window) {
    let _ = window.minimize();
}

#[tauri::command]
fn window_maximize(window: Window) -> bool {
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
        false
    } else {
        let _ = window.maximize();
        true
    }
}

#[tauri::command]
fn window_close(window: Window) {
    let _ = window.close();
}

#[tauri::command]
fn window_is_maximized(window: Window) -> bool {
    window.is_maximized().unwrap_or(false)
}

// ---- Dialog commands ----
#[tauri::command]
async fn dialog_open_folder() -> Option<String> {
    rfd::AsyncFileDialog::new()
        .set_title("Open Folder")
        .pick_folder()
        .await
        .map(|h| h.path().to_string_lossy().to_string())
}

#[tauri::command]
async fn dialog_open_file() -> Option<String> {
    rfd::AsyncFileDialog::new()
        .set_title("Open File")
        .pick_file()
        .await
        .map(|h| h.path().to_string_lossy().to_string())
}

#[tauri::command]
async fn dialog_save_file(default_path: Option<String>) -> Option<String> {
    let mut dlg = rfd::AsyncFileDialog::new().set_title("Save File As");
    if let Some(dp) = default_path {
        let p = Path::new(&dp);
        if let Some(parent) = p.parent() {
            if parent.exists() {
                dlg = dlg.set_directory(parent);
            }
        }
        if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
            dlg = dlg.set_file_name(name);
        }
    }
    dlg.save_file()
        .await
        .map(|h| h.path().to_string_lossy().to_string())
}

// ---- File System commands ----
#[tauri::command]
fn fs_read_dir(dir_path: String) -> Result<Vec<FileEntry>, String> {
    fs_service::read_directory(&dir_path)
}

#[tauri::command]
fn fs_list_all_files(root_path: String) -> Vec<FlatFileEntry> {
    fs_service::list_all_files(&root_path, 5000)
}

#[tauri::command]
fn fs_read_file(file_path: String) -> Result<ReadFileResult, String> {
    fs_service::read_file_content(&file_path)
}

#[tauri::command]
fn fs_write_file(file_path: String, content: String) -> OpResult {
    fs_service::write_file_content(&file_path, &content)
}

#[tauri::command]
fn fs_create_file(file_path: String, content: Option<String>) -> OpResult {
    fs_service::create_file(&file_path, content.as_deref().unwrap_or(""))
}

#[tauri::command]
fn fs_create_folder(dir_path: String) -> OpResult {
    fs_service::create_folder(&dir_path)
}

#[tauri::command]
fn fs_rename(old_path: String, new_path: String) -> OpResult {
    fs_service::rename_path(&old_path, &new_path)
}

#[tauri::command]
fn fs_delete(target_path: String) -> OpResult {
    fs_service::delete_path(&target_path)
}

#[tauri::command]
fn fs_reveal_in_explorer(target_path: String) {
    fs_service::reveal_in_explorer(&target_path);
}

#[tauri::command]
fn fs_search(root_path: String, options: SearchOptions) -> SearchResult {
    fs_service::search_workspace(&root_path, &options)
}

#[tauri::command]
fn fs_replace(root_path: String, options: ReplaceOptions) -> ReplaceResult {
    fs_service::replace_in_workspace(&root_path, &options)
}

#[tauri::command]
fn fs_watch(app: AppHandle, root_path: String) -> bool {
    fs_service::watch_workspace(app, root_path)
}

#[tauri::command]
fn fs_unwatch() -> bool {
    fs_service::stop_watching_workspace()
}

// ---- Git commands ----
#[tauri::command]
async fn git_status(cwd: String) -> GitStatusResult {
    git_service::get_git_status(&cwd).await
}

#[tauri::command]
async fn git_diff(cwd: String, relative_path: String, staged: Option<bool>) -> GitDiffResult {
    git_service::get_git_file_diff(&cwd, &relative_path, staged.unwrap_or(false)).await
}

#[tauri::command]
async fn git_stage(cwd: String, relative_path: String) -> GitOpResult {
    git_service::git_stage(&cwd, &relative_path).await
}

#[tauri::command]
async fn git_stage_all(cwd: String) -> GitOpResult {
    git_service::git_stage_all(&cwd).await
}

#[tauri::command]
async fn git_unstage(cwd: String, relative_path: String) -> GitOpResult {
    git_service::git_unstage(&cwd, &relative_path).await
}

#[tauri::command]
async fn git_discard(cwd: String, relative_path: String, untracked: bool) -> GitOpResult {
    git_service::git_discard(&cwd, &relative_path, untracked).await
}

#[tauri::command]
async fn git_commit(cwd: String, message: String) -> GitOpResult {
    git_service::git_commit(&cwd, &message).await
}

#[tauri::command]
async fn git_init(cwd: String) -> GitOpResult {
    git_service::git_init(&cwd).await
}

// ---- Terminal commands ----
#[tauri::command]
fn terminal_create(
    app: AppHandle,
    options: TerminalCreateOptions,
) -> Result<TerminalCreateResult, String> {
    terminal_service::create_terminal(app, options)
}

#[tauri::command]
fn terminal_write(id: String, data: String) {
    terminal_service::write_terminal(&id, &data);
}

#[tauri::command]
fn terminal_resize(id: String, cols: u16, rows: u16) {
    terminal_service::resize_terminal(&id, cols, rows);
}

#[tauri::command]
fn terminal_kill(id: String) -> bool {
    terminal_service::kill_terminal(&id)
}

// ---- Config commands ----
#[tauri::command]
fn config_load_settings() -> IdeSettings {
    config_service::load_settings()
}

#[tauri::command]
fn config_save_settings(partial: Value) -> IdeSettings {
    config_service::save_settings(partial)
}

#[tauri::command]
fn config_add_recent_workspace(workspace_path: String) -> IdeSettings {
    config_service::add_recent_workspace(workspace_path)
}

#[tauri::command]
fn config_load_opencode() -> OpenCodeLoadResult {
    config_service::load_opencode_config()
}

#[tauri::command]
fn config_save_opencode(config: Value) -> OpenCodeSaveResult {
    config_service::save_opencode_config(config)
}

#[tauri::command]
fn config_load_chats() -> Vec<Value> {
    config_service::load_chats()
}

#[tauri::command]
fn config_save_chats(chats: Vec<Value>) -> bool {
    config_service::save_chats(chats)
}

// ---- AI Agent commands ----
#[tauri::command]
async fn ai_run_chat(app: AppHandle, request: AgentRunRequest) -> Value {
    ai_agent_service::spawn_agent_chat(app, request);
    json!({ "started": true })
}

#[tauri::command]
fn ai_cancel_run(run_id: String) -> bool {
    ai_agent_service::cancel_agent_run(&run_id)
}

#[tauri::command]
fn ai_approve_tool(tool_call_id: String, approved: bool) -> bool {
    ai_agent_service::resolve_tool_approval(&tool_call_id, approved)
}

#[tauri::command]
async fn ai_inline_edit(params: InlineEditParams) -> InlineEditResult {
    ai_agent_service::run_inline_edit(params).await
}

#[tauri::command]
async fn ai_test_connection(
    base_url: Option<String>,
    api_key: Option<String>,
    provider_id: Option<String>,
) -> TestConnectionResult {
    ai_agent_service::test_provider_connection(base_url, api_key, provider_id).await
}

#[tauri::command]
fn ai_revert_change(change: FileChangeRecord) -> OpResult {
    ai_agent_service::revert_file_change(change)
}

// ---- Misc ----
#[tauri::command]
fn app_open_external(url: String) {
    let _ = open::that(url);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            if let Some(win) = app.get_webview_window("main") {
                let win_clone = win.clone();
                win.on_window_event(move |event| match event {
                    WindowEvent::Resized(_) => {
                        let is_max = win_clone.is_maximized().unwrap_or(false);
                        let _ = win_clone.emit("window:maximized-changed", is_max);
                    }
                    WindowEvent::Destroyed => {
                        fs_service::stop_watching_workspace();
                        terminal_service::kill_all_terminals();
                    }
                    _ => {}
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            window_minimize,
            window_maximize,
            window_close,
            window_is_maximized,
            dialog_open_folder,
            dialog_open_file,
            dialog_save_file,
            fs_read_dir,
            fs_list_all_files,
            fs_read_file,
            fs_write_file,
            fs_create_file,
            fs_create_folder,
            fs_rename,
            fs_delete,
            fs_reveal_in_explorer,
            fs_search,
            fs_replace,
            fs_watch,
            fs_unwatch,
            git_status,
            git_diff,
            git_stage,
            git_stage_all,
            git_unstage,
            git_discard,
            git_commit,
            git_init,
            terminal_create,
            terminal_write,
            terminal_resize,
            terminal_kill,
            config_load_settings,
            config_save_settings,
            config_add_recent_workspace,
            config_load_opencode,
            config_save_opencode,
            config_load_chats,
            config_save_chats,
            ai_run_chat,
            ai_cancel_run,
            ai_approve_tool,
            ai_inline_edit,
            ai_test_connection,
            ai_revert_change,
            app_open_external,
        ])
        .run(tauri::generate_context!())
        .expect("error while running OpenDevIDE");
}
