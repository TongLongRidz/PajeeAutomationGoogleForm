use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Command;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::time::{Duration, Instant};
use tokio::time::sleep;
use tokio_tungstenite::{connect_async, tungstenite::Message};

const CDP_BASE: &str = "http://127.0.0.1:9222";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CdpTarget {
    pub id: String,
    pub title: String,
    pub url: String,
    #[serde(rename = "type")]
    pub target_type: String,
    #[serde(default)]
    pub web_socket_debugger_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FillFieldInput {
    pub dom_index: usize,
    #[serde(rename = "type")]
    pub field_type: String,
    pub value: String,
}

fn parse_reg_value(output: &str) -> Option<String> {
    for line in output.lines() {
        if let Some(idx) = line.find("REG_SZ") {
            let val = line[idx + 6..].trim();
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
    }
    None
}

fn extract_exe_path(cmd: &str) -> Option<String> {
    let trimmed = cmd.trim();
    if let Some(rest) = trimmed.strip_prefix('"') {
        if let Some(end) = rest.find('"') {
            return Some(rest[..end].to_string());
        }
    }
    trimmed.split_whitespace().next().map(|s| s.to_string())
}

fn find_default_windows_browser() -> Option<String> {
    let mut reg1 = Command::new("reg");
    reg1.args([
        "query",
        r"HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice",
        "/v",
        "ProgId",
    ]);
    #[cfg(windows)]
    reg1.creation_flags(0x08000000);
    let out = reg1.output().ok()?;
    let prog_id = parse_reg_value(&String::from_utf8_lossy(&out.stdout))?;

    let mut reg2 = Command::new("reg");
    reg2.args([
        "query",
        &format!(r"HKCR\{}\shell\open\command", prog_id),
        "/ve",
    ]);
    #[cfg(windows)]
    reg2.creation_flags(0x08000000);
    let cmd_out = reg2.output().ok()?;
    let raw_cmd = parse_reg_value(&String::from_utf8_lossy(&cmd_out.stdout))?;
    let exe = extract_exe_path(&raw_cmd)?;
    if PathBuf::from(&exe).exists() {
        Some(exe)
    } else {
        None
    }
}

fn find_browser_exe() -> Option<String> {
    if let Some(default_exe) = find_default_windows_browser() {
        return Some(default_exe);
    }

    let local_app = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let candidates = vec![
        r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe".to_string(),
        r"C:\Program Files (x86)\BraveSoftware\Brave-Browser\Application\brave.exe".to_string(),
        format!(r"{}\BraveSoftware\Brave-Browser\Application\brave.exe", local_app),
        r"C:\Program Files\Google\Chrome\Application\chrome.exe".to_string(),
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe".to_string(),
        format!(r"{}\Google\Chrome\Application\chrome.exe", local_app),
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe".to_string(),
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe".to_string(),
    ];
    candidates.into_iter().find(|p| PathBuf::from(p).exists())
}

fn browser_profile_dir() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    let dir = base.join("gform-autofill").join("browser-profile");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub async fn is_cdp_ready() -> bool {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(800))
        .build()
        .ok();
    let Some(client) = client else { return false };
    client
        .get(format!("{}/json/version", CDP_BASE))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false)
}

pub async fn ensure_browser_running(initial_url: Option<&str>) -> Result<(), String> {
    if is_cdp_ready().await {
        if let Some(url) = initial_url {
            let _ = create_tab(url).await;
        }
        return Ok(());
    }

    let exe = find_browser_exe()
        .ok_or_else(|| "ไม่พบ Chrome หรือ Microsoft Edge ในเครื่อง".to_string())?;
    let profile = browser_profile_dir();

    let mut cmd = Command::new(exe);
    cmd.arg("--remote-debugging-port=9222")
        .arg(format!("--user-data-dir={}", profile.display()))
        .arg("--no-first-run")
        .arg("--no-default-browser-check");
    if let Some(url) = initial_url {
        cmd.arg(url);
    }

    cmd.spawn()
        .map_err(|e| format!("เปิดเบราว์เซอร์ไม่สำเร็จ: {}", e))?;

    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(12) {
        if is_cdp_ready().await {
            return Ok(());
        }
        sleep(Duration::from_millis(300)).await;
    }

    Err("รอเชื่อมต่อเบราว์เซอร์นานเกินไป กรุณาลองกดอีกครั้ง".to_string())
}

