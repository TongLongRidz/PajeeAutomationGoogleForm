/**
 * Content Script for Gemini (gemini.google.com) & ChatGPT (chatgpt.com)
 * Auto-pastes prompt, clicks send, waits for response, and sends answer back to Side Panel.
 * Includes a floating helper bar so users can also manually send/resend the latest answer anytime.
 */

(function () {
  if (window.__GFORM_AI_BRIDGE_LOADED__) return;
  window.__GFORM_AI_BRIDGE_LOADED__ = true;

  let activeRequest = null;

  function detectProvider() {
    return location.hostname.includes('gemini.google.com') ? 'gemini' : 'chatgpt';
  }

  function getInputEl(provider) {
    if (provider === 'gemini') {
      return (
        document.querySelector('.ql-editor[contenteditable="true"]') ||
        document.querySelector('rich-textarea [contenteditable="true"]') ||
        document.querySelector('[role="textbox"][contenteditable="true"]') ||
        document.querySelector('textarea')
      );
    }
    return (
      document.querySelector('#prompt-textarea[contenteditable="true"]') ||
      document.querySelector('div.ProseMirror[contenteditable="true"]') ||
      document.querySelector('#prompt-textarea') ||
      document.querySelector('[role="textbox"][contenteditable="true"]') ||
      document.querySelector('textarea')
    );
  }

  function getSendButton(provider) {
    if (provider === 'gemini') {
      return (
        document.querySelector('button.send-button:not([disabled])') ||
        document.querySelector('button[aria-label*="Send"]:not([disabled])') ||
        document.querySelector('button[aria-label*="ส่ง"]:not([disabled])')
      );
    }
    return (
      document.querySelector('button#composer-submit-button:not([disabled])') ||
      document.querySelector('button[data-testid="send-button"]:not([disabled])') ||
      document.querySelector('button[aria-label*="Send"]:not([disabled])') ||
      document.querySelector('button[aria-label*="ส่ง"]:not([disabled])') ||
      document.querySelector('form button[type="submit"]:not([disabled])')
    );
  }

  function isGenerating(provider) {
    if (provider === 'gemini') {
      return Boolean(
        document.querySelector('button[aria-label*="Stop"]') ||
          document.querySelector('button[aria-label*="หยุด"]') ||
          document.querySelector('.stop-icon')
      );
    }
    return Boolean(
      document.querySelector('button[data-testid="stop-button"]') ||
        document.querySelector('button#composer-submit-button[aria-label*="Stop"]') ||
        document.querySelector('button[aria-label*="Stop"]') ||
        document.querySelector('button[aria-label*="หยุด"]')
    );
  }

  function getAllResponses(provider) {
    if (provider === 'gemini') {
      const nodes = Array.from(
        document.querySelectorAll(
          'model-response message-content .markdown, model-response .model-response-text, model-response message-content'
        )
      );
      const seen = new Set();
      const out = [];
      for (const n of nodes) {
        const t = (n.innerText || n.textContent || '').trim();
        if (t && !seen.has(t)) { seen.add(t); out.push(t); }
      }
      return out;
    }
    const nodes = Array.from(
      document.querySelectorAll(
        '[data-message-author-role="assistant"] .markdown, [data-message-author-role="assistant"] .prose, [data-message-author-role="assistant"]'
      )
    );
    const seen = new Set();
    const out = [];
    for (const n of nodes) {
      const t = (n.innerText || n.textContent || '').trim();
      if (t && !seen.has(t)) { seen.add(t); out.push(t); }
    }
    return out;
  }

  function setInputText(el, text) {
    el.focus();
    el.click();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
      if (setter) setter.call(el, text);
      else el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }

    // ProseMirror (ChatGPT) & Quill (Gemini): prefer execCommand('insertText')
    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand('delete', false, null);
      const ok = document.execCommand('insertText', false, text);
      if (ok && (el.innerText || el.textContent || '').includes(text.slice(0, 12))) {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
    } catch {}

    // Fallback
    el.innerHTML = '';
    const p = document.createElement('p');
    p.textContent = text;
    el.appendChild(p);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
  }

  function showHelperBar(statusText, promptText) {
    let bar = document.getElementById('gform-ai-helper-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'gform-ai-helper-bar';
      Object.assign(bar.style, {
        position: 'fixed',
        bottom: '16px',
        right: '16px',
        zIndex: '999999',
        background: '#ffffff',
        color: '#0f172a',
        padding: '14px 16px',
        borderRadius: '12px',
        boxShadow: '0 10px 28px rgba(15, 23, 42, 0.14)',
        fontFamily: "'Segoe UI', 'Noto Sans Thai', system-ui, -apple-system, sans-serif",
        fontSize: '13px',
        maxWidth: '340px',
        border: '1px solid #e2e8f0'
      });
      document.body.appendChild(bar);
    }

    bar.innerHTML = `
      <div style="font-weight:700;margin-bottom:6px;display:flex;align-items:center;justify-content:space-between;gap:8px;color:#0f172a;">
        <span style="display:inline-flex;align-items:center;gap:6px;">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#4f46e5" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></svg>
          Form AI Bridge
        </span>
        <button id="gform-ai-close" style="background:none;border:none;color:#64748b;cursor:pointer;padding:2px;display:inline-flex;align-items:center;" aria-label="ปิด">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
        </button>
      </div>
      <div id="gform-ai-status" style="color:#475569;margin-bottom:10px;line-height:1.45;font-size:12.5px;">${statusText}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button id="gform-ai-send-back" style="flex:1;background:#059669;color:#ffffff;border:none;padding:8px 10px;border-radius:8px;cursor:pointer;font-weight:600;font-size:12px;">ส่งคำตอบล่าสุดกลับไปฟอร์ม</button>
        <button id="gform-ai-paste" style="background:#f8fafc;color:#334155;border:1px solid #cbd5e1;padding:8px 10px;border-radius:8px;cursor:pointer;font-weight:600;font-size:12px;">วาง Prompt</button>
      </div>
    `;

    bar.querySelector('#gform-ai-close').onclick = () => bar.remove();
    bar.querySelector('#gform-ai-paste').onclick = () => {
      const provider = detectProvider();
      const input = getInputEl(provider);
      if (input && promptText) {
        setInputText(input, promptText);
      } else if (promptText) {
        navigator.clipboard?.writeText(promptText).catch(() => {});
      }
    };
    bar.querySelector('#gform-ai-send-back').onclick = () => {
      const provider = detectProvider();
      const responses = getAllResponses(provider);
      const latest = responses[responses.length - 1] || '';
      if (!latest) {
        updateHelperStatus('ยังไม่พบคำตอบจาก AI กรุณารอสักครู่แล้วกดอีกครั้ง');
        return;
      }
      if (activeRequest) {
        chrome.runtime.sendMessage({
          type: 'AI_ANSWER_READY',
          requestId: activeRequest.requestId,
          fieldIndex: activeRequest.fieldIndex,
          answer: latest,
          autoClose: false
        });
        updateHelperStatus('ส่งคำตอบกลับไปที่ฟอร์มเรียบร้อยแล้ว');
      }
    };
  }

  function updateHelperStatus(text) {
    const el = document.getElementById('gform-ai-status');
    if (el) el.textContent = text;
  }

  async function waitForInput(provider, timeoutMs = 40000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const el = getInputEl(provider);
      if (el) return el;
      await new Promise((r) => setTimeout(r, 200));
    }
    return null;
  }

  async function runPromptFlow(req) {
    activeRequest = req;
    const provider = detectProvider();
    showHelperBar('กำลังเชื่อมต่อช่องแชท ' + (provider === 'gemini' ? 'Gemini' : 'ChatGPT') + '...', req.prompt);

    const inputEl = await waitForInput(provider, 40000);
    if (!inputEl) {
      updateHelperStatus('ไม่พบช่องพิมพ์ (อาจต้องล็อกอินก่อน) — ล็อกอินแล้วกด "วาง Prompt" ได้เลย');
      chrome.runtime.sendMessage({
        type: 'AI_STATUS_UPDATE',
        fieldIndex: req.fieldIndex,
        status: 'รอการล็อกอินในหน้าต่าง AI...'
      });
      return;
    }

    const beforeCount = getAllResponses(provider).length;

    setInputText(inputEl, req.prompt);
    updateHelperStatus('วาง Prompt แล้ว กำลังกดส่ง...');

    // Wait up to 2.5s for send button to become enabled (ChatGPT ProseMirror takes a moment)
    let sendBtn = null;
    const sendWaitStart = Date.now();
    while (Date.now() - sendWaitStart < 2500) {
      sendBtn = getSendButton(provider);
      if (sendBtn) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    if (sendBtn) {
      sendBtn.click();
    } else {
      // Fallback: press Enter
      inputEl.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })
      );
    }

    updateHelperStatus('กำลังรอ AI สร้างคำตอบ...');
    chrome.runtime.sendMessage({
      type: 'AI_STATUS_UPDATE',
      fieldIndex: req.fieldIndex,
      status: 'AI กำลังพิมพ์คำตอบ...'
    });

    // Wait for response to appear and stabilize
    const maxWaitMs = 90000;
    const startTime = Date.now();
    let lastText = '';
    let stableTicks = 0;

    while (Date.now() - startTime < maxWaitMs) {
      await new Promise((r) => setTimeout(r, 450));
      const responses = getAllResponses(provider);
      const hasNew = responses.length > beforeCount;
      const latest = hasNew ? responses[responses.length - 1] : '';
      const generating = isGenerating(provider);

      if (latest && latest.length > 10) {
        if (latest === lastText && !generating) {
          stableTicks++;
          if (stableTicks >= 2) {
            updateHelperStatus('ได้คำตอบแล้ว ส่งกลับไปที่ฟอร์มเรียบร้อย');
            chrome.runtime.sendMessage({
              type: 'AI_ANSWER_READY',
              requestId: req.requestId,
              fieldIndex: req.fieldIndex,
              answer: latest,
              autoClose: req.autoClose
            });
            return;
          }
        } else {
          lastText = latest;
          stableTicks = 0;
        }
      }
    }

    updateHelperStatus('หมดเวลารออัตโนมัติ — สามารถกดปุ่ม "ส่งคำตอบล่าสุดกลับไปฟอร์ม" ด้านล่างได้เลย');
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type === 'PING') {
      sendResponse({ ok: true });
      return;
    }
    if (message.type === 'RUN_AI_PROMPT') {
      runPromptFlow(message);
      sendResponse({ ok: true });
      return;
    }
  });
})();
