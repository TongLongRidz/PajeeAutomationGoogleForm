/**
 * Background Service Worker for Google Form Fast-Fill & AI Helper
 * Also connects via WebSocket to the local Rust Desktop App (ws://127.0.0.1:17321)
 * so the desktop app can scan & fill forms directly inside this already-open browser!
 */

const DESKTOP_WS_URL = 'ws://127.0.0.1:17321';
let lastFormTabId = null;
let bridgeWs = null;
let bridgePingTimer = null;
const pendingDesktopAi = new Map();

chrome.runtime.onInstalled.addListener(() => {
  if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
  chrome.alarms.create('desktop-bridge-keepalive', { periodInMinutes: 0.5 });
  connectDesktopBridge();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create('desktop-bridge-keepalive', { periodInMinutes: 0.5 });
  connectDesktopBridge();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'desktop-bridge-keepalive') {
    connectDesktopBridge();
  }
});

// Reconnect when user switches to a Google Form tab
chrome.tabs.onActivated.addListener(() => {
  connectDesktopBridge();
});

function connectDesktopBridge() {
  if (bridgeWs && (bridgeWs.readyState === WebSocket.OPEN || bridgeWs.readyState === WebSocket.CONNECTING)) {
    return;
  }
  try {
    const ws = new WebSocket(DESKTOP_WS_URL);
    bridgeWs = ws;

    ws.onopen = () => {
      clearInterval(bridgePingTimer);
      bridgePingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'PING' }));
        }
      }, 20000);
    };

    ws.onmessage = async (event) => {
      let req;
      try {
        req = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!req?.id || !req?.action) return;
      const result = await handleDesktopAction(req.action, req.payload || {});
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ id: req.id, result }));
      }
    };

    ws.onclose = () => {
      clearInterval(bridgePingTimer);
      if (bridgeWs === ws) bridgeWs = null;
      setTimeout(connectDesktopBridge, 1000);
    };

    ws.onerror = () => {
      try {
        ws.close();
      } catch {}
    };
  } catch {}
}

// Start bridge immediately when worker wakes up
connectDesktopBridge();

function waitForTabComplete(tabId, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }, timeoutMs);

    function listener(updatedTabId, info) {
      if (updatedTabId === tabId && info.status === 'complete') {
        if (!done) {
          done = true;
          clearTimeout(timer);
          chrome.tabs.onUpdated.removeListener(listener);
          setTimeout(resolve, 600);
        }
      }
    }

    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError) {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        reject(new Error('ไม่พบแท็บที่ต้องการ'));
        return;
      }
      if (tab && tab.status === 'complete' && !done) {
        done = true;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        setTimeout(resolve, 400);
      }
    });
  });
}

function waitForFormDomReady(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const check = async () => {
      if (Date.now() - start >= timeoutMs) return resolve();
      try {
        const tab = await chrome.tabs.get(tabId);
        const url = tab.url || '';
        if (url.includes('accounts.google.com') || url.includes('ServiceLogin')) {
          return resolve();
        }
        if (url.includes('docs.google.com/forms')) {
          const [{ result }] = await chrome.scripting.executeScript({
            target: { tabId },
            func: () => document.querySelectorAll('[role="listitem"]').length > 0
          });
          if (result) return resolve();
        }
      } catch {}
      setTimeout(check, 120);
    };
    check();
  });
}

function waitForAiTabReady(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const check = async () => {
      if (Date.now() - start >= timeoutMs) return resolve();
      try {
        const tab = await chrome.tabs.get(tabId);
        const url = tab.url || '';
        if (url.includes('gemini.google.com') || url.includes('chatgpt.com') || url.includes('chat.openai.com')) {
          if (tab.status === 'interactive' || tab.status === 'complete') {
            return resolve();
          }
        }
      } catch {}
      setTimeout(check, 150);
    };
    check();
  });
}

async function sendToFormTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content-form.js']
    });
    return await chrome.tabs.sendMessage(tabId, message);
  }
}

async function sendToAiTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content-ai.js']
    });
    return await chrome.tabs.sendMessage(tabId, message);
  }
}

async function scanTab(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const url = tab.url || '';

  if (url.includes('accounts.google.com')) {
    return {
      ok: false,
      needsLogin: true,
      tabId,
      targetId: String(tabId),
      url,
      error: 'ฟอร์มนี้ต้องล็อกอินด้วยอีเมลองค์กรก่อน กรุณาล็อกอินในแท็บที่เปิดขึ้นแล้วลองอีกครั้ง'
    };
  }

  if (!url.includes('docs.google.com/forms')) {
    return {
      ok: false,
      tabId,
      targetId: String(tabId),
      url,
      error: 'หน้าปัจจุบันไม่ใช่ Google Form กรุณาวางลิงก์ Google Form หรือเปิดหน้าฟอร์มก่อน'
    };
  }

  const res = await sendToFormTab(tabId, { type: 'SCAN_FORM' });
  lastFormTabId = tabId;
  return {
    ...res,
    tabId,
    targetId: String(tabId),
    url
  };
}

