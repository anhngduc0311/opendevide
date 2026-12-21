use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdeSettings {
    pub theme: String,
    pub font_size: u32,
    pub font_family: String,
    pub tab_size: u32,
    pub word_wrap: String,
    pub minimap: bool,
    pub line_numbers: String,
    pub auto_save: String,
    pub recent_workspaces: Vec<String>,
    pub last_workspace: Option<String>,
    pub ai_api_mode: String,
    pub ai_provider_id: String,
    pub ai_default_model: String,
    pub ai_default_variant: String,
    pub ai_auto_approve_commands: bool,
}

impl Default for IdeSettings {
    fn default() -> Self {
        Self {
            theme: "dark-plus".to_string(),
            font_size: 14,
            font_family: "'Cascadia Code', 'JetBrains Mono', 'Fira Code', Consolas, 'Courier New', monospace".to_string(),
            tab_size: 2,
            word_wrap: "off".to_string(),
            minimap: true,
            line_numbers: "on".to_string(),
            auto_save: "off".to_string(),
            recent_workspaces: Vec::new(),
            last_workspace: None,
            ai_api_mode: "responses".to_string(),
            ai_provider_id: "openai".to_string(),
            ai_default_model: "gpt-6".to_string(),
            ai_default_variant: "medium".to_string(),
            ai_auto_approve_commands: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeLoadResult {
    pub config: Value,
    pub config_path: String,
    pub exists: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCodeSaveResult {
    pub success: bool,
    pub config_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn home_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

pub fn get_opencode_config_path() -> PathBuf {
    home_dir().join(".config").join("opencode").join("opencode.json")
}

pub fn get_ide_data_dir() -> PathBuf {
    home_dir().join(".opendevide")
}

pub fn get_settings_path() -> PathBuf {
    get_ide_data_dir().join("settings.json")
}

pub fn get_chats_path() -> PathBuf {
    get_ide_data_dir().join("chats.json")
}

fn ensure_parent_dir(path: &Path) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        if !parent.exists() {
            fs::create_dir_all(parent)?;
        }
    }
    Ok(())
}

pub fn load_opencode_config() -> OpenCodeLoadResult {
    let config_path = get_opencode_config_path();
    let config_path_str = config_path.to_string_lossy().to_string();
    if config_path.exists() {
        if let Ok(raw) = fs::read_to_string(&config_path) {
            if let Ok(parsed) = serde_json::from_str::<Value>(&raw) {
                return OpenCodeLoadResult {
                    config: parsed,
                    config_path: config_path_str,
                    exists: true,
                };
            }
        }
    }
    OpenCodeLoadResult {
        config: json!({
            "provider": {
                "openai": {
                    "options": {
                        "baseURL": "https://api.openai.com/v1",
                        "apiKey": ""
                    },
                    "models": {}
                }
            },
            "agent": {
                "build": { "options": { "store": false } },
                "plan": { "options": { "store": false } }
            },
            "$schema": "https://opencode.ai/config.json"
        }),
        config_path: config_path_str,
        exists: false,
    }
}

pub fn save_opencode_config(config: Value) -> OpenCodeSaveResult {
    let config_path = get_opencode_config_path();
    let config_path_str = config_path.to_string_lossy().to_string();
    if let Err(e) = ensure_parent_dir(&config_path) {
        return OpenCodeSaveResult {
            success: false,
            config_path: config_path_str,
            error: Some(e.to_string()),
        };
    }
    match serde_json::to_string_pretty(&config) {
        Ok(serialized) => match fs::write(&config_path, serialized) {
            Ok(_) => OpenCodeSaveResult {
                success: true,
                config_path: config_path_str,
                error: None,
            },
            Err(e) => OpenCodeSaveResult {
                success: false,
                config_path: config_path_str,
                error: Some(e.to_string()),
            },
        },
        Err(e) => OpenCodeSaveResult {
            success: false,
            config_path: config_path_str,
            error: Some(e.to_string()),
        },
    }
}

pub fn load_settings() -> IdeSettings {
    let settings_path = get_settings_path();
    let mut base = serde_json::to_value(IdeSettings::default()).unwrap_or(json!({}));
    if settings_path.exists() {
        if let Ok(raw) = fs::read_to_string(&settings_path) {
            if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&raw) {
                if let Value::Object(ref mut base_map) = base {
                    for (k, v) in map {
                        base_map.insert(k, v);
                    }
                }
            }
        }
    }
    serde_json::from_value(base).unwrap_or_default()
}

pub fn save_settings(partial: Value) -> IdeSettings {
    let current = load_settings();
    let mut base = serde_json::to_value(current).unwrap_or(json!({}));
    if let (Value::Object(ref mut base_map), Value::Object(patch_map)) = (&mut base, partial) {
        for (k, v) in patch_map {
            base_map.insert(k, v);
        }
    }
    let next: IdeSettings = serde_json::from_value(base).unwrap_or_default();
    let settings_path = get_settings_path();
    if ensure_parent_dir(&settings_path).is_ok() {
        if let Ok(serialized) = serde_json::to_string_pretty(&next) {
            let _ = fs::write(&settings_path, serialized);
        }
    }
    next
}

pub fn add_recent_workspace(workspace_path: String) -> IdeSettings {
    let current = load_settings();
    let normalized = fs::canonicalize(&workspace_path)
        .map(|p| {
            let s = p.to_string_lossy().to_string();
            s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
        })
        .unwrap_or(workspace_path);

    let norm_lower = normalized.to_lowercase();
    let mut recent: Vec<String> = current
        .recent_workspaces
        .into_iter()
        .filter(|p| p.to_lowercase() != norm_lower)
        .collect();
    recent.insert(0, normalized.clone());
    recent.truncate(12);

    save_settings(json!({
        "recentWorkspaces": recent,
        "lastWorkspace": normalized
    }))
}

pub fn load_chats() -> Vec<Value> {
    let chats_path = get_chats_path();
    if chats_path.exists() {
        if let Ok(raw) = fs::read_to_string(&chats_path) {
            if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(&raw) {
                return arr;
            }
        }
    }
    Vec::new()
}

pub fn save_chats(chats: Vec<Value>) -> bool {
    let chats_path = get_chats_path();
    if ensure_parent_dir(&chats_path).is_err() {
        return false;
    }
    match serde_json::to_string_pretty(&chats) {
        Ok(serialized) => fs::write(&chats_path, serialized).is_ok(),
        Err(_) => false,
    }
}