pub async fn list_targets() -> Result<Vec<CdpTarget>, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(format!("{}/json/list", CDP_BASE))
        .send()
        .await
        .map_err(|_| "ยังไม่ได้เชื่อมต่อเบราว์เซอร์ กรุณากด \"เปิดเบราว์เซอร์\" ก่อน".to_string())?;
    resp.json::<Vec<CdpTarget>>()
        .await
        .map_err(|e| format!("อ่านรายการแท็บไม่สำเร็จ: {}", e))
}

pub async fn list_open_form_tabs() -> Result<Vec<CdpTarget>, String> {
    let all = list_targets().await?;
    Ok(all
        .into_iter()
        .filter(|t| t.target_type == "page" && t.url.contains("docs.google.com/forms"))
        .collect())
}

pub async fn create_tab(url: &str) -> Result<CdpTarget, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;
    let encoded = urlencoding::encode(url);
    let resp = client
        .put(format!("{}/json/new?{}", CDP_BASE, encoded))
        .send()
        .await
        .map_err(|e| format!("เปิดแท็บใหม่ไม่สำเร็จ: {}", e))?;
    resp.json::<CdpTarget>()
        .await
        .map_err(|e| format!("อ่านข้อมูลแท็บใหม่ไม่สำเร็จ: {}", e))
}

pub async fn close_tab(target_id: &str) {
    if let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
    {
        let _ = client
            .get(format!("{}/json/close/{}", CDP_BASE, target_id))
            .send()
            .await;
    }
}

pub async fn activate_tab(target_id: &str) {
    if let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
    {
        let _ = client
            .get(format!("{}/json/activate/{}", CDP_BASE, target_id))
            .send()
            .await;
    }
}

async fn cdp_call(ws_url: &str, method: &str, params: Value) -> Result<Value, String> {
    let (mut ws, _) = connect_async(ws_url)
        .await
        .map_err(|e| format!("เชื่อมต่อแท็บเบราว์เซอร์ไม่สำเร็จ: {}", e))?;

    let req = json!({
        "id": 1,
        "method": method,
        "params": params
    });
    ws.send(Message::Text(req.to_string().into()))
        .await
        .map_err(|e| e.to_string())?;

    while let Some(msg) = ws.next().await {
        let msg = msg.map_err(|e| e.to_string())?;
        if let Message::Text(txt) = msg {
            if let Ok(val) = serde_json::from_str::<Value>(&txt) {
                if val.get("id").and_then(|v| v.as_u64()) == Some(1) {
                    let _ = ws.close(None).await;
                    if let Some(err) = val.get("error") {
                        return Err(format!("CDP error: {}", err));
                    }
                    return Ok(val.get("result").cloned().unwrap_or(Value::Null));
                }
            }
        }
    }
    Err("ไม่ได้รับการตอบกลับจากเบราว์เซอร์".to_string())
}

pub async fn eval_js(ws_url: &str, expression: &str) -> Result<Value, String> {
    let res = cdp_call(
        ws_url,
        "Runtime.evaluate",
        json!({
            "expression": expression,
            "awaitPromise": true,
            "returnByValue": true
        }),
    )
    .await?;

    if let Some(exc) = res.get("exceptionDetails") {
        return Err(format!("Script error: {}", exc));
    }

    Ok(res
        .get("result")
        .and_then(|r| r.get("value"))
        .cloned()
        .unwrap_or(Value::Null))
}

async fn get_ws_for_target(target_id: &str) -> Result<CdpTarget, String> {
    let targets = list_targets().await?;
    targets
        .into_iter()
        .find(|t| t.id == target_id)
        .ok_or_else(|| "ไม่พบแท็บฟอร์มนี้แล้ว (อาจถูกปิดไป)".to_string())
}

