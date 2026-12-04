# การทดสอบ Wahoot By พี่ภูมิ Local

โปรเจกต์นี้มีชุดทดสอบ 2 ระดับ

| ระดับ | ไฟล์ | ต้องใช้เบราว์เซอร์ | ใช้ตรวจอะไร |
| --- | --- | --- | --- |
| Unit | `tests/unit/*.test.mjs` | ไม่ต้อง | สูตรคะแนน การเรียงอันดับ ฟังก์ชันเวลา |
| End-to-end | `tests/e2e.mjs` | ต้องใช้ (Playwright) | Host/Player หลายแท็บ, Admin+Host รวมกัน, โลโก้ผู้เล่น, ตอบข้อเดียว, CRUD, รูปภาพ, โหมดอัตโนมัติ |

---

## สิ่งที่ต้องเตรียม

- Node.js 20 ขึ้นไป
- ติดตั้ง dependencies จาก root ของโปรเจกต์

```bash
npm install
```

- สำหรับ E2E ต้องมี Chromium ของ Playwright

```bash
npx playwright install chromium
```

> หากเครื่องมี Chromium อยู่แล้วและไม่ต้องการดาวน์โหลดเพิ่ม
> ให้กำหนดตัวแปร `CHROMIUM_PATH` ชี้ไปที่ไฟล์ executable

---

## รัน Unit Tests

```bash
npm test
```

หรือรันตรง ๆ

```bash
node --test tests/unit/*.test.mjs
```

### ครอบคลุมอะไร

`tests/unit/scoring.test.mjs`
- Standard scoring ให้คะแนนเต็มเมื่อตอบถูก
- Speed scoring เริ่มที่ 100% และลดเหลือ 50% เมื่อหมดเวลา
- ค่าที่อยู่นอกช่วงเวลาถูก clamp
- ตอบผิดได้ 0 คะแนนทุกโหมด
- `isCorrectChoice` รับเฉพาะ integer ที่ตรงกัน
- `normalizeChoiceIndices` / `correctIndicesOf` จัดการคำตอบหลายข้อและข้อมูลเก่า
- `isCorrectSelection` ให้คะแนนเมื่อเลือกข้อที่เป็นคำตอบถูก (ผู้เล่นเลือกได้ข้อเดียว; ข้อถูกเลือกต้องอยู่ในชุดคำตอบถูก)
- ลำดับ leaderboard: คะแนน → จำนวนข้อถูก → เวลาเข้าร่วม
- `averageScore` จัดการห้องว่างและปัดเศษ

`tests/unit/timer.test.mjs`
- `formatClock` แสดงวินาที/นาทีถูกต้อง
- `formatSeconds` ใช้หน่วย "วิ" และไม่ติดลบ

---

## รัน E2E Tests

1. เปิด static server ใน terminal แรก

```bash
npm run serve
# หรือ python3 -m http.server 4173
```

2. รันเทสต์ใน terminal ที่สอง

```bash
npm run test:e2e
```

หาก server ไม่ได้อยู่ที่ `http://127.0.0.1:4173`

```bash
BASE_URL=http://127.0.0.1:8080 npm run test:e2e
```

หากต้องการใช้ Chromium ที่มีอยู่แล้ว

```bash
CHROMIUM_PATH="$HOME/Library/Caches/ms-playwright/chromium-1223/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
  npm run test:e2e
```

---

## E2E ครอบคลุมอะไร

`tests/e2e.mjs` รัน 4 ชุด โดยแยก browser context ต่อชุดเพื่อไม่ให้ข้อมูลรั่วกัน

1. **Entry / Admin + Host PIN gate / Editor / Empty first run**
   - หน้าแรกเป็นฟอร์มเข้าร่วมเกมด้วยรหัสห้อง + ชื่อเล่น พร้อมลิงก์ **สำหรับผู้ดูแล**
   - PIN ไม่ครบ 6 หลักแสดง error
   - Admin และ Host แสดงหน้าล็อก, PIN ผิดยังเข้าไม่ได้, PIN `11223344` ปลดล็อกได้
   - Admin เปิด Host ในหน้าเดียวกันผ่าน iframe โดยใช้สิทธิ์ปลดล็อกเดิม
   - เปิดครั้งแรกแล้วไม่มีชุดคำถาม seed และ Admin แสดง empty state
   - สร้าง fixture ผ่าน `localStorage` แล้ว Editor โหลดชุดทดสอบได้

2. **Host + Player (Host Controlled, Standard)**
   - ปลดล็อก Host ด้วย PIN ก่อนสร้างห้อง
   - ตั้งคำถามข้อแรกให้มีคำตอบถูก 2 ข้อ แล้ว join 2 ผู้เล่น
   - ผู้เล่นคนแรกเลือกโลโก้อีโมจิจากหน้าแรก และแสดงถูกต้องทั้งฝั่ง Player/Host
   - ผู้เล่นคนที่สองอัปโหลดรูปเป็นโลโก้ และแสดงถูกต้องทั้งฝั่ง Player/Host
   - ปฏิเสธชื่อเล่นซ้ำ
   - ผู้เล่นเลือกคำตอบข้อเดียวแล้วกดส่ง, เฉลยแสดงคำตอบถูกครบทุกข้อ, กระดานอันดับ, ข้อถัดไป
   - ตรวจว่ากระดานอันดับฝั่งผู้เล่นยังได้ style ร่วม (`display: flex`)
   - จบเกม, ตรวจอันดับ/คะแนน, รีเฟรชแล้วกู้คืนผลได้

