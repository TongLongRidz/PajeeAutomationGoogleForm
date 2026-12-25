# Google Form Auto-Fill (Rust Desktop App)

โปรแกรมเดสก์ท็อป **Rust (Tauri v2)** สำหรับสำรวจและกรอก Google Form (รองรับฟอร์มที่เข้าได้เฉพาะอีเมลองค์กร) พร้อมระบบ **Fast-Fill ข้อมูลส่วนตัว** และ **ถาม Gemini / ChatGPT ฟรี** โดยกรอกลงแท็บ Brave/Chrome ที่คุณเปิดอยู่แล้วโดยตรงและหยุดรอให้ตรวจสอบก่อนกดส่งเอง

---

## โครงสร้างโปรเจกต์
```
PajeeWork/
├── src/                     # หน้า UI (React + Vite + lucide-react + IBM Plex Sans Thai)
│   ├── App.jsx
│   ├── core.js              # Fast-Fill matcher + Prompt builder
│   ├── main.jsx
│   └── styles.css
├── src-tauri/               # Rust Backend (Tauri v2 + WebSocket Bridge + CDP)
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   └── src/
│       ├── main.rs          # Tauri commands + settings.json persistence
│       ├── bridge.rs        # WebSocket bridge เชื่อมกับ Brave/Chrome ที่เปิดอยู่
│       └── cdp.rs           # Default browser CDP fallback
├── chrome-extension/        # Bridge ส่วนขยาย 4 ไฟล์ สำหรับเชื่อม Brave/Chrome
│   ├── manifest.json
│   ├── background.js
│   ├── content-form.js
│   └── content-ai.js
├── settings.json            # เก็บข้อมูล Fast-Fill และ Prompt (ไฟล์เดียว)
├── package.json
├── vite.config.js
└── index.html
```

---

## วิธีใช้งาน
ไฟล์โปรแกรม (`.exe`):
```
src-tauri\target\release\gform-autofill-desktop.exe
```

### ตั้งค่าครั้งแรก (ทำครั้งเดียว)
1. เปิด `brave://extensions` (หรือ `chrome://extensions` / `edge://extensions`)
2. เปิด **Developer mode** → กด **Load unpacked** → เลือกโฟลเดอร์ `chrome-extension`
3. เปิด `gform-autofill-desktop.exe` แล้วกด **ตั้งค่า** มุมขวาบนเพื่อกรอกข้อมูลส่วนตัว (บันทึกไว้ใน `settings.json`)

### การใช้งานประจำวัน
1. เปิด Google Form ในหน้าต่าง Brave/Chrome เดิมของคุณ (หรือวางลิงก์ในช่องก็ได้)
2. กด **สำรวจฟอร์ม** — ระบบจะสำรวจและแสดงสถานะทุกช่องว่า **กรอกลงฟอร์มแล้ว** หรือ **ยังไม่ได้กรอก**
3. กด **ถาม Gemini** / **ถาม ChatGPT** หรือ **ตอบข้อที่ว่างทั้งหมด**
4. กด **กรอกลงฟอร์ม** — ระบบจะกรอกลงแท็บเดิมที่เปิดอยู่ทันที แล้วหยุดรอให้คุณตรวจสอบและกดส่งเอง

---

## คำสั่งพัฒนา / Build ใหม่
```powershell
npm install
npx tauri dev     # โหมดพัฒนา
npx tauri build   # Build ไฟล์ .exe ไปที่ src-tauri\target\release\gform-autofill-desktop.exe
```
