-- yard_cars — แถวชีตรถ "ต่อยาร์ด ต่อรอบ" แทน tracking_rows (แยกข้อมูลรายยาร์ด ขั้นที่ 3)
-- ดู docs/site-separation-design.md §3.1 และแผน 15 ธ.ค. 2569
--   tracking_rows มี 1 แถวต่อ VIN ทั้งบริษัท → ทุกเครื่องต้องถือ ~70k แถว (ส่วนใหญ่ Gate-out ไปแล้ว)
--   yard_cars เก็บ 1 ระเบียนต่อ (ยาร์ด, VIN, รอบที่) · เครื่องโหลดเฉพาะระเบียน "เปิด" ของยาร์ดที่เลือก
--   ระเบียนเปิด = departed_at ว่าง (Pre Gate-in: arrived_at ว่าง · อยู่ในยาร์ด: arrived_at มีค่า)
--   ระเบียนปิด = departed_at มีค่า เป็นประวัติ ไม่มีใครเขียนทับ
--
-- ฉบับร่าง — ยังไม่ได้รันบนฐานข้อมูลจริง · ห้ามรันก่อนมีวัน cutover
-- ไฟล์นี้สร้างตารางอย่างเดียว (รันซ้ำได้ ไม่แตะ tracking_rows/visits) · การย้ายข้อมูลใช้ scripts/migrate-yard-cars.ts
-- (กติกาเดียวกับแอป: src/lib/yardCars.ts) · ย้อนกลับ = supabase-yard-cars-rollback.sql

-- ── 1) ตาราง ───────────────────────────────────────────────────────────────────────────────
create table if not exists public.yard_cars (
  site_id      text not null,                 -- Site.id ของยาร์ด (ไม่ใส่ FK เหมือน visits — กัน 23503 เงียบ)
  vin          text not null,
  seq          integer not null default 1,    -- รอบที่ของรถ (เลขเดียวกับ visits.round)
  cells        jsonb not null default '{}',   -- ช่องชีตของรอบนี้ (ไม่มี __trips)
  history      jsonb not null default '[]',   -- ประวัติของรอบนี้ (+ งานร่วมของตัวรถ)
  car_status   text,                          -- สำเนาสถานะเพื่อทำ index (แอปเขียนพร้อม cells)
  arrived_at   timestamptz,                   -- เข้ายาร์ดนี้แล้ว (ว่าง = Pre Gate-in)
  departed_at  timestamptz,                   -- ออกจากยาร์ดนี้แล้ว (ว่าง = ยังเปิด)
  updated_at   timestamptz not null default now(), -- แอปเขียนเอง (last-write-wins แบบ tracking_rows) — ไม่มี trigger ทับ
  deleted_at   timestamptz,
  constraint yard_cars_pkey primary key (site_id, vin, seq)
);

-- ยาร์ดหนึ่งมีระเบียน "เปิด" ของรถคันหนึ่งได้ 1 ระเบียน
create unique index if not exists yard_cars_one_open_per_site
  on public.yard_cars (site_id, vin) where departed_at is null and deleted_at is null;
-- รถอยู่ "ในยาร์ด" ได้ทีละยาร์ด — Pre Gate-in ของยาร์ดปลายทางอยู่พร้อมระเบียนเปิดของต้นทางได้ (shuttle / คิวรถเข้า)
create unique index if not exists yard_cars_one_arrived_per_vin
  on public.yard_cars (vin) where arrived_at is not null and departed_at is null and deleted_at is null;

-- โหลดระเบียนเปิดของยาร์ด · ซิงก์ส่วนต่างของยาร์ด · หา VIN ข้ามยาร์ด · มุมมองรถที่ออกจากยาร์ดนี้
create index if not exists yard_cars_site_open_idx on public.yard_cars (site_id, vin) where departed_at is null and deleted_at is null;
create index if not exists yard_cars_site_updated_idx on public.yard_cars (site_id, updated_at);
create index if not exists yard_cars_vin_idx on public.yard_cars (vin);
create index if not exists yard_cars_site_departed_idx on public.yard_cars (site_id, departed_at) where departed_at is not null;

