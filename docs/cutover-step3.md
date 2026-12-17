# Cutover ขั้น 3 — แยกแถวชีตรถต่อยาร์ด (`yard_cars`)

ผู้ดำเนินการ: แอดมินที่เข้า Supabase SQL Editor ได้ + คอมที่มี Node 18+ ในโฟลเดอร์โปรเจกต์ · เวลา: **นอกเวลางาน** (หยุดสแกนจริงราว 30–45 นาที)
ออกแบบ: `docs/site-separation-design.md` §5.2 · แม่แบบ: `docs/cutover-step2.md` · ไฟล์ SQL อยู่ที่รากโปรเจกต์ (วิธีรันเหมือนขั้น 2: คัดลอกทั้งไฟล์ → SQL Editor → New query → Run → ถ่ายภาพผลส่งผู้ดูแลระบบ)

## ภาพรวม — ทำไมปลอดภัย

- แอปรุ่นที่รองรับสองโหมด **ขึ้นไปก่อนแบบปิดสวิตช์** (`cars_mode = tracking`) — จนกว่าจะรัน `flip` ทุกเครื่องทำงานกับ `tracking_rows` เหมือนเดิม
- `tracking_rows` / `visits` **ไม่ถูกลบ ไม่ถูกแก้ข้อมูล** — หลังสลับถูกปิดการเขียนเท่านั้น (แอปรุ่นเก่าจะเห็น "บันทึกไม่สำเร็จ" แทนการยิงแล้วหายเงียบ)
- การย้ายคำนวณด้วยโค้ดเดียวกับแอป (`src/lib/yardCars.ts`) แล้วพักไว้ในตาราง `yard_cars_load` — SQL ตรวจก่อนสลับว่า **แผนยังสด** (ไม่มีใครแก้รถหลังสคริปต์อ่าน) และไม่มีรถในยาร์ดที่หายาร์ดไม่เจอ
- ย้อนกลับได้ด้วย `rollback` — **งานที่หน้างานทำหลังสลับคัดลอกกลับ `tracking_rows` ให้ด้วย** (ต่างจากขั้น 2)

## ไฟล์ที่ใช้ (ตามลำดับ)

| ลำดับ | ไฟล์ / คำสั่ง | ทำอะไร | กระทบหน้างาน |
|---|---|---|---|
| 1 | `supabase-yard-cars.sql` | สร้างตาราง `yard_cars`, ตารางพัก, ฟังก์ชันเขียน (รันซ้ำได้) | ไม่ (รันล่วงหน้าได้) |
| 2 | `scripts/backup-supabase.mjs --no-photos` | สำรองทุกตาราง | ไม่ |
| 3 | `scripts/migrate-yard-cars.ts --write` | อ่าน `tracking_rows` + `visits` → คำนวณ → เติม `yard_cars_load` | ไม่ (แต่ต้องหยุดสแกนแล้ว) |
| 4 | `supabase-yard-cars-cutover.sql` | ตรวจ + คัดลอกเข้า `yard_cars` ในธุรกรรมเดียว (รันซ้ำได้จนกว่าจะ flip) | ไม่ |
| 5 | `supabase-yard-cars-flip.sql` | ปิดเขียนตารางเดิม + เปิด realtime ของ `yard_cars` + เปิดสวิตช์ | **ใช่ — จุดสลับ** |
| — | `supabase-yard-cars-rollback.sql` | ย้อนกลับ + คัดลอกงานหลังสลับกลับ | ใช่ |

## ก่อนวัน cutover (ต้องครบ)