const SCAN_JS: &str = r#"(() => {
  const url = location.href;
  if (url.includes('accounts.google.com') || url.includes('ServiceLogin')) {
    return { ok: false, needsLogin: true, url, error: 'ฟอร์มนี้ต้องล็อกอินด้วยอีเมลองค์กรก่อน' };
  }
  if (!url.includes('docs.google.com/forms')) {
    return { ok: false, url, error: 'แท็บนี้ไม่ใช่หน้า Google Form' };
  }
  const h1 =
    document.querySelector('[role="heading"][aria-level="1"]') ||
    document.querySelector('.F9yp7e') ||
    document.querySelector('h1');
  const formTitle = h1 ? h1.textContent.trim() : document.title;

  const items = Array.from(document.querySelectorAll('[role="listitem"]'));
  const fields = [];
  items.forEach((item, domIndex) => {
    const heading = item.querySelector('[role="heading"]');
    if (!heading) return;
    const rawTitle = heading.innerText || heading.textContent || '';
    const title = rawTitle.replace(/\s*\*\s*$/, '').replace(/\s+/g, ' ').trim();
    if (!title) return;

    const required =
      Boolean(heading.querySelector('[aria-label*="Required"], [aria-label*="จำเป็น"]')) ||
      /\*\s*$/.test(rawTitle.trim());

    const textInput = item.querySelector(
      'input[type="text"], input[type="email"], input[type="tel"], input[type="number"], input[type="url"]'
    );
    const textarea = item.querySelector('textarea');
    const radios = Array.from(item.querySelectorAll('[role="radio"]'));
    const checkboxes = Array.from(item.querySelectorAll('[role="checkbox"]'));
    const listbox = item.querySelector('[role="listbox"]');

    let type = null;
    let options = [];
    if (textarea) type = 'textarea';
    else if (textInput) type = 'text';
    else if (radios.length > 0) {
      type = 'radio';
      options = radios
        .map((r) => (r.getAttribute('data-value') || r.getAttribute('aria-label') || r.textContent || '').trim())
        .filter(Boolean);
    } else if (checkboxes.length > 0) {
      type = 'checkbox';
      options = checkboxes
        .map((c) => (c.getAttribute('data-answer-value') || c.getAttribute('aria-label') || c.textContent || '').trim())
        .filter(Boolean);
    } else if (listbox) {
      type = 'dropdown';
      options = Array.from(listbox.querySelectorAll('[role="option"]'))
        .map((o) => (o.getAttribute('data-value') || o.textContent || '').trim())
        .filter((v) => v && v !== 'เลือก' && v !== 'Choose');
    }

    if (!type) return;
    fields.push({ fieldId: fields.length, domIndex, title, required, type, options });
  });

  return { ok: true, formTitle, url, fields };
})()"#;

pub async fn scan_existing_tab(target_id: &str) -> Result<Value, String> {
    let target = get_ws_for_target(target_id).await?;
    let ws = target
        .web_socket_debugger_url
        .ok_or_else(|| "ไม่สามารถเชื่อมต่อแท็บนี้ได้".to_string())?;
    let mut res = eval_js(&ws, SCAN_JS).await?;
    if let Some(obj) = res.as_object_mut() {
        obj.insert("targetId".to_string(), json!(target.id));
    }
    Ok(res)
}

pub async fn open_and_scan_url(url: &str) -> Result<Value, String> {
    ensure_browser_running(None).await?;
    let tab = create_tab(url).await?;
    let ws = tab
        .web_socket_debugger_url
        .clone()
        .ok_or_else(|| "ไม่สามารถเชื่อมต่อแท็บใหม่ได้".to_string())?;

    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(15) {
        let ready = eval_js(
            &ws,
            "({ ready: document.readyState === 'complete', count: document.querySelectorAll('[role=\"listitem\"]').length, login: location.href.includes('accounts.google.com') })",
        )
        .await
        .unwrap_or(Value::Null);
        let count = ready.get("count").and_then(|v| v.as_u64()).unwrap_or(0);
        let login = ready.get("login").and_then(|v| v.as_bool()).unwrap_or(false);
        if count > 0 || login {
            break;
        }
        sleep(Duration::from_millis(350)).await;
    }

    let mut res = eval_js(&ws, SCAN_JS).await?;
    if let Some(obj) = res.as_object_mut() {
        obj.insert("targetId".to_string(), json!(tab.id));
    }
    Ok(res)
}