async function handleDesktopAction(action, payload) {
  try {
    if (action === 'SMART_SCAN') {
      const url = (payload.url || '').trim();
      const openFormTabs = await chrome.tabs.query({ url: ['https://docs.google.com/forms/*'] });

      // Helper to extract form ID for matching already-open tabs
      const formIdOf = (u) => {
        const m = String(u || '').match(/\/forms\/d\/(?:e\/)?([a-zA-Z0-9_-]+)/);
        return m ? m[1] : null;
      };

      if (url) {
        const wantedId = formIdOf(url);
        const existing = wantedId
          ? openFormTabs.find((t) => formIdOf(t.url) === wantedId)
          : openFormTabs.find((t) => t.url === url);

        if (existing && existing.id) {
          return await scanTab(existing.id);
        }

        // Open URL in a tab and scan as soon as form DOM renders (no blind sleep)
        const tab = await chrome.tabs.create({ url, active: true });
        await waitForFormDomReady(tab.id, 15000);
        const res = await scanTab(tab.id);
        if (res?.ok) return res;

        // If opening failed (e.g. needsLogin) and user already has a form open, fallback to it
        if (openFormTabs.length > 0) {
          const fallbackTab = openFormTabs.find((t) => t.active) || openFormTabs[openFormTabs.length - 1];
          if (fallbackTab?.id) {
            return await scanTab(fallbackTab.id);
          }
        }
        return res;
      }

      // No URL pasted -> scan active or most recent open Google Form tab
      if (openFormTabs.length === 0) {
        return {
          ok: false,
          error: 'ไม่พบแท็บ Google Form ที่เปิดอยู่ กรุณาเปิดฟอร์มใน Brave หรือวางลิงก์ด้านบน'
        };
      }
      const activeForm = openFormTabs.find((t) => t.active) || openFormTabs[openFormTabs.length - 1];
      return await scanTab(activeForm.id);
    }

    if (action === 'LIST_FORM_TABS') {
      const tabs = await chrome.tabs.query({ url: ['https://docs.google.com/forms/*'] });
      return {
        ok: true,
        tabs: tabs.map((t) => ({
          id: String(t.id),
          title: t.title || t.url || 'Google Form',
          url: t.url || '',
          type: 'page'
        }))
      };
    }

    if (action === 'OPEN_TAB') {
      const tab = await chrome.tabs.create({ url: payload.url, active: true });
      return { ok: true, tabId: String(tab.id) };
    }

    if (action === 'SCAN_TAB') {
      const tabId = Number(payload.tabId);
      return await scanTab(tabId);
    }

    if (action === 'OPEN_AND_SCAN_FORM') {
      const url = (payload.url || '').trim();
      if (!url) return { ok: false, error: 'กรุณาวางลิงก์ Google Form' };
      const tab = await chrome.tabs.create({ url, active: true });
      await waitForFormDomReady(tab.id, 15000);
      return await scanTab(tab.id);
    }

    if (action === 'FILL_TAB') {
      const tabId = Number(payload.tabId);
      const tab = await chrome.tabs.get(tabId);
      await chrome.tabs.update(tabId, { active: true }).catch(() => {});
      if (tab.windowId) {
        await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      }
      await new Promise((r) => setTimeout(r, 50));
      return await sendToFormTab(tabId, {
        type: 'FILL_FORM',
        fields: payload.fields || []
      });
    }

    if (action === 'ASK_AI_POPUP') {
      const provider = payload.provider === 'chatgpt' ? 'chatgpt' : 'gemini';
      const aiUrl =
        provider === 'chatgpt' ? 'https://chatgpt.com/' : 'https://gemini.google.com/app';
      const requestId = `desk_ai_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

      const win = await chrome.windows.create({
        url: aiUrl,
        type: 'popup',
        width: 560,
        height: 760,
        focused: true
      });
      const aiTabId = win.tabs?.[0]?.id;
      if (!aiTabId) return { ok: false, error: 'ไม่สามารถเปิดหน้าต่าง AI ได้' };

      return await new Promise((resolve) => {
        const timeout = setTimeout(() => {
          pendingDesktopAi.delete(requestId);
          resolve({ ok: false, error: 'หมดเวลารอคำตอบจาก AI' });
        }, 85000);

        pendingDesktopAi.set(requestId, (ans) => {
          clearTimeout(timeout);
          pendingDesktopAi.delete(requestId);
          if (win.id) {
            setTimeout(() => chrome.windows.remove(win.id).catch(() => {}), 500);
          }
          resolve(ans);
        });

        waitForAiTabReady(aiTabId, 15000)
          .then(async () => {
            await sendToAiTab(aiTabId, {
              type: 'RUN_AI_PROMPT',
              requestId,
              fieldIndex: -1,
              prompt: payload.prompt,
              provider,
              autoClose: true
            });
          })
          .catch((err) => {
            clearTimeout(timeout);
            pendingDesktopAi.delete(requestId);
            resolve({ ok: false, error: err?.message || 'ส่ง Prompt ไปยังหน้าต่าง AI ไม่สำเร็จ' });
          });
      });
    }

    return { ok: false, error: 'Unknown action' };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      if (message.type === 'OPEN_AND_SCAN_FORM') {
        const targetUrl = (message.url || '').trim();
        if (!targetUrl) {
          sendResponse({ ok: false, error: 'กรุณาวางลิงก์ Google Form' });
          return;
        }

        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        let tab;
        if (activeTab && activeTab.id && !activeTab.url?.startsWith('chrome://')) {
          tab = await chrome.tabs.update(activeTab.id, { url: targetUrl, active: true });
        } else {
          tab = await chrome.tabs.create({ url: targetUrl, active: true });
        }

        await waitForFormDomReady(tab.id, 15000);
        const result = await scanTab(tab.id);
        sendResponse(result);
        return;
      }

      if (message.type === 'SCAN_CURRENT_TAB') {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!activeTab || !activeTab.id) {
          sendResponse({ ok: false, error: 'ไม่พบแท็บที่เปิดอยู่' });
          return;
        }
        const result = await scanTab(activeTab.id);
        sendResponse(result);
        return;
      }

      if (message.type === 'FILL_FORM') {
        let tabId = message.tabId || lastFormTabId;
        if (!tabId) {
          const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
          tabId = activeTab?.id;
        }
        if (!tabId) {
          sendResponse({ ok: false, error: 'ไม่พบแท็บ Google Form กรุณาสแกนฟอร์มก่อน' });
          return;
        }

        const result = await sendToFormTab(tabId, {
          type: 'FILL_FORM',
          fields: message.fields || []
        });

        try {
          await chrome.tabs.update(tabId, { active: true });
        } catch {}

        sendResponse(result);
        return;
      }

      if (message.type === 'ASK_AI_WINDOW') {
        const provider = message.provider === 'chatgpt' ? 'chatgpt' : 'gemini';
        const aiUrl =
          provider === 'chatgpt' ? 'https://chatgpt.com/' : 'https://gemini.google.com/app';

        const win = await chrome.windows.create({
          url: aiUrl,
          type: 'popup',
          width: 560,
          height: 760,
          focused: true
        });

        const aiTabId = win.tabs?.[0]?.id;
        if (!aiTabId) {
          sendResponse({ ok: false, error: 'ไม่สามารถเปิดหน้าต่าง AI ได้' });
          return;
        }

        waitForAiTabReady(aiTabId, 15000)
          .then(async () => {
            await sendToAiTab(aiTabId, {
              type: 'RUN_AI_PROMPT',
              requestId: message.requestId,
              fieldIndex: message.fieldIndex,
              prompt: message.prompt,
              provider,
              autoClose: Boolean(message.autoClose)
            });
          })
          .catch((err) => {
            chrome.runtime
              .sendMessage({
                type: 'AI_ANSWER_ERROR',
                requestId: message.requestId,
                fieldIndex: message.fieldIndex,
                error: err.message || 'ส่ง Prompt ไปยังหน้าต่าง AI ไม่สำเร็จ'
              })
              .catch(() => {});
          });

        sendResponse({ ok: true, windowId: win.id, tabId: aiTabId });
        return;
      }

      if (message.type === 'AI_ANSWER_READY') {
        // If this was requested by the Rust Desktop App, resolve its pending promise!
        if (message.requestId && pendingDesktopAi.has(message.requestId)) {
          pendingDesktopAi.get(message.requestId)({ ok: true, answer: message.answer || '' });
          sendResponse({ ok: true });
          return;
        }

        chrome.runtime.sendMessage(message).catch(() => {});
        if (message.autoClose && sender?.tab?.windowId) {
          setTimeout(() => {
            chrome.windows.remove(sender.tab.windowId).catch(() => {});
          }, 900);
        }
        sendResponse({ ok: true });
        return;
      }

      if (message.type === 'AI_STATUS_UPDATE' || message.type === 'AI_ANSWER_ERROR') {
        if (message.type === 'AI_ANSWER_ERROR' && message.requestId && pendingDesktopAi.has(message.requestId)) {
          pendingDesktopAi.get(message.requestId)({ ok: false, error: message.error || 'เกิดข้อผิดพลาด' });
          sendResponse({ ok: true });
          return;
        }
        chrome.runtime.sendMessage(message).catch(() => {});
        sendResponse({ ok: true });
        return;
      }

      sendResponse({ ok: false, error: 'Unknown message type' });
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();

  return true;
});