3. **Automatic + Speed**
   - ลดเวลาข้อแรกเพื่อให้โหมดอัตโนมัติทำงานเร็ว
   - ผู้เล่นเร็วได้คะแนนมากกว่าผู้เล่นช้า
   - ระบบเฉลย/leaderboard/ข้อถัดไปเองโดยไม่ต้องกด Host
   - คะแนนสุดท้ายตรงกับที่สะสมไว้

4. **Admin / Editor CRUD + Image**
   - ปลดล็อก Admin ด้วย PIN ก่อนเข้าแดชบอร์ด
   - สร้างชุดคำถามใหม่ → Editor
   - เพิ่มคำถามพร้อมอัปโหลด PNG (เก็บเป็น Blob ใน IndexedDB)
   - เพิ่มรูปให้ตัวเลือกข้อแรกและตรวจว่า thumbnail ขึ้นใน editor
   - กำหนดคำตอบถูกได้ และตรวจ `correctIndices`, `correctIndex`, `imageId`, `optionImages[0]`, `points` ที่บันทึกจริง
   - รีโหลดแล้วข้อมูลและรูปยังอยู่
   - Preview คำถาม (แสดงรูปคำถามและรูปตัวเลือก), เพิ่มคำถามที่สอง, เรียงลำดับขึ้น
   - เปลี่ยนชื่อชุดคำถาม, ทำสำเนา, ลบสำเนา, ลบต้นฉบับ
   - ตรวจว่า orphan image ถูก prune และสถิติรูปกลับเป็น 0

นอกจากนี้ยังตรวจ (ผ่าน helper ใน `pwtest/` ระหว่างพัฒนา) ว่า:
- ช้อยส์คำตอบมีสีต่างกัน (cobalt / green / yellow / red) และมี ✓/✗ ตอนเฉลย
- ตัวเลือกที่ใส่รูป hydrate จริงทั้งฝั่ง Host และ Player

### หมายเหตุ ความเสถียรและ fixture

- แอปไม่มีข้อมูลตัวอย่างแล้ว เทสต์จึงสร้างชุดคำถามของตัวเองผ่าน `localStorage`
  (key `qb_quizzes_v1`) ด้วย `context.addInitScript()` หรือ `page.evaluate()`
- แต่ละ browser context มี storage แยกกัน จึงต้องใส่ fixture ซ้ำทุกครั้งที่สร้าง context ใหม่
- เทสต์รอ animation ของ lobby สั้น ๆ ก่อนคลิก เพื่อลด flake จาก `fade-up`
- ใช้ `waitForSelector` / `waitForFunction` แทนการหน่วงเวลานาน ๆ
- แต่ละชุดปิด context เมื่อจบ เพื่อล้าง LocalStorage/IndexedDB

---

## โครงสร้างไฟล์

```text
tests/
├── unit/
│   ├── scoring.test.mjs
│   └── timer.test.mjs
├── e2e.mjs
└── README.md
```

- Unit test import ตรงจาก `js/scoring.js` และ `js/timer.js`
  (ทั้งสองไฟล์เป็นโมดูลบริสุทธิ์ ไม่แตะ DOM)
- E2E ใช้ `playwright` จาก `devDependencies` และเปิดหน้าเว็บจริงผ่าน HTTP

---

## การเพิ่มเทสต์ใหม่

### Unit test

สร้างไฟล์ `tests/unit/<ชื่อ>.test.mjs` แล้วใช้ `node:test`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateAnswerPoints } from '../../js/scoring.js';

test('อธิบายสิ่งที่ตรวจ', () => {
  assert.equal(calculateAnswerPoints({ /* ... */ }), 0);
});
```

จากนั้นรัน `npm test`

### E2E test

เพิ่ม `await run('ชื่อชุดทดสอบ', async (context, errors) => { ... })`
ใน `tests/e2e.mjs` โดย

- ใช้ `open(context, path, errors, label)` เพื่อดัก `pageerror` และ console error
- ใช้ helper `createRoom`, `unlockHost`, `joinRoom`, `answer` ที่มีอยู่ (`answer` รับ index เดียวแล้วกดส่งให้เอง)
- จบด้วย assertion ที่ชัดเจน

---

## การแก้ปัญหา

| อาการ | วิธีแก้ |
| --- | --- |
| `Executable doesn't exist ... chromium_headless_shell` | รัน `npx playwright install chromium` หรือตั้ง `CHROMIUM_PATH` |
| `ERR_CONNECTION_REFUSED` | ยังไม่ได้เปิด `npm run serve` |
| เทสต์ timeout ตอนคลิก | ตรวจ animation/hover transform หรือเพิ่ม `waitForSelector` |
| ข้อมูลจากเทสต์ก่อนหน้าค้าง | ปิด context ให้ครบ หรือใช้ `browser.newContext()` ใหม่ |
| Unit test ผ่านแต่ E2E ไม่ผ่าน | เปิด server ทิ้งไว้และตรวจว่าเป็นพอร์ตเดียวกับ `BASE_URL` |
| รูปภาพในเทสต์อัปโหลดไม่ขึ้น | ตรวจว่าเบราว์เซอร์อนุญาต IndexedDB และไม่มี strict privacy mode |

---

## ข้อควรระวัง

- E2E จะสร้าง/ลบข้อมูลในเบราว์เซอร์ของ Playwright เท่านั้น ไม่กระทบเบราว์เซอร์ที่ใช้เล่นจริง
- อย่ารัน E2E หลายชุดพร้อมกันบน origin เดียว เพราะ LocalStorage/IndexedDB ใช้ร่วมกัน
- เทสต์ไม่ได้ตรวจความสวยงามของ UI — ควรใช้ Manual Test Checklist ใน `README.md` ประกอบ
