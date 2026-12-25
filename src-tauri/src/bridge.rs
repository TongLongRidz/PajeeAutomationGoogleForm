use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot, Mutex};
use tokio_tungstenite::{accept_async, tungstenite::Message};

pub const BRIDGE_ADDR: &str = "127.0.0.1:17321";

pub struct BridgeState {
    sender: Mutex<Option<mpsc::UnboundedSender<String>>>,
    pending: Mutex<HashMap<String, oneshot::Sender<Value>>>,
    next_id: AtomicU64,
}

impl BridgeState {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            sender: Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
        })
    }

    pub async fn is_connected(&self) -> bool {
        self.sender.lock().await.is_some()
    }

    pub async fn request(&self, action: &str, payload: Value, timeout_secs: u64) -> Result<Value, String> {
        let tx = {
            let guard = self.sender.lock().await;
            guard.clone()
        };
        let Some(tx) = tx else {
            return Err(
                "ยังไม่ได้เชื่อมต่อกับเบราว์เซอร์ กรุณาโหลดส่วนขยาย chrome-extension ใน Brave/Chrome ก่อน"
                    .to_string(),
            );
        };

        let id = format!("req_{}", self.next_id.fetch_add(1, Ordering::Relaxed));
        let (resp_tx, resp_rx) = oneshot::channel();
        {
            self.pending.lock().await.insert(id.clone(), resp_tx);
        }

        let msg = json!({
            "id": id,
            "action": action,
            "payload": payload
        });

        if tx.send(msg.to_string()).is_err() {
            self.pending.lock().await.remove(&id);
            *self.sender.lock().await = None;
            return Err("การเชื่อมต่อกับส่วนขยายเบราว์เซอร์ขาดหาย กรุณารอสักครู่แล้วลองใหม่".to_string());
        }

        match tokio::time::timeout(Duration::from_secs(timeout_secs), resp_rx).await {
            Ok(Ok(val)) => Ok(val),
            Ok(Err(_)) => Err("การเชื่อมต่อกับเบราว์เซอร์ถูกตัดก่อนได้รับคำตอบ".to_string()),
            Err(_) => {
                self.pending.lock().await.remove(&id);
                Err("หมดเวลารอคำตอบจากเบราว์เซอร์".to_string())
            }
        }
    }
}

pub fn spawn_bridge_server(state: Arc<BridgeState>) {
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = TcpListener::bind(BRIDGE_ADDR).await else {
            return;
        };

        while let Ok((stream, _)) = listener.accept().await {
            let state = state.clone();
            tauri::async_runtime::spawn(async move {
                let Ok(ws) = accept_async(stream).await else {
                    return;
                };
                let (mut ws_tx, mut ws_rx) = ws.split();
                let (tx, mut rx) = mpsc::unbounded_channel::<String>();

                {
                    *state.sender.lock().await = Some(tx);
                }

                let writer = tauri::async_runtime::spawn(async move {
                    while let Some(text) = rx.recv().await {
                        if ws_tx.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                });

                while let Some(Ok(msg)) = ws_rx.next().await {
                    if let Message::Text(txt) = msg {
                        if let Ok(val) = serde_json::from_str::<Value>(&txt) {
                            if val.get("type").and_then(|t| t.as_str()) == Some("PING") {
                                continue;
                            }
                            if let Some(id) = val.get("id").and_then(|v| v.as_str()) {
                                if let Some(waiter) = state.pending.lock().await.remove(id) {
                                    let _ = waiter.send(val.get("result").cloned().unwrap_or(Value::Null));
                                }
                            }
                        }
                    }
                }

                writer.abort();
                *state.sender.lock().await = None;
                let mut pending = state.pending.lock().await;
                pending.clear();
            });
        }
    });
}
