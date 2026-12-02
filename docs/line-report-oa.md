# LINE Report OA V1 — ส่ง Report เคสผ่าน LINE

พนักงานพิมพ์ในแชทส่วนตัวกับ LINE OA ใหม่ หรือในกลุ่มที่อนุมัติแล้ว:

```
2611001
ลูกค้าส่งเอกสารครบแล้ว รอไฟแนนซ์ตรวจสอบ
```

ระบบต่อท้ายข้อความใน `cases.report` ของเคสนั้น (ไม่เขียนทับของเดิม) เป็น
`[DD/MM/YYYY HH:MM ชื่อพนักงาน via LINE] ข้อความ` เวลาเป็น Asia/Bangkok ตามเวลาที่ส่ง
และเพิ่มแถวใน `history` (action `📝 LINE Report`) แล้วตอบกลับด้วย Reply API

## สิ่งที่ระบบนี้ไม่ทำ
- ไม่เปลี่ยนสถานะเคส ไม่เปลี่ยนเซลส์ ไม่สร้าง notification ไม่ส่ง Discord
- ไม่ใช้ Push API ไม่ใช้ AI
- ไม่แตะ LINE OA เดิม (`api/line-webhook.mjs`, `LINE_CHANNEL_*`) และไม่แตะ Supabase เดิม
- ทำงานกับ Supabase `vujcmmnnakqqjiejavfs` เท่านั้น ถ้า URL ไม่ตรง endpoint จะปฏิเสธ

## ส่วนประกอบ
| ส่วน | ไฟล์ |
|---|---|
| Webhook | `api/line-report-webhook.mjs` → `https://<โดเมน>/api/line-report-webhook` |
| Migration (เพิ่มอย่างเดียว) | `supabase/production/20261202_line_report_v1.sql` |
| Unit tests | `tests/line-report-webhook.test.mjs` |
| DB tests (PostgreSQL จริง ชั่วคราว) | `tests/line-report-db.test.mjs` |

ตารางใหม่ (server-only, browser อ่านไม่ได้):
- `line_report_links` — LINE userId → `users.userid` ต้อง `approved = true`
- `line_report_groups` — กลุ่มที่อนุญาต ต้อง `active = true`
- `line_report_events` — 1 แถวต่อ `webhookEventId` ทุกผลลัพธ์ (ใช้กันบันทึกซ้ำ + Audit)

## สิทธิ์ (เหมือน gateway เดิม)
- Admin และบัญชีปฏิบัติการ `art`: Report ได้ทุกเคส
- Sales อื่น: เฉพาะเคสที่ `cases.sales` = ชื่อของตัวเอง
- ผู้ใช้ `status` ไม่ใช่ `active` หรือ LINE ที่ยังไม่อนุมัติ: ถูกปฏิเสธ

## ข้อความตอบกลับ
| กรณี | ตอบ |
|---|---|
| สำเร็จ | ✅ บันทึก Report สำเร็จ + รหัสเคส / Report (ตัดที่ 500 ตัวอักษร ในกลุ่มตัดที่ 100) / ผู้ Report / วันและเวลา |
| ไม่พบเคส / เคสอยู่ในถังขยะ | ❌ ไม่พบเคส … |
| ไม่มีสิทธิ์ | 🔒 คุณไม่มีสิทธิ์ Report เคส … |
| LINE ยังไม่เชื่อมบัญชี | 🔒 วิธีลงทะเบียน |
| รูปแบบผิด | ตัวอย่างวิธีส่ง (ในกลุ่มตอบเฉพาะเมื่อข้อความดูเหมือนตั้งใจส่ง Report) |
| ฐานข้อมูลล่ม / บันทึกไม่ได้ | ❌ บันทึกไม่สำเร็จ — ไม่มีการตอบว่าสำเร็จ |
| กลุ่มที่ยังไม่อนุมัติ | เงียบ (บันทึกไว้ใน `line_report_events`) |
| LINE ส่ง webhook ซ้ำ | ไม่บันทึกซ้ำ ตอบตามผลเดิม |

ข้อความทั่วไปบรรทัดเดียวที่ไม่ขึ้นต้นด้วยตัวเลข จะไม่ถูกตอบ

## ขั้นตอนติดตั้ง (ทำตามลำดับ หลังได้รับอนุมัติ)
1. สร้าง LINE OA ใหม่ + เปิด Messaging API (ทำบนมือถือได้ ดูด้านล่าง)
2. รัน migration `20261202_line_report_v1.sql` ใน Supabase `vujcmmnnakqqjiejavfs` → SQL Editor
3. Vercel → Project ของ `case-myp.vercel.app` → Settings → Environment Variables เพิ่ม
   `LINE_REPORT_CHANNEL_SECRET`, `LINE_REPORT_CHANNEL_ACCESS_TOKEN` และแนะนำ `LINE_REPORT_BOT_USER_ID` (Basic settings → Your user ID) เพื่อปฏิเสธ webhook ที่ไม่ได้ส่งถึง OA นี้ (ใช้ `CASEMYP_SUPABASE_URL` / `CASEMYP_SUPABASE_SECRET_KEY` เดิม)