pub async fn fill_existing_tab(
    target_id: &str,
    fields: Vec<FillFieldInput>,
) -> Result<Value, String> {
    let target = get_ws_for_target(target_id).await?;
    let ws = target
        .web_socket_debugger_url
        .ok_or_else(|| "ไม่สามารถเชื่อมต่อแท็บฟอร์มนี้ได้".to_string())?;

    activate_tab(&target.id).await;
    let _ = cdp_call(&ws, "Page.bringToFront", json!({})).await;

    let fields_json = serde_json::to_string(&fields).map_err(|e| e.to_string())?;
    let script = format!(
        r#"(async (fieldsToFill) => {{
          function setNativeValue(el, value) {{
            el.focus();
            const proto = el.tagName === 'TEXTAREA'
              ? window.HTMLTextAreaElement.prototype
              : window.HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(el, value);
            else el.value = value;
            el.dispatchEvent(new Event('input', {{ bubbles: true }}));
            el.dispatchEvent(new Event('change', {{ bubbles: true }}));
            el.blur();
          }}
          const matches = (label, val) => {{
            const a = label.trim().toLowerCase();
            const b = val.toLowerCase();
            return a === b || a.includes(b);
          }};
          let filledCount = 0;
          const filledIndices = [];
          const items = Array.from(document.querySelectorAll('[role="listitem"]'));
          for (const f of fieldsToFill) {{
            const val = (f.value ?? '').toString().trim();
            if (!val) continue;
            const item = items[f.domIndex];
            if (!item) continue;
            let done = false;
            if (f.type === 'textarea' || f.type === 'text') {{
              const el = f.type === 'textarea'
                ? item.querySelector('textarea')
                : item.querySelector('input[type="text"], input[type="email"], input[type="tel"], input[type="number"], input[type="url"]');
              if (el) {{ setNativeValue(el, val); done = true; }}
            }} else if (f.type === 'radio') {{
              const target = Array.from(item.querySelectorAll('[role="radio"]')).find((r) =>
                matches(r.getAttribute('data-value') || r.getAttribute('aria-label') || r.textContent || '', val)
              );
              if (target) {{ target.click(); done = true; }}
            }} else if (f.type === 'checkbox') {{
              const wanted = val.split(',').map((s) => s.trim()).filter(Boolean);
              for (const cb of item.querySelectorAll('[role="checkbox"]')) {{
                const label = cb.getAttribute('data-answer-value') || cb.getAttribute('aria-label') || cb.textContent || '';
                if (wanted.some((w) => matches(label, w)) && cb.getAttribute('aria-checked') !== 'true') {{
                  cb.click();
                  done = true;
                }}
              }}
            }} else if (f.type === 'dropdown') {{
              const listbox = item.querySelector('[role="listbox"]');
              if (listbox) {{
                listbox.click();
                await new Promise((r) => setTimeout(r, 300));
                const opt = Array.from(document.querySelectorAll('[role="option"]')).find((o) =>
                  matches(o.getAttribute('data-value') || o.textContent || '', val)
                );
                if (opt) {{ opt.click(); done = true; await new Promise((r) => setTimeout(r, 200)); }}
              }}
            }}
            if (done) {{
              filledCount++;
              filledIndices.push(f.domIndex);
            }}
          }}
          window.scrollTo({{ top: 0, behavior: 'smooth' }});
          return {{ ok: true, filledCount, filledIndices }};
        }})({})"#,
        fields_json
    );

    eval_js(&ws, &script).await
}

