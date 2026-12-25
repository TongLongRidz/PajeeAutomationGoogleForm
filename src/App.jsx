import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Loader2,
  Plus,
  Settings,
  Trash2,
  X
} from 'lucide-react';
import Core from './core.js';

const AI_LABEL = { gemini: 'Gemini', chatgpt: 'ChatGPT' };
const EXAMPLE_QUESTION = 'นิสิตอธิบายเรื่องลักษณะของดนตรีภาคอีสาน';

function promptFor(field, settings) {
  if (field.promptOverride != null) return field.promptOverride;
  return Core.buildPrompt(field.title, {
    ...settings,
    promptMode: field.promptMode || settings.promptMode
  });
}

function StatusLine({ status }) {
  if (!status) return null;
  const Icon =
    status.type === 'loading' ? Loader2 : status.type === 'success' ? CheckCircle2 : AlertCircle;
  return (
    <div className={`status status-${status.type}`}>
      <Icon size={15} className={status.type === 'loading' ? 'spin' : ''} />
      <span>{status.text}</span>
    </div>
  );
}

export default function App() {
  const [settings, setSettings] = useState(() => JSON.parse(JSON.stringify(Core.DEFAULT_SETTINGS)));
  const [saveState, setSaveState] = useState('saved');
  const [formUrl, setFormUrl] = useState('');
  const [browserConnected, setBrowserConnected] = useState(false);
  const [form, setForm] = useState(null); // { title, url, targetId }
  const [fields, setFields] = useState([]);
  const [status, setStatus] = useState(null);
  const [scanning, setScanning] = useState(false);
  const [askingAll, setAskingAll] = useState(false);
  const [filling, setFilling] = useState(false);
  const [openPrompts, setOpenPrompts] = useState({});
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState('profile');

  const fieldsRef = useRef(fields);
  const settingsRef = useRef(settings);
  const dirtyRef = useRef(false);
  const saveTimerRef = useRef(null);
  fieldsRef.current = fields;
  settingsRef.current = settings;

  async function checkConnection() {
    try {
      const res = await invoke('get_open_forms');
      setBrowserConnected(Boolean(res?.connected));
    } catch {
      setBrowserConnected(false);
    }
  }

  useEffect(() => {
    try {
      localStorage.clear();
      sessionStorage.clear();
    } catch {}
    invoke('load_settings').then((res) => {
      if (res?.ok && res.settings) {
        setSettings({
          ...Core.DEFAULT_SETTINGS,
          ...res.settings,
          fastFill:
            Array.isArray(res.settings.fastFill) && res.settings.fastFill.length
              ? res.settings.fastFill
              : JSON.parse(JSON.stringify(Core.DEFAULT_FAST_FILL_FIELDS))
        });
      }
    });
    checkConnection();
    const timer = setInterval(checkConnection, 3000);
    return () => clearInterval(timer);
  }, []);

  async function saveNow(nextSettings) {
    clearTimeout(saveTimerRef.current);
    const payload = nextSettings || settingsRef.current;
    setSaveState('saving');
    try {
      const res = await invoke('save_settings', { settings: payload });
      if (res?.ok) {
        dirtyRef.current = false;
        setSaveState('saved');
      } else {
        setSaveState('error');
      }
    } catch {
      setSaveState('error');
    }
  }

  function updateSettings(updater) {
    dirtyRef.current = true;
    setSaveState('saving');
    setSettings((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      settingsRef.current = next;
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => saveNow(next), 300);
      return next;
    });
  }

  async function closeSettings() {
    if (dirtyRef.current) await saveNow();
    setSettingsOpen(false);
  }

  useEffect(() => {
    if (!settingsOpen) return;
    const onKey = (e) => e.key === 'Escape' && closeSettings();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [settingsOpen]);

  function openSettings(tab = 'profile') {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }

  function updateField(idx, patch) {
    setFields((prev) =>
      prev.map((f, i) => {
        if (i !== idx) return f;
        const next = { ...f, ...patch };
        if ('value' in patch && patch.value !== f.value) {
          next.filledInForm = false;
        }
        return next;
      })
    );
  }

  async function handleLaunchBrowser(url) {
    const res = await invoke('launch_browser', { url: url || null });
    if (!res?.ok) {
      setStatus({ type: 'error', text: res?.error || 'เปิดหน้าต่างไม่สำเร็จ' });
    }
  }

  function applyScan(res) {
    if (!res?.ok) {
      setStatus({ type: 'error', text: res?.error || 'สำรวจฟอร์มไม่สำเร็จ' });
      return;
    }
    const classified = Core.classifyFields(res.fields || [], settingsRef.current).map((f) => {
      const alreadyFilled = Boolean((f.currentValue || '').trim());
      return {
        ...f,
        value: alreadyFilled ? f.currentValue : f.value,
        promptMode: null,
        promptOverride: null,
        filledInForm: alreadyFilled
      };
    });
    setForm({ title: res.formTitle, url: res.url, targetId: res.targetId });
    setFields(classified);
    setOpenPrompts({});
    const alreadyCount = classified.filter((f) => f.filledInForm).length;
    setStatus({
      type: 'success',
      text: alreadyCount > 0
        ? `สำรวจเสร็จ พบ ${classified.length} ช่อง (กรอกแล้ว ${alreadyCount} ช่อง)`
        : `สำรวจเสร็จ พบ ${classified.length} ช่อง`
    });
  }

  async function scan() {
    setScanning(true);
    setStatus({ type: 'loading', text: 'กำลังสำรวจฟอร์ม...' });
    try {
      const res = await invoke('smart_scan', { url: formUrl.trim() || null });
      applyScan(res);
    } catch (err) {
      setStatus({ type: 'error', text: String(err) });
    } finally {
      setScanning(false);
    }
  }

  async function askAi(idx, provider) {
    const field = fieldsRef.current[idx];
    if (!field) return;
    const prompt = promptFor(field, settingsRef.current);
    updateField(idx, { aiState: 'loading', aiNote: `กำลังถาม ${AI_LABEL[provider]}...` });
    try {
      const res = await invoke('ask_ai', { provider, prompt });
      if (res?.ok) {
        updateField(idx, { value: res.answer, aiState: 'done', aiNote: `ตอบโดย ${AI_LABEL[provider]}` });
      } else {
        updateField(idx, { aiState: 'error', aiNote: res?.error || 'ถาม AI ไม่สำเร็จ' });
      }
    } catch (err) {
      updateField(idx, { aiState: 'error', aiNote: String(err) });
    }
  }

  async function askAll() {
    const targets = fieldsRef.current
      .map((f, i) => ({ f, i }))
      .filter(({ f }) => f.category === 'ai_question' && !(f.value || '').trim())
      .map(({ i }) => i);
    if (!targets.length) return;
    setAskingAll(true);
    for (const i of targets) {
      await askAi(i, settingsRef.current.defaultAI || 'gemini');
    }
    setAskingAll(false);
  }

  async function fill() {
    if (!form?.targetId) {
      setStatus({ type: 'error', text: 'ยังไม่มีแท็บฟอร์มที่เชื่อมอยู่ กรุณากด "สำรวจฟอร์ม" ก่อน' });
      return;
    }
    const nonEmpty = fields.filter((f) => String(f.value ?? '').trim().length > 0);
    if (nonEmpty.length === 0) {
      setStatus({ type: 'error', text: 'ยังไม่มีข้อมูลที่จะกรอก กรุณากรอกข้อมูลหรือกดถาม AI ก่อน' });
      return;
    }
    setFilling(true);
    setStatus({ type: 'loading', text: 'กำลังกรอกลงแท็บฟอร์มที่เปิดอยู่...' });
    try {
      const res = await invoke('fill_tab', {
        targetId: String(form.targetId),
        fields: fields.map((f) => ({
          domIndex: f.domIndex,
          type: f.type,
          value: String(f.value ?? '')
        }))
      });
      if (res?.ok) {
        const filledSet = new Set(res.filledIndices || []);
        setFields((prev) => prev.map((f) => ({ ...f, filledInForm: filledSet.has(f.domIndex) })));
        setStatus({
          type: res.filledCount > 0 ? 'success' : 'error',
          text:
            res.filledCount > 0
              ? `กรอกลงฟอร์มแล้ว ${res.filledCount}/${fields.length} ช่อง ตรวจในแท็บเบราว์เซอร์แล้วกดส่งเองได้เลย`
              : 'กรอกลงฟอร์มไม่ติด (0 ช่อง) กรุณารีเฟรชหน้า Google Form แล้วลองสำรวจใหม่อีกครั้ง'
        });
      } else {
        setStatus({ type: 'error', text: res?.error || 'กรอกข้อมูลไม่สำเร็จ' });
      }
    } catch (err) {
      setStatus({ type: 'error', text: `เกิดข้อผิดพลาด: ${String(err)}` });
    } finally {
      setFilling(false);
    }
  }

  function setProfileValue(i, value) {
    const ruleId = settings.fastFill[i].id;
    updateSettings((s) => ({
      ...s,
      fastFill: s.fastFill.map((r, j) => (j === i ? { ...r, value } : r))
    }));
    setFields((prev) =>
      prev.map((f) => (f.matchedRuleId === ruleId ? { ...f, value, filledInForm: false } : f))
    );
  }

  function setProfileLabel(i, label) {
    updateSettings((s) => ({
      ...s,
      fastFill: s.fastFill.map((r, j) =>
        j === i ? { ...r, label, keywords: label.trim() ? [label.trim()] : [] } : r
      )
    }));
  }

  function addProfileRow() {
    updateSettings((s) => ({
      ...s,
      fastFill: [...s.fastFill, { id: 'custom_' + Date.now(), label: '', value: '', placeholder: '', keywords: [] }]
    }));
  }

  function removeProfileRow(i) {
    updateSettings((s) => ({ ...s, fastFill: s.fastFill.filter((_, j) => j !== i) }));
  }

  const filledCount = fields.filter((f) => f.filledInForm).length;
  const readyCount = fields.filter((f) => (f.value || '').trim()).length;
  const hasEmptyAi = fields.some((f) => f.category === 'ai_question' && !(f.value || '').trim());
  const anyAsking = askingAll || fields.some((f) => f.aiState === 'loading');

  return (
    <>
      <div className="page">
        <header className="topbar">
          <h1>กรอก Google Form อัตโนมัติ</h1>
          <div className="topbar-actions">
            {browserConnected && (
              <span className="fill-status done" style={{ marginRight: 6 }}>
                <CheckCircle2 size={14} />
                เชื่อมต่อเบราว์เซอร์แล้ว
              </span>
            )}
            <button className="btn btn-ghost" onClick={() => openSettings('profile')}>
              <Settings size={16} />
              ตั้งค่า
            </button>
          </div>
        </header>

        <div className="url-row">
          <input
            className="input"
            type="url"
            value={formUrl}
            onChange={(e) => setFormUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !scanning && scan()}
            placeholder="วางลิงก์ Google Form หรือเว้นว่างเพื่อสำรวจฟอร์มที่เปิดอยู่"
          />
          <button className="btn btn-primary" disabled={scanning} onClick={scan}>
            {scanning && <Loader2 size={15} className="spin" />}
            สำรวจฟอร์ม
          </button>
        </div>

        <StatusLine status={status} />

        {!form && (
          <ol className="steps">
            <li>
              ใส่ข้อมูลส่วนตัวใน{' '}
              <button className="link" onClick={() => openSettings('profile')}>
                ตั้งค่า
              </button>{' '}
              (ทำครั้งเดียว)
            </li>
            <li>เปิด Google Form ใน Brave หรือวางลิงก์ด้านบน แล้วกด “สำรวจฟอร์ม”</li>
            <li>ให้ AI ช่วยตอบ ตรวจคำตอบ แล้วกด “กรอกลงฟอร์ม” เพื่อกรอกลงแท็บเดิมทันที</li>
          </ol>
        )}

        {form && (
          <>
            <h2 className="form-title">{form.title}</h2>

            <section className="section">
              <div className="q-list">
                {fields.map((f, i) => {
                  const isOpen = Boolean(openPrompts[i]);
                  const loading = f.aiState === 'loading';
                  return (
                    <div className="card q-card" key={i}>
                      <div className="q-head">
                        <p className="q-title">
                          <span className="q-num">{i + 1}.</span>
                          {f.title}
                          {f.required && <span className="req">*</span>}
                        </p>
                        <span className={`fill-status ${f.filledInForm ? 'done' : 'pending'}`}>
                          {f.filledInForm ? (
                            <>
                              <CheckCircle2 size={13} />
                              กรอกลงฟอร์มแล้ว
                            </>
                          ) : (
                            <>
                              <Circle size={12} />
                              ยังไม่ได้กรอก
                            </>
                          )}
                        </span>
                      </div>

                      {f.category === 'fast_fill' ? (
                        <input
                          className="input"
                          value={f.value || ''}
                          placeholder="ยังไม่ได้ตั้งค่า"
                          onChange={(e) => updateField(i, { value: e.target.value })}
                        />
                      ) : f.category === 'ai_question' ? (
                        <>
                          <textarea
                            className="input"
                            rows={4}
                            value={f.value || ''}
                            placeholder="พิมพ์คำตอบ หรือให้ AI ช่วยตอบ"
                            onChange={(e) => updateField(i, { value: e.target.value })}
                          />
                          <div className="q-actions">
                            <button
                              className="btn btn-secondary btn-sm"
                              disabled={loading}
                              onClick={() => askAi(i, 'gemini')}
                            >
                              ถาม Gemini
                            </button>
                            <button
                              className="btn btn-secondary btn-sm"
                              disabled={loading}
                              onClick={() => askAi(i, 'chatgpt')}
                            >
                              ถาม ChatGPT
                            </button>
                            <button
                              className="btn btn-ghost btn-sm"
                              onClick={() => setOpenPrompts((p) => ({ ...p, [i]: !p[i] }))}
                            >
                              Prompt
                              {isOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                            </button>
                            {f.aiNote && (
                              <span className={`q-note ${f.aiState || ''}`}>
                                {loading && <Loader2 size={13} className="spin" />}
                                {f.aiNote}
                              </span>
                            )}
                          </div>

                          {isOpen && (
                            <div className="prompt-box">
                              <div className="prompt-box-head">
                                <span>ข้อความที่จะส่งให้ AI</span>
                                <span className="links">
                                  <button
                                    className="link"
                                    onClick={() => updateField(i, { promptMode: 'fast', promptOverride: null })}
                                  >
                                    ใช้แบบปกติ
                                  </button>
                                  <button
                                    className="link"
                                    onClick={() => updateField(i, { promptMode: 'custom', promptOverride: null })}
                                  >
                                    ใช้แบบกำหนดเอง
                                  </button>
                                </span>
                              </div>
                              <textarea
                                className="input"
                                rows={3}
                                value={promptFor(f, settings)}
                                onChange={(e) => updateField(i, { promptOverride: e.target.value })}
                              />
                            </div>
                          )}
                        </>
                      ) : f.options?.length ? (
                        <select
                          className="input"
                          value={f.value || ''}
                          onChange={(e) => updateField(i, { value: e.target.value })}
                        >
                          <option value="">เลือกคำตอบ</option>
                          {f.options.map((o) => (
                            <option key={o} value={o}>
                              {o}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          className="input"
                          value={f.value || ''}
                          onChange={(e) => updateField(i, { value: e.target.value })}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          </>
        )}
      </div>

      {form && (
        <div className="bottombar">
          <div className="bottombar-inner">
            <span className="progress">
              {filledCount > 0
                ? `กรอกลงฟอร์มแล้ว ${filledCount}/${fields.length} ช่อง`
                : `มีข้อมูลแล้ว ${readyCount}/${fields.length} ช่อง`}
            </span>
            <button className="btn btn-secondary" disabled={anyAsking || !hasEmptyAi} onClick={askAll}>
              {askingAll && <Loader2 size={15} className="spin" />}
              ตอบข้อที่ว่างทั้งหมด
            </button>
            <button className="btn btn-primary" disabled={filling || anyAsking} onClick={fill}>
              {filling && <Loader2 size={15} className="spin" />}
              กรอกลงฟอร์ม
            </button>
          </div>
        </div>
      )}

      {settingsOpen && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => e.target === e.currentTarget && closeSettings()}
        >
          <div className="modal" role="dialog" aria-modal="true" aria-label="ตั้งค่า">
            <div className="modal-head">
              <h2>ตั้งค่า</h2>
              <button className="icon-btn" onClick={closeSettings} aria-label="ปิด">
                <X size={18} />
              </button>
            </div>

            <div className="tabs">
              {[
                ['profile', 'ข้อมูลส่วนตัว'],
                ['prompt', 'Prompt'],
                ['account', 'บัญชี']
              ].map(([key, label]) => (
                <button
                  key={key}
                  className={`tab ${settingsTab === key ? 'active' : ''}`}
                  onClick={() => setSettingsTab(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="modal-body">
              {settingsTab === 'profile' && (
                <>
                  <p className="help">ระบบจะจับคู่กับชื่อช่องในฟอร์มแล้วกรอกให้อัตโนมัติ</p>
                  {settings.fastFill.map((r, i) => {
                    const custom = String(r.id).startsWith('custom_');
                    return (
                      <div className="profile-row" key={r.id}>
                        {custom ? (
                          <input
                            className="input"
                            value={r.label}
                            placeholder="ชื่อช่อง เช่น คณะ"
                            onChange={(e) => setProfileLabel(i, e.target.value)}
                          />
                        ) : (
                          <span className="row-label">{r.label}</span>
                        )}
                        <input
                          className="input"
                          value={r.value || ''}
                          placeholder={r.placeholder || ''}
                          onChange={(e) => setProfileValue(i, e.target.value)}
                        />
                        {custom ? (
                          <button className="icon-btn" onClick={() => removeProfileRow(i)} aria-label="ลบ">
                            <Trash2 size={15} />
                          </button>
                        ) : (
                          <span />
                        )}
                      </div>
                    );
                  })}
                  <div>
                    <button className="btn btn-ghost btn-sm" onClick={addProfileRow}>
                      <Plus size={14} />
                      เพิ่มช่อง
                    </button>
                  </div>
                </>
              )}

              {settingsTab === 'prompt' && (
                <>
                  <div className="radio-group">
                    <label className="radio">
                      <input
                        type="radio"
                        checked={settings.promptMode !== 'custom'}
                        onChange={() => updateSettings((s) => ({ ...s, promptMode: 'fast' }))}
                      />
                      <span>แบบปกติ — เอาคำถามขึ้นก่อน แล้วต่อท้ายด้วยข้อความด้านล่าง</span>
                    </label>
                    <label className="radio">
                      <input
                        type="radio"
                        checked={settings.promptMode === 'custom'}
                        onChange={() => updateSettings((s) => ({ ...s, promptMode: 'custom' }))}
                      />
                      <span>แบบกำหนดเอง — ข้อความของคุณขึ้นก่อน แล้วต่อด้วยคำถาม</span>
                    </label>
                  </div>

                  {settings.promptMode !== 'custom' ? (
                    <div>
                      <label className="field-label">ข้อความต่อท้ายคำถาม</label>
                      <textarea
                        className="input"
                        rows={3}
                        value={settings.fastPromptSuffix || ''}
                        onChange={(e) => updateSettings((s) => ({ ...s, fastPromptSuffix: e.target.value }))}
                      />
                    </div>
                  ) : (
                    <div>
                      <label className="field-label">ข้อความนำหน้าคำถาม</label>
                      <textarea
                        className="input"
                        rows={3}
                        value={settings.customPromptTemplate || ''}
                        placeholder="เช่น ตอบแบบนักศึกษาปี 1 สั้นๆ เข้าใจง่าย:"
                        onChange={(e) => updateSettings((s) => ({ ...s, customPromptTemplate: e.target.value }))}
                      />
                      <p className="help" style={{ marginTop: 6 }}>
                        ใส่ {'{question}'} ถ้าต้องการวางคำถามไว้ตรงกลางข้อความ
                      </p>
                    </div>
                  )}

                  <label className="check">
                    <input
                      type="checkbox"
                      checked={settings.stripStudentPrefix !== false}
                      onChange={(e) => updateSettings((s) => ({ ...s, stripStudentPrefix: e.target.checked }))}
                    />
                    ตัดคำว่า “นิสิต” หน้าคำถามออก
                  </label>

                  <div>
                    <label className="field-label">ตัวอย่าง</label>
                    <div className="preview">{Core.buildPrompt(EXAMPLE_QUESTION, settings)}</div>
                  </div>
                </>
              )}

              {settingsTab === 'account' && (
                <>
                  <p className="help">ล็อกอินครั้งเดียวในหน้าต่างที่เปิดขึ้น ระบบจะจำ Session ไว้ให้</p>
                  <div>
                    {[
                      ['https://accounts.google.com/', 'Google', 'อีเมลองค์กรสำหรับเข้าฟอร์ม'],
                      ['https://gemini.google.com/app', 'Gemini', 'สำหรับให้ AI ช่วยตอบ (ฟรี)'],
                      ['https://chatgpt.com/', 'ChatGPT', 'สำหรับให้ AI ช่วยตอบ (ฟรี)']
                    ].map(([url, name, desc]) => (
                      <div className="account-row" key={name}>
                        <div>
                          <div className="name">{name}</div>
                          <div className="desc">{desc}</div>
                        </div>
                        <button
                          className="btn btn-secondary btn-sm"
                          onClick={() => handleLaunchBrowser(url)}
                        >
                          เปิดหน้าล็อกอิน
                        </button>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            <div className="modal-foot">
              <span>
                {saveState === 'saving'
                  ? 'กำลังบันทึก...'
                  : saveState === 'error'
                  ? 'บันทึกไม่สำเร็จ'
                  : 'บันทึกแล้ว'}
              </span>
              <button className="btn btn-primary btn-sm" onClick={closeSettings}>
                บันทึกและปิด
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