4. Merge + Deploy
5. LINE Developers → channel ใหม่ → Messaging API → Webhook URL = `https://case-myp.vercel.app/api/line-report-webhook` → Verify → เปิด Use webhook
6. LINE Official Account Manager ของ OA ใหม่ → ปิด Auto-reply และ Greeting message (กันตอบซ้อน) และเปิด “Allow bot to join group chats” ถ้าจะใช้ในกลุ่ม
7. พนักงานแต่ละคนแอด OA แล้วพิมพ์ `ลงทะเบียน <username ที่ใช้ล็อกอิน CaseMYP>`
8. แอดมินอนุมัติใน Supabase SQL Editor:
   ```sql
   select line_user_id, userid, requested_username, created_at
   from public.line_report_links where not approved order by created_at desc;

   update public.line_report_links
   set approved = true, approved_by = 'ชื่อแอดมิน', approved_at = now(), updated_at = now()
   where line_user_id = 'U...' and not approved;
   ```
9. เชิญ OA เข้ากลุ่ม แล้วอนุมัติกลุ่ม:
   ```sql
   select group_id, first_seen_at from public.line_report_groups where not active;
   update public.line_report_groups
   set active = true, approved_by = 'ชื่อแอดมิน', approved_at = now(), note = 'กลุ่ม Report'
   where group_id = 'C...';
   ```

### สร้าง LINE OA ใหม่ผ่านมือถือ
1. ติดตั้งแอป **LINE Official Account** → สร้างบัญชีใหม่ (แพ็กเกจฟรี)
2. เปิดเบราว์เซอร์มือถือไปที่ https://developers.line.biz/console/ ล็อกอินด้วย LINE เดียวกัน
3. หรือใน https://manager.line.biz/ → Settings → Messaging API → Enable → เลือก/สร้าง Provider
   (ใช้ Provider เดียวกับ OA เดิมได้ — LINE userId จะเหมือนกันภายใน Provider เดียวกัน)
4. ใน LINE Developers Console → channel ของ OA ใหม่
   - Basic settings → **Channel secret** → ใส่ใน Vercel เป็น `LINE_REPORT_CHANNEL_SECRET`
   - Messaging API → **Channel access token (long-lived)** → Issue → ใส่ใน Vercel เป็น `LINE_REPORT_CHANNEL_ACCESS_TOKEN`
   - ห้ามส่งสองค่านี้ในแชทหรือใส่ใน GitHub

## ค่าบริการ LINE (ตรวจโดยทานอส 2 ธ.ค. 2569 — ควรตรวจซ้ำก่อนใช้งาน)
- ตอนนี้ Reply API ฟรี ไม่นับโควตา OA แพ็กฟรี
- ตั้งแต่ 1 ก.พ. 2570 LINE ไทยให้ Reply API มีโควตาฟรี 25,000 ข้อความ/เดือน และต้องลงทะเบียนผ่าน Agency Partner เพื่อใช้ต่อ — ดู https://lineforbusiness.com/th/news/20261030
- ระบบนี้ตอบ 1 ข้อความต่อ 1 Report

## ตรวจย้อนหลัง
```sql
select event_at at time zone 'Asia/Bangkok' as เวลา, caseid, actor_name, status, reply_status, report_text
from public.line_report_events order by event_at desc limit 100;
```
`cases` ยังมี trigger `audit_log` เดิมบันทึกค่าก่อน/หลังทุกครั้ง

## Rollback (ไม่ลบข้อมูลเคส)
1. LINE Developers → ปิด Use webhook ของ OA ใหม่ (หยุดรับทันที)
2. ถ้าต้องถอดโค้ด: revert PR แล้ว deploy
3. ตารางและฟังก์ชันใหม่เก็บไว้ได้ ไม่กระทบระบบเดิม Report ที่บันทึกแล้วอยู่ใน `cases.report` ตามปกติ

## ทดสอบ
```
npm run check            # unit tests (DB tests ข้ามถ้าไม่ได้ตั้งค่า)
LINE_REPORT_TEST_DATABASE_URL=postgresql://user@localhost:54329/xxx_line_report_test \
LINE_REPORT_TEST_PSQL=psql node --test tests/line-report-db.test.mjs
```
DB tests สร้าง schema ใหม่ทั้งหมดในฐานที่ชื่อลงท้าย `_line_report_test` เท่านั้น ใช้ข้อมูลสมมติ