pub async fn ask_ai(provider: &str, prompt: &str) -> Result<Value, String> {
    ensure_browser_running(None).await?;
    let is_gpt = provider == "chatgpt";
    let ai_url = if is_gpt {
        "https://chatgpt.com/"
    } else {
        "https://gemini.google.com/app"
    };
    let label = if is_gpt { "ChatGPT" } else { "Gemini" };

    let tab = create_tab(ai_url).await?;
    let ws = tab
        .web_socket_debugger_url
        .clone()
        .ok_or_else(|| "เชื่อมต่อแท็บ AI ไม่สำเร็จ".to_string())?;
    activate_tab(&tab.id).await;

    let prov_lit = if is_gpt { "chatgpt" } else { "gemini" };
    let prompt_json = serde_json::to_string(prompt).map_err(|e| e.to_string())?;

    // Wait for input box
    let start = Instant::now();
    let mut found_input = false;
    while start.elapsed() < Duration::from_secs(25) {
        let check = eval_js(
            &ws,
            &format!(
                r#"(() => {{
                  const sels = '{}' === 'gemini'
                    ? ['.ql-editor[contenteditable="true"]', 'rich-textarea [contenteditable="true"]', '[role="textbox"][contenteditable="true"]']
                    : ['#prompt-textarea', '[role="textbox"][contenteditable="true"]', 'textarea'];
                  return sels.some(s => document.querySelector(s));
                }})()"#,
                prov_lit
            ),
        )
        .await
        .unwrap_or(Value::Bool(false));
        if check.as_bool() == Some(true) {
            found_input = true;
            break;
        }
        sleep(Duration::from_millis(300)).await;
    }

    if !found_input {
        return Ok(json!({
            "ok": false,
            "error": format!("ไม่พบช่องแชทของ {} กรุณาล็อกอินในแท็บที่เปิดขึ้นแล้วลองอีกครั้ง", label)
        }));
    }

    let read_js = format!(
        r#"(() => {{
          const prov = '{}';
          const nodes = prov === 'gemini'
            ? document.querySelectorAll('model-response message-content .markdown, model-response .model-response-text, model-response message-content')
            : document.querySelectorAll('[data-message-author-role="assistant"] .markdown, [data-message-author-role="assistant"]');
          const generating = prov === 'gemini'
            ? Boolean(document.querySelector('button[aria-label*="Stop"], button[aria-label*="หยุด"], .stop-icon'))
            : Boolean(document.querySelector('button[data-testid="stop-button"], button[aria-label*="Stop"], button[aria-label*="หยุด"]'));
          const seen = new Set();
          const texts = [];
          for (const n of nodes) {{
            const t = (n.innerText || n.textContent || '').trim();
            if (t && !seen.has(t)) {{ seen.add(t); texts.push(t); }}
          }}
          return {{ count: texts.length, latest: texts[texts.length - 1] || '', generating }};
        }})()"#,
        prov_lit
    );

    let before_count = eval_js(&ws, &read_js)
        .await
        .ok()
        .and_then(|v| v.get("count").and_then(|c| c.as_u64()))
        .unwrap_or(0);

    // Insert prompt and click send
    let send_js = format!(
        r#"(async (text) => {{
          const prov = '{}';
          const sels = prov === 'gemini'
            ? ['.ql-editor[contenteditable="true"]', 'rich-textarea [contenteditable="true"]', '[role="textbox"][contenteditable="true"]']
            : ['#prompt-textarea', '[role="textbox"][contenteditable="true"]', 'textarea'];
          let el = null;
          for (const s of sels) {{ el = document.querySelector(s); if (el) break; }}
          if (!el) return false;
          el.focus();
          if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {{
            const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
            if (setter) setter.call(el, text); else el.value = text;
            el.dispatchEvent(new Event('input', {{ bubbles: true }}));
          }} else {{
            el.innerHTML = '';
            const p = document.createElement('p');
            p.textContent = text;
            el.appendChild(p);
            el.dispatchEvent(new InputEvent('input', {{ bubbles: true, inputType: 'insertText', data: text }}));
          }}
          await new Promise(r => setTimeout(r, 300));
          const sendSels = prov === 'gemini'
            ? ['button.send-button:not([disabled])', 'button[aria-label*="Send"]:not([disabled])', 'button[aria-label*="ส่ง"]:not([disabled])']
            : ['button[data-testid="send-button"]:not([disabled])', 'button[aria-label*="Send"]:not([disabled])', 'button[aria-label*="ส่ง"]:not([disabled])'];
          for (const s of sendSels) {{
            const btn = document.querySelector(s);
            if (btn) {{ btn.click(); return true; }}
          }}
          el.dispatchEvent(new KeyboardEvent('keydown', {{ key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }}));
          return true;
        }})({})"#,
        prov_lit, prompt_json
    );
    let _ = eval_js(&ws, &send_js).await;

    // Poll until response completes
    let poll_start = Instant::now();
    let mut last_text = String::new();
    let mut stable_ticks = 0u32;

    while poll_start.elapsed() < Duration::from_secs(60) {
        sleep(Duration::from_millis(450)).await;
        if let Ok(state) = eval_js(&ws, &read_js).await {
            let count = state.get("count").and_then(|v| v.as_u64()).unwrap_or(0);
            let latest = state
                .get("latest")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let generating = state
                .get("generating")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);

            if count > before_count && latest.len() > 10 {
                if latest == last_text && !generating {
                    stable_ticks += 1;
                    if stable_ticks >= 2 {
                        close_tab(&tab.id).await;
                        return Ok(json!({ "ok": true, "answer": latest }));
                    }
                } else {
                    last_text = latest;
                    stable_ticks = 0;
                }
            }
        }
    }

    if !last_text.is_empty() {
        close_tab(&tab.id).await;
        return Ok(json!({ "ok": true, "answer": last_text }));
    }

    Ok(json!({
        "ok": false,
        "error": format!("{} ตอบช้าเกินไป ลองใหม่อีกครั้ง", label)
    }))
}