1. แอปรุ่นที่มีโหมด `yard_cars` (สาขา `feat/yard-cars-app`) merge + deploy แล้ว **อย่างน้อย 1 วันทำงาน** และ `app_heartbeats` แสดงว่าทุกเครื่องได้ build นั้น (รวม `functions/api/ev-qr` ที่เขียนตามโหมด)
2. รัน `supabase-yard-cars.sql` (ไม่กระทบงาน) — ผลสุดท้ายเป็นตารางว่าง = ถูก
3. **ซ้อมอ่านจริงนอกเวลางาน** (อ่านอย่างเดียว ไม่ต้องหยุดงาน — อ่านทั้งตาราง ~114 MB ห้ามรันเวลางาน):
   ```
   npx esbuild scripts/migrate-yard-cars.ts --bundle --platform=node --format=esm --target=node20 --outfile=.yard-cars/run.mjs
   set -a && . ./.env.local && set +a && SUPABASE_URL=$VITE_SUPABASE_URL SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY node .yard-cars/run.mjs --out yard-cars-dryrun --remap site-2-rayong-yard=site-4-rayong-yard
   ```
   ดู `yard-cars-dryrun/summary.json`: `duplicateKeys` / `multiArrived` ต้องเป็น 0 · จดเวลา "อ่าน+คำนวณ" ไว้วางแผนคืนจริง · `unassigned.txt` คือ VIN ที่หายาร์ดไม่เจอ — **คันที่ยังไม่ Gate-out ต้องแก้ป้ายยาร์ดก่อน** (หลังสลับจะไม่อยู่ยาร์ดไหน)
4. ตัดสินใจ `--remap` (ยาร์ดซ้ำที่รวมเป็นยาร์ดเดียว) — ค่าในเอกสารนี้: `site-2-rayong-yard` → `site-4-rayong-yard` (ยืนยัน 16 ธ.ค. ว่าเป็นลานเดียวกัน)
5. เตรียม **service role key** (Supabase → Project Settings → API) — แอดมินพิมพ์เองในหน้าต่าง Terminal ตอนรัน ห้ามใส่ใน `.env` / repo / แชท

## ลำดับคืน cutover

**T−30 นาที (หน้างานยังทำงานได้)**
1. เครื่องแอดมินรีเฟรชให้ได้ build ล่าสุด · ถ่ายภาพ Yard Plan ทุกยาร์ด (In Yard / ในช่อง / ยังไม่มีตำแหน่ง) และตัวเลข Pre Gate-in บน Dashboard
2. แจ้งหน้างาน: **T หยุดสแกน/นำเข้าไฟล์/ชาร์จ EV ทุกอย่าง จนกว่าจะแจ้งใหม่**

**T — หยุดสแกน** · ยืนยันว่าไม่มีใครยิง/นำเข้า/แก้ข้อมูล

**T+5 — สำรอง**
```
set -a && . ./.env.local && set +a && node scripts/backup-supabase.mjs --no-photos
```
ต้องจบด้วย "สำรองครบทุกตาราง" — ไม่ครบ = **หยุด**

**T+15 — เติมตารางพัก** (แอดมินพิมพ์ key เอง แทน `<service role key>`)
```
set -a && . ./.env.local && set +a && SUPABASE_URL=$VITE_SUPABASE_URL SUPABASE_SERVICE_ROLE_KEY='<service role key>' node .yard-cars/run.mjs --write --out .yard-cars/cutover --remap site-2-rayong-yard=site-4-rayong-yard
```
ต้องจบด้วย "เขียน yard_cars_load ครบ N ระเบียน" · ถ้าขึ้น "ไม่เขียน: แผนมี duplicateKeys / multiArrived" = **หยุด** ส่ง `.yard-cars/cutover/problems.json` ให้ผู้ดูแลระบบ (ไฟล์มี VIN — ส่งทางช่องทางภายใน)

**T+25 — คัดลอก + ตรวจ:** รัน `supabase-yard-cars-cutover.sql` → **ทุกแถว ok = true**
- แถว 1–3 ไม่ใช่ 0 = มีคนแก้/เพิ่ม/ลบรถหลังสคริปต์อ่าน → ยืนยันว่าหยุดสแกนจริง แล้วรันขั้น T+15 และไฟล์นี้ใหม่ (รันซ้ำได้)
- แถว 7 ไม่ใช่ 0 = รถยังอยู่ในยาร์ดแต่หายาร์ดไม่เจอ → **หยุด** ส่งภาพให้ผู้ดูแลระบบ
- แถว "ยาร์ด …" เทียบกับภาพ Yard Plan ที่ถ่ายไว้ (In Yard ต้องเท่ากัน)

**T+30 — สลับ:** รัน `supabase-yard-cars-flip.sql` → `switch_mode = yard_cars`, `tracking_locked`, `visits_locked`, `in_realtime` = true ทั้งหมด

