/**
 * Content Script for Google Forms (docs.google.com/forms/*)
 * Scans form questions & fills values without submitting
 */

(function () {
  if (window.__GFORM_AUTO_HELPER_LOADED__) return;
  window.__GFORM_AUTO_HELPER_LOADED__ = true;

  function getFormTitle() {
    const h1 =
      document.querySelector('[role="heading"][aria-level="1"]') ||
      document.querySelector('.F9yp7e') ||
      document.querySelector('h1');
    return h1 ? h1.textContent.trim() : document.title;
  }

  function extractQuestionTitle(item) {
    const heading = item.querySelector('[role="heading"]');
    if (!heading) return '';
    // Clone to remove aria-hidden required asterisk spans if needed, then clean
    const raw = heading.innerText || heading.textContent || '';
    return raw.replace(/\s*\*\s*$/, '').replace(/\s+/g, ' ').trim();
  }

  function isRequired(item) {
    const heading = item.querySelector('[role="heading"]');
    if (!heading) return false;
    if (heading.querySelector('[aria-label*="Required"], [aria-label*="จำเป็น"]')) return true;
    return /\*\s*$/.test((heading.textContent || '').trim());
  }

  function scanFormFields() {
    const items = Array.from(document.querySelectorAll('[role="listitem"]'));
    const fields = [];

    items.forEach((item, domIndex) => {
      const title = extractQuestionTitle(item);
      if (!title) return;

      const textInput = item.querySelector(
        'input[type="text"], input[type="email"], input[type="tel"], input[type="number"], input[type="url"]'
      );
      const textarea = item.querySelector('textarea');
      const radios = Array.from(item.querySelectorAll('[role="radio"]'));
      const checkboxes = Array.from(item.querySelectorAll('[role="checkbox"]'));
      const listbox = item.querySelector('[role="listbox"]');

      let type = null;
      let options = [];
      let currentValue = '';

      if (textarea) {
        type = 'textarea';
        currentValue = textarea.value || '';
      } else if (textInput) {
        type = 'text';
        currentValue = textInput.value || '';
      } else if (radios.length > 0) {
        type = 'radio';
        options = radios
          .map((r) => (r.getAttribute('data-value') || r.getAttribute('aria-label') || r.textContent || '').trim())
          .filter(Boolean);
        const checked = radios.find((r) => r.getAttribute('aria-checked') === 'true');
        if (checked) {
          currentValue = (checked.getAttribute('data-value') || checked.getAttribute('aria-label') || '').trim();
        }
      } else if (checkboxes.length > 0) {
        type = 'checkbox';
        options = checkboxes
          .map((c) => (c.getAttribute('data-answer-value') || c.getAttribute('aria-label') || c.textContent || '').trim())
          .filter(Boolean);
        currentValue = checkboxes
          .filter((c) => c.getAttribute('aria-checked') === 'true')
          .map((c) => (c.getAttribute('data-answer-value') || c.getAttribute('aria-label') || '').trim())
          .join(', ');
      } else if (listbox) {
        type = 'dropdown';
        const optEls = Array.from(listbox.querySelectorAll('[role="option"]'));
        options = optEls
          .map((o) => (o.getAttribute('data-value') || o.textContent || '').trim())
          .filter((v) => v && v !== 'เลือก' && v !== 'Choose');
      }

      if (!type) return;

      // Tag DOM element so we can reliably find it again during fill
      item.dataset.gformHelperId = String(fields.length);

      fields.push({
        fieldId: fields.length,
        domIndex,
        title,
        required: isRequired(item),
        type,
        options,
        currentValue
      });
    });

    return {
      ok: true,
      formTitle: getFormTitle(),
      url: location.href,
      fields
    };
  }

  function setNativeValue(el, value) {
    el.focus();
    el.click();
    try {
      el.select();
    } catch {}
    let inserted = false;
    try {
      inserted = document.execCommand('insertText', false, value);
    } catch {}
    if (!inserted || el.value !== value) {
      const proto =
        el.tagName === 'TEXTAREA'
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) {
        setter.call(el, value);
      } else {
        el.value = value;
      }
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.blur();
  }

  function highlightItem(item) {
    item.style.transition = 'box-shadow 0.3s ease';
    item.style.boxShadow = '0 0 0 2px #10b981';
    setTimeout(() => {
      item.style.boxShadow = '';
    }, 3000);
  }

  async function fillFormFields(fieldsToFill) {
    let filledCount = 0;
    const filledIndices = [];
    const items = Array.from(document.querySelectorAll('[role="listitem"]'));

    for (const f of fieldsToFill) {
      const val = (f.value ?? '').toString().trim();
      if (!val) continue;

      let item =
        f.fieldId !== undefined && f.fieldId !== null
          ? document.querySelector(`[role="listitem"][data-gform-helper-id="${f.fieldId}"]`)
          : null;
      if (!item && typeof f.domIndex === 'number') {
        item = items[f.domIndex];
      }
      if (!item) continue;

      let didFill = false;
      if (f.type === 'textarea') {
        const el = item.querySelector('textarea');
        if (el) {
          setNativeValue(el, val);
          highlightItem(item);
          didFill = true;
        }
      } else if (f.type === 'text') {
        const el = item.querySelector(
          'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"]):not([type="file"])'
        );
        if (el) {
          setNativeValue(el, val);
          highlightItem(item);
          didFill = true;
        }
      } else if (f.type === 'radio') {
        const radios = Array.from(item.querySelectorAll('[role="radio"]'));
        const target = radios.find((r) => {
          const label = (r.getAttribute('data-value') || r.getAttribute('aria-label') || r.textContent || '').trim();
          return label.toLowerCase() === val.toLowerCase() || label.toLowerCase().includes(val.toLowerCase());
        });
        if (target) {
          target.click();
          highlightItem(item);
          didFill = true;
        }
      } else if (f.type === 'checkbox') {
        const wanted = val.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
        const checkboxes = Array.from(item.querySelectorAll('[role="checkbox"]'));
        let anyClicked = false;
        for (const cb of checkboxes) {
          const label = (cb.getAttribute('data-answer-value') || cb.getAttribute('aria-label') || cb.textContent || '')
            .trim()
            .toLowerCase();
          const shouldCheck = wanted.some((w) => label === w || label.includes(w));
          const isChecked = cb.getAttribute('aria-checked') === 'true';
          if (shouldCheck && !isChecked) {
            cb.click();
            anyClicked = true;
          }
        }
        if (anyClicked) {
          highlightItem(item);
          didFill = true;
        }
      } else if (f.type === 'dropdown') {
        const listbox = item.querySelector('[role="listbox"]');
        if (listbox) {
          listbox.click();
          await new Promise((r) => setTimeout(r, 250));
          const opts = Array.from(document.querySelectorAll('[role="option"]'));
          const match = opts.find((o) => {
            const label = (o.getAttribute('data-value') || o.textContent || '').trim().toLowerCase();
            return label === val.toLowerCase() || label.includes(val.toLowerCase());
          });
          if (match) {
            match.click();
            highlightItem(item);
            didFill = true;
            await new Promise((r) => setTimeout(r, 200));
          }
        }
      }
      if (didFill) {
        filledCount++;
        if (typeof f.domIndex === 'number') filledIndices.push(f.domIndex);
      }
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
    return { ok: true, filledCount, filledIndices };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type === 'PING') {
      sendResponse({ ok: true });
      return;
    }
    if (message.type === 'SCAN_FORM') {
      sendResponse(scanFormFields());
      return;
    }
    if (message.type === 'FILL_FORM') {
      fillFormFields(message.fields || [])
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }
  });
})();