-- ── 1b) เปิด/ปิดระเบียนตามสถานะรถเสมอ (ทุกทางเขียน: ยิงสแกน · แอดมินแก้ทีละมาก · SQL แก้ข้อมูล) ─────────
-- 16 ธ.ค. แอดมินเปลี่ยน 166 คัน Pre Gate-in → In Yard โดยไม่ยิง Gate-in — ถ้าพึ่งแอปตั้ง arrived_at เฉพาะตอนยิง
-- ระเบียนพวกนี้จะค้างเป็น "ยังไม่เข้า" ทั้งที่ช่องบอก In Yard (ยอดเพี้ยน และ unique "อยู่ได้ลานเดียว" มองไม่เห็น)
--   Gate-out             → ปิด: departed_at = เวลายิงออก (Car Status Set At) หรือเวลานี้ · arrived_at ว่างใช้เวลาเดียวกัน
--   Pre Gate-in / ว่าง    → ยังไม่เข้า: arrived_at = null, departed_at = null
--   อื่น ๆ (In Yard, Preload, Pre Gate-out, สถานี…) → เข้าลานแล้ว: arrived_at = Gate In Time หรือเวลานี้, departed_at = null
-- ช่อง Car Status ว่าง = ใช้ car_status ที่แอปส่งมา (แอปคำนวณสถานะจากช่องอื่นด้วย deriveCarStatus)
create or replace function public.yard_cars_ms(v text) returns timestamptz
language sql immutable as $$
  select case when v ~ '^[0-9]{12,14}$' then to_timestamp(v::bigint / 1000.0) end
$$;

create or replace function public.yard_cars_sync_status() returns trigger
language plpgsql as $$
declare
  st text := coalesce(nullif(trim(new.cells->>'Car Status'), ''), nullif(trim(new.car_status), ''), 'Pre Gate-in');
begin
  new.car_status := st;
  if st = 'Gate-out' then
    new.departed_at := coalesce(new.departed_at, public.yard_cars_ms(new.cells->>'Car Status Set At'), now());
    new.arrived_at  := coalesce(new.arrived_at, new.departed_at);
  elsif st = 'Pre Gate-in' then
    new.arrived_at  := null;
    new.departed_at := null;
  else
    new.arrived_at  := coalesce(new.arrived_at, public.yard_cars_ms(new.cells->>'Gate In Time'), now());
    new.departed_at := null;
  end if;
  return new;
end $$;

drop trigger if exists yard_cars_sync_status on public.yard_cars;
create trigger yard_cars_sync_status before insert or update of cells, car_status, arrived_at, departed_at on public.yard_cars
  for each row execute function public.yard_cars_sync_status();

-- ตัวกันแอปเวอร์ชันเก่า (supabase-client-build-guard.sql) — ติดเฉพาะเมื่อฟังก์ชันมีแล้ว
do $$
begin
  if exists (select 1 from pg_proc where proname = 'sjwd_client_build_guard') then
    drop trigger if exists sjwd_client_build_guard on public.yard_cars;
    create trigger sjwd_client_build_guard before insert or update or delete on public.yard_cars
      for each statement execute function public.sjwd_client_build_guard();
  end if;
end $$;

-- ── 2) RLS เหมือน tracking_rows ตอนนี้ (allow-all) + นโยบาย security phase 2 ───────────────────
alter table public.yard_cars enable row level security;
drop policy if exists "allow all yard_cars" on public.yard_cars;
create policy "allow all yard_cars" on public.yard_cars
  for all to anon, authenticated using (true) with check (true);
drop policy if exists "p2 authenticated sjwd yard_cars" on public.yard_cars;
create policy "p2 authenticated sjwd yard_cars" on public.yard_cars
  for all to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'tenant') = 'sjwd')
  with check ((auth.jwt() -> 'app_metadata' ->> 'tenant') = 'sjwd');

-- ── 3) realtime ───────────────────────────────────────────────────────────────────────────
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'yard_cars') then
    alter publication supabase_realtime add table public.yard_cars;
  end if;
end $$;

-- ── 4) ตรวจ (อ่านอย่างเดียว) — คำสั่งสุดท้ายของไฟล์ (SQL Editor แสดงผลเฉพาะคำสั่งสุดท้าย) ─────────
select site_id,
       count(*) filter (where departed_at is null and arrived_at is not null and deleted_at is null) as in_yard,
       count(*) filter (where departed_at is null and arrived_at is null and deleted_at is null)     as pre_gate_in,
       count(*) filter (where departed_at is not null)                                            as departed
from public.yard_cars
group by site_id
order by site_id;