**T+32 — ตรวจ**
1. เครื่องแอดมิน: รอป้ายรีเฟรช (≤ ~30 วิ) หรือรีเฟรชเอง · เปิดแอปเร็วขึ้นชัดเจน (โหลดเฉพาะยาร์ด)
2. เทียบ Yard Plan ทุกยาร์ดกับภาพ — ตัวเลขต้องเท่าเดิม
3. **ทดสอบ realtime สองเครื่อง (ซ้อมบนเครื่องไม่ได้ ต้องทำคืนนี้):** เครื่อง A และ B เลือกยาร์ดเดียวกัน · A ยิง Relocation รถ 1 คันไปช่องว่าง → B เห็นภายในไม่กี่วินาทีโดยไม่รีเฟรช
4. ทดสอบย้ายยาร์ด 1 คัน (ถ้ามีรถที่ต้องย้ายจริง): Gate-out ที่ต้นทาง → Gate-in ที่ปลายทาง ขึ้นทั้งสองยาร์ดถูกต้อง · ลอง Gate-in รถที่ยังอยู่อีกยาร์ด ต้องขึ้นข้อความ "รถยังอยู่ในลาน …"
5. ครบ → แจ้งหน้างาน **รีเฟรชแอปแล้วกลับมาทำงาน**

## ย้อนกลับ

รัน `supabase-yard-cars-rollback.sql` → `switch_mode = tracking` และ lock/realtime เป็น false · ทุกเครื่องรีเฟรช
- งานหลังสลับ: รถทุกคันที่มีระเบียนแก้หลังเวลาสลับ — แถว `tracking_rows` ได้ช่องของระเบียนปัจจุบัน + ประวัติหลังสลับต่อท้าย
- ข้อจำกัด: รอบที่ปิดหลังสลับ (ออกจาก A แล้วเข้า B) ไม่กลายเป็นแถว `visits` · `yard_cars` ไม่ถูกลบ
- ควรย้อนเมื่อ: ยอดไม่เท่าก่อนสลับ · ยิงแล้วไม่ขึ้น / เครื่องอื่นไม่เห็น · ผังว่าง · เครื่องส่วนใหญ่บันทึกไม่สำเร็จ

## หลังสลับ (ภายใน 1–2 สัปดาห์)

- ลบตารางพัก: `drop table public.yard_cars_load, public.yard_cars_load_run;` (เมื่อไม่คิดย้อนแล้ว)
- งานกลางคืน `daily-unit-csv` / `backup-supabase` อ่าน `yard_cars` ตามสวิตช์แล้ว — ตรวจอีเมล/ไฟล์คืนแรก
- ดู Disk IO / Realtime usage / เวลาเปิดแอปบนแฮนด์เฮลด์ เทียบก่อนสลับ
- ถอดโค้ดโหมดเก่า (`tracking_rows` / `visits` / กลไกรอบ) หลังใช้จริง 2 สัปดาห์

## ซ้อมบนเครื่อง (ทำแล้ว 17 ธ.ค. 2569)

Postgres 14 บนเครื่อง + PostgREST v12 (Docker) + ข้อมูลจำลอง 4 ยาร์ด ~3,000 คัน (รวมยาร์ดซ้ำที่ remap, shuttle ร่วม, รถไม่รู้ยาร์ด, แถวรอบไม่รู้ยาร์ด):
script `--write` (anon key ถูก RLS ปฏิเสธ) → cutover (จับแผนเก่าและรถไม่รู้ยาร์ดที่ยังอยู่ในยาร์ดได้ · รันซ้ำได้ · เวลาปิดเดิมไม่เลื่อน) → flip (รัน cutover ซ้ำถูกปฏิเสธ · เขียน `tracking_rows` ได้ข้อความ P0001)
→ ฟังก์ชันจริงของแอปผ่าน PostgREST (`tests/yard-cars-rehearsal.test.ts`: โหลดข้ามหน้า 1000, rpc `yard_cars_put`, arrived_elsewhere, close_from, ประวัติ, ซิงก์ส่วนต่าง) → `ev-qr` เขียนระเบียนเปิด → rollback คัดลอกงานหลังสลับกลับ
**ยังไม่ได้ซ้อม:** realtime filter `site_id=eq.` บน Supabase จริง (ข้อ T+32.3) และเวลาจริงกับข้อมูล 75k ระเบียน (ได้จากการซ้อมอ่านจริงข้อ 3)
