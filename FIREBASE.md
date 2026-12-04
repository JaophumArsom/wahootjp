# เล่นข้ามเครื่องด้วย Firebase (Online Multiplayer)

โดยค่าเริ่มต้นแอปเป็น **Local Multiplayer** (BroadcastChannel + LocalStorage +
IndexedDB) เล่นได้แค่ในเบราว์เซอร์เดียวกัน

เมื่อต้องการให้เพื่อน ๆ เล่นจาก **เครื่อง/อุปกรณ์อื่นผ่านอินเทอร์เน็ต** ให้เปิด
Firebase ตามขั้นตอนนี้ ระบบจะ� tự độngสลับไปใช้:

- **Firebase Realtime Database** แทน `BroadcastChannel` (ส่งข้อความ join/answer/state)
- **Realtime Database** เก็บชุดคำถาม (`quizzes`) และสถานะห้อง (`games`)
- **Firebase Storage** เก็บรูปภาพ (คำถาม/ตัวเลือก/โลโก้) แทน IndexedDB

> โค้ด UI, game engine, และกติกาการให้คะแนน **ไม่ต้องแก้** — แค่เติม config

---

## 1. สร้างโปรเจกต์ Firebase

1. ไปที่ https://console.firebase.google.com → **Add project**
2. ตั้งชื่อโปรเจกต์ (เช่น `wahoot`) → สร้าง
3. เปิดเมนู **Build → Realtime Database → Create Database**
   - เลือกโหมดเริ่มต้น (Start in test mode) แล้วค่อยวาง rules ด้านล่าง
   - **จด URL ของ database** (รูปแบบ `https://<project>.firebaseio.com` หรือ `...firebasedatabase.app`)
4. เปิด **Build → Storage → Get started** แล้ววาง storage rules ด้านล่าง

## 2. ลงทะเบียน Web App และคัดลอก config

1. ไปที่ **Project settings (⚙️) → General → Your apps → Web (</>)**
2. ตั้งชื่อแอป → Register app
3. คัดลอกค่า `firebaseConfig` ทั้งหมด

## 3. ใส่ config ลงในโปรเจกต์

เปิดไฟล์ [`js/firebase-config.js`](js/firebase-config.js) แล้วเติมค่าที่ได้:

```js
export const firebaseConfig = {
  apiKey: 'AIza...',
  authDomain: 'wahoot.firebaseapp.com',
  databaseURL: 'https://wahoot-default-rtdb.firebaseio.com',
  projectId: 'wahoot',
  storageBucket: 'wahoot.appspot.com',
  messagingSenderId: '1234567890',
  appId: '1:1234567890:web:abcdef',
};
```

บันทึกไฟล์ → เมื่อรีเฟรชหน้าเว็บ ระบบจะใช้ Firebase อัตโนมัติ
(ถ้าเว้นว่างไว้ = กลับไปใช้โหมด Local ตามเดิม)

> `firebaseConfig` เป็นค่าสาธารณะ ไม่ใช่ความลับ — ความปลอดภัยขึ้นกับ **rules**

## 4. วาง Realtime Database rules

ใน **Realtime Database → Rules** วาง:

```json
{
  "rules": {
    "bus": {
      "messages": {
        ".read": true,
        ".write": true,
        ".indexOn": ["fbAt"],
        ".validate": "newData.hasChildren(['type', 'pin', 'sentAt'])"
      }
    },
    "quizzes": { ".read": true, ".write": true },
    "games": { ".read": true, ".write": true }
  }
}
```

## 5. วาง Storage rules

ใน **Storage → Rules** วาง:

```
rules_version = '2';
service firebase.storage {
  match /b/{bucket}/o {
    match /images/{imageId} {
      allow read: if true;
      allow write: if request.resource.size < 5 * 1024 * 1024
                   && request.resource.contentType.matches('image/.*');
      allow delete: if true;
    }
  }
}
```

## 6. Deploy ขึ้น Vercel (ผ่าน GitHub)

1. push โปรเจกต์ขึ้น GitHub (ดูวิธีใน README หัวข้อ "การนำไป Deploy")
2. Vercel → **Add New → Project** → import repo
   - Framework Preset: `Other`
   - Build Command: เว้นว่าง
   - Output Directory: เว้นว่าง / `.`
3. Deploy → ได้ URL เช่น `https://wahoot.vercel.app`

หลังจากนั้นเปิด URL จากเครื่องไหนก็ได้ พิมพ์ PIN ห้องจากคนที่เป็น Host
แล้วทั้งห้องจะเล่นร่วมกันแบบเรียลไทม์

---

## สถาปัตยกรรมเมื่อเปิด Firebase

```
Host (เครื่องผู้ดูแล) ── เขียน/อ่าน ──┐
Player (เครื่องอื่น ๆ) ── เขียน/อ่าน ─┤
                                       ▼
                         Firebase Realtime Database
                         ├─ bus/messages  (ข้อความ join/answer/state)
                         ├─ quizzes/{id}  (ชุดคำถาม)
                         └─ games/{pin}   (สถานะห้องตาม PIN)
                                       │
                         Firebase Storage
                         └─ images/{id}   (Blob รูปภาพ)
```

- **Host ยังเป็นผู้ตัดสินคะแนน** (host-authoritative) เหมือนเดิม
- ผู้เล่นส่งคำตอบผ่าน `bus/messages` → Host ประมวลผล → broadcast สถานะใหม่
- รูปภาพอัปโหลดขึ้น Storage แล้วฝั่ง Player/Host ดึงผ่าน download URL
- ข้อความเก่าใน `bus/messages` ถูกลบอัตโนมัติทุก ~2 ชั่วโมง

## ข้อควรระวังสำหรับการใช้งานจริง

- PIN `11223344` เป็นเพียง client-side gate — ใครที่เข้าโค้ดก็ปลดล็อกได้
- rules ด้านบนเปิดให้อ่าน/เขียนโดยไม่ต้อง login (เหมาะกับเดโม/งานในห้อง)
- **ก่อนใช้งานสาธารณะจริง** ควรเพิ่ม **Firebase Authentication** และเขียน rules
  ที่ผูกกับ `auth.uid` (เช่น มี role ผู้ดูแลเท่านั้นที่เขียน `quizzes` ได้)
- ถ้าไม่ต้องการให้ config ขึ้น repo ให้ย้ายไปเป็น Vercel Environment Variables
  และสร้าง build step เติมค่าลงใน `js/firebase-config.js` ตอน build