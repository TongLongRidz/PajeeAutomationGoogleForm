#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod cdp;

use bridge::BridgeState;
use cdp::FillFieldInput;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::State;

fn settings_file() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        // When running inside desktop-rust/src-tauri/target/release/, use project root settings.json
        for ancestor in exe.ancestors().skip(1) {
            let candidate = ancestor.join("settings.json");
            if candidate.exists() {
                return candidate;
            }
        }
        // Otherwise portable: save settings.json right next to the .exe
        if let Some(dir) = exe.parent() {
            return dir.join("settings.json");
        }
    }
    PathBuf::from("settings.json")
}

#[tauri::command]
fn load_settings() -> Value {
    let path = settings_file();
    if let Ok(raw) = std::fs::read_to_string(path) {
        let cleaned = raw.trim_start_matches('\u{feff}');
        if let Ok(parsed) = serde_json::from_str::<Value>(cleaned) {
            return json!({ "ok": true, "settings": parsed });
        }
    }
    json!({ "ok": true, "settings": null })
}

#[tauri::command]
fn save_settings(settings: Value) -> Value {
    let path = settings_file();
    match serde_json::to_string_pretty(&settings) {
        Ok(content) => match std::fs::write(path, content) {
            Ok(_) => json!({ "ok": true }),
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        },
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

#[tauri::command]
async fn get_open_forms(bridge: State<'_, Arc<BridgeState>>) -> Result<Value, String> {
    if bridge.is_connected().await {
        match bridge.request("LIST_FORM_TABS", json!({}), 5).await {
            Ok(res) => {
                let tabs = res.get("tabs").cloned().unwrap_or_else(|| json!([]));
                return Ok(json!({
                    "ok": true,
                    "connected": true,
                    "mode": "extension",
                    "tabs": tabs
                }));
            }
            Err(_) => {}
        }
    }
    if cdp::is_cdp_ready().await {
        if let Ok(tabs) = cdp::list_open_form_tabs().await {
            return Ok(json!({
                "ok": true,
                "connected": true,
                "mode": "cdp",
                "tabs": tabs
            }));
        }
    }
    Ok(json!({ "ok": true, "connected": false, "mode": "none", "tabs": [] }))
}

#[tauri::command]
async fn launch_browser(url: Option<String>, bridge: State<'_, Arc<BridgeState>>) -> Result<Value, String> {
    if bridge.is_connected().await {
        if let Some(u) = url {
            let res = bridge.request("OPEN_TAB", json!({ "url": u }), 10).await;
            return Ok(res.unwrap_or_else(|e| json!({ "ok": false, "error": e })));
        }
        return Ok(json!({ "ok": true }));
    }
    match cdp::ensure_browser_running(url.as_deref()).await {
        Ok(_) => Ok(json!({ "ok": true })),
        Err(e) => Ok(json!({ "ok": false, "error": e })),
    }
}

#[tauri::command]
async fn smart_scan(url: Option<String>, bridge: State<'_, Arc<BridgeState>>) -> Result<Value, String> {
    let clean_url = url.unwrap_or_default().trim().to_string();
    if bridge.is_connected().await {
        return Ok(bridge
            .request("SMART_SCAN", json!({ "url": clean_url }), 30)
            .await
            .unwrap_or_else(|e| json!({ "ok": false, "error": e })));
    }
    if cdp::is_cdp_ready().await {
        if clean_url.is_empty() {
            if let Ok(tabs) = cdp::list_open_form_tabs().await {
                if let Some(first) = tabs.first() {
                    return Ok(cdp::scan_existing_tab(&first.id)
                        .await
                        .unwrap_or_else(|e| json!({ "ok": false, "error": e })));
                }
            }
            return Ok(json!({ "ok": false, "error": "ไม่พบแท็บ Google Form ที่เปิดอยู่" }));
        }
        return Ok(cdp::open_and_scan_url(&clean_url)
            .await
            .unwrap_or_else(|e| json!({ "ok": false, "error": e })));
    }
    Ok(json!({
        "ok": false,
        "error": "ยังไม่ได้เชื่อมกับ Brave — โหลดโฟลเดอร์ chrome-extension ใน brave://extensions (ทำครั้งเดียว) แล้วกดสำรวจได้เลย"
    }))
}

#[tauri::command]
async fn scan_tab(target_id: String, bridge: State<'_, Arc<BridgeState>>) -> Result<Value, String> {
    if bridge.is_connected().await {
        return Ok(bridge
            .request("SCAN_TAB", json!({ "tabId": target_id }), 15)
            .await
            .unwrap_or_else(|e| json!({ "ok": false, "error": e })));
    }
    Ok(cdp::scan_existing_tab(&target_id)
        .await
        .unwrap_or_else(|e| json!({ "ok": false, "error": e })))
}

#[tauri::command]
async fn open_and_scan(url: String, bridge: State<'_, Arc<BridgeState>>) -> Result<Value, String> {
    if bridge.is_connected().await {
        return Ok(bridge
            .request("OPEN_AND_SCAN_FORM", json!({ "url": url }), 30)
            .await
            .unwrap_or_else(|e| json!({ "ok": false, "error": e })));
    }
    Ok(cdp::open_and_scan_url(&url)
        .await
        .unwrap_or_else(|e| json!({ "ok": false, "error": e })))
}

#[tauri::command]
async fn fill_tab(
    target_id: String,
    fields: Vec<FillFieldInput>,
    bridge: State<'_, Arc<BridgeState>>,
) -> Result<Value, String> {
    if bridge.is_connected().await {
        return Ok(bridge
            .request(
                "FILL_TAB",
                json!({ "tabId": target_id, "fields": fields }),
                15,
            )
            .await
            .unwrap_or_else(|e| json!({ "ok": false, "error": e })));
    }
    Ok(cdp::fill_existing_tab(&target_id, fields)
        .await
        .unwrap_or_else(|e| json!({ "ok": false, "error": e })))
}

#[tauri::command]
async fn ask_ai(
    provider: String,
    prompt: String,
    bridge: State<'_, Arc<BridgeState>>,
) -> Result<Value, String> {
    if bridge.is_connected().await {
        return Ok(bridge
            .request(
                "ASK_AI_POPUP",
                json!({ "provider": provider, "prompt": prompt }),
                95,
            )
            .await
            .unwrap_or_else(|e| json!({ "ok": false, "error": e })));
    }
    Ok(cdp::ask_ai(&provider, &prompt)
        .await
        .unwrap_or_else(|e| json!({ "ok": false, "error": e })))
}

fn main() {
    let bridge = BridgeState::new();
    bridge::spawn_bridge_server(bridge.clone());

    tauri::Builder::default()
        .manage(bridge)
        .on_window_event(|_window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                std::process::exit(0);
            }
        })
        .invoke_handler(tauri::generate_handler![
            load_settings,
            save_settings,
            get_open_forms,
            launch_browser,
            smart_scan,
            scan_tab,
            open_and_scan,
            fill_tab,
            ask_ai
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
