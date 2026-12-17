-- yard_cars — แถวชีตรถ "ต่อยาร์ด ต่อรอบ" แทน tracking_rows (แยกข้อมูลรายยาร์ด ขั้นที่ 3)
-- ดู docs/site-separation-design.md §3.1 และแผน 15 ธ.ค. 2569
--   tracking_rows มี 1 แถวต่อ VIN ทั้งบริษัท → ทุกเครื่องต้องถือ ~70k แถว (ส่วนใหญ่ Gate-out ไปแล้ว)
--   yard_cars เก็บ 1 ระเบียนต่อ (ยาร์ด, VIN, รอบที่) · เครื่องโหลดเฉพาะระเบียน "เปิด" ของยาร์ดที่เลือก
--   ระเบียนเปิด = departed_at ว่าง (Pre Gate-in: arrived_at ว่าง · อยู่ในยาร์ด: arrived_at มีค่า)
--   ระเบียนปิด = departed_at มีค่า เป็นประวัติ ไม่มีใครเขียนทับ
--
-- ไฟล์นี้สร้างตาราง/ฟังก์ชันอย่างเดียว (รันซ้ำได้ ไม่แตะ tracking_rows/visits · แอปยังไม่ใช้จนกว่าจะรัน flip)
-- ลำดับทั้งหมด: docs/cutover-step3.md · ย้ายข้อมูล: scripts/migrate-yard-cars.ts --write → supabase-yard-cars-cutover.sql
-- (กติกาเดียวกับแอป: src/lib/yardCars.ts) → supabase-yard-cars-flip.sql · ย้อนกลับ = supabase-yard-cars-rollback.sql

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
--   Pre Gate-out         → ปิดเหมือนกัน (เวลา = Gate Out Time) — แอปถือเป็น Gate-out หลังรอบตัด 09:30 โดยไม่เขียนช่องใหม่
--   Pre Gate-in / ว่าง    → ยังไม่เข้า: arrived_at = null, departed_at = null
--   อื่น ๆ (In Yard, Preload, สถานี…) → เข้าลานแล้ว: arrived_at = Gate In Time หรือเวลานี้, departed_at = null
-- ช่อง Car Status ว่าง = ใช้ car_status ที่แอปส่งมา (แอปคำนวณสถานะจากช่องอื่นด้วย deriveCarStatus)
create or replace function public.yard_cars_ms(v text) returns timestamptz
language sql immutable as $$
  select case when v ~ '^[0-9]{12,14}$' then to_timestamp(v::bigint / 1000.0) end
$$;

create or replace function public.yard_cars_sync_status() returns trigger
language plpgsql as $$
declare
  -- Total loss (ช่อง Vin Of Status) ชนะช่อง Car Status เหมือน deriveCarStatus ในแอป = รถยังจอดอยู่ (เข้าลานแล้ว)
  st text := case when coalesce(new.cells->>'Vin Of Status', '') ~* 'total\s*loss' then 'Total loss'
                  else coalesce(nullif(trim(new.cells->>'Car Status'), ''), nullif(trim(new.car_status), ''), 'Pre Gate-in') end;
begin
  new.car_status := st;
  if st = 'Gate-out' then
    new.departed_at := coalesce(new.departed_at, public.yard_cars_ms(new.cells->>'Car Status Set At'), now());
    new.arrived_at  := coalesce(new.arrived_at, new.departed_at);
  elsif st = 'Pre Gate-out' then
    -- ยิงออกแล้ว รอรอบตัด 09:30 (แอปอ่านเป็น Gate-out เองหลังรอบตัด ช่องไม่ถูกเขียนใหม่) → ปิดตั้งแต่เวลายิง
    -- ไม่งั้นระเบียนจะเปิดค้างที่ยาร์ดต้นทางตลอดไป และยาร์ดปลายทางยิง Gate-in ไม่ได้ (arrived_elsewhere)
    -- เครื่องของยาร์ดต้นทางยังเห็นรถ (ระเบียนปิดภายใน 48 ชม.) · ยกเลิกกลับเป็น In Yard = เปิดใหม่ตามปกติ
    new.departed_at := coalesce(new.departed_at, public.yard_cars_ms(new.cells->>'Gate Out Time'),
                                public.yard_cars_ms(new.cells->>'Car Status Set At'), now());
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

-- ── 1c) yard_cars_put — ทางเขียนเดียวของแอป (แถวที่ไม่รู้ seq หาระเบียนเป้าหมายให้) ───────────────────
-- แต่ละแถว: {site_id, vin, seq?, cells, history, car_status?, updated_at?, deleted_at?, close_from?, force?, close_only?}
--   มี seq                 → เขียนระเบียนนั้นตรง ๆ (ย้ายยาร์ด/ปิดรอบ แอปรู้เลขรอบ)
--   ไม่มี seq              → ระเบียนเปิดของ (ยาร์ด, VIN) › ถ้าแถวเป็น Gate-out / Pre Gate-out ใช้ระเบียนล่าสุดของยาร์ดนั้น ›
--                            ไม่มีเลย = ระเบียนใหม่ seq = รอบสูงสุดของ VIN + 1
--   close_only (ปิดรอบ)    → ระเบียนที่ปิดแล้วไม่ถูกทับ (คืน seq ตามปกติ = ถือว่าถึงแล้ว)
--   seq ต่ำกว่าระเบียนเปิดของยาร์ดเดียวกัน (สำเนารอบเก่า) และไม่ใช่ Gate-out → ข้าม reason 'stale_round'
--   ระเบียนเปิด seq ใหม่ที่ยาร์ดเดิม → ปิดระเบียนเปิดรอบก่อนของยาร์ดนั้น
--   close_from = ยาร์ดต้นทาง (แอปย้ายรถเอง) → ปิดระเบียนเปิดของยาร์ดนั้นก่อน
--   ระเบียนที่จะ "เข้าลาน" ขณะรถยังอยู่ในลานอื่น (ไม่ใช่ close_from) → ไม่เขียน reason 'arrived_elsewhere'
--                            (ข้อตัดสินใจ 6.4: Gate-in ก่อนต้นทางออก = ปฏิเสธ) · force = แอดมินบังคับ ปิดยาร์ดอื่นให้
--   แถวไม่มี site_id       → ข้าม reason 'no_site'
--   ชน unique ของแถวใด (เครื่องอื่นเขียนแข่ง) → แถวนั้นข้าม reason 'conflict' แถวอื่นในชุดยังเขียนต่อ
-- security invoker: RLS ของตารางใช้ตามปกติ
drop function if exists public.yard_cars_put(jsonb);
create or replace function public.yard_cars_put(rows jsonb)
returns table(site_id text, vin text, seq integer, reason text)
language plpgsql security invoker as $$
declare
  r        jsonb;
  s        text;
  v        text;
  q        integer;
  st       text;
  arriving boolean;
  closing  jsonb := jsonb_build_object('Car Status', 'Gate-out',
                      'Car Status Set At', (extract(epoch from now()) * 1000)::bigint::text);
begin
  for r in select * from jsonb_array_elements(rows) loop
    s := nullif(r->>'site_id', '');
    v := r->>'vin';
    site_id := s; vin := v; seq := null; reason := null;
    if s is null or coalesce(v, '') = '' then
      reason := 'no_site'; return next; continue;
    end if;
    st := case when coalesce(r->'cells'->>'Vin Of Status', '') ~* 'total\s*loss' then 'Total loss'
               else coalesce(nullif(trim(r->'cells'->>'Car Status'), ''), nullif(trim(r->>'car_status'), ''), 'Pre Gate-in') end;
    q := (r->>'seq')::integer;
    if q is null then
      select y.seq into q from public.yard_cars y
       where y.site_id = s and y.vin = v and y.departed_at is null and y.deleted_at is null;
    end if;
    if q is null and st in ('Gate-out', 'Pre Gate-out') then
      select y.seq into q from public.yard_cars y where y.site_id = s and y.vin = v order by y.seq desc limit 1;
    end if;
    if q is null then
      select coalesce(max(y.seq), 0) + 1 into q from public.yard_cars y where y.vin = v;
    end if;

    if coalesce((r->>'close_only')::boolean, false) and exists (
         select 1 from public.yard_cars y where y.site_id = s and y.vin = v and y.seq = q and y.departed_at is not null) then
      seq := q; return next; continue;
    end if;
    if st not in ('Gate-out', 'Pre Gate-out') and exists (select 1 from public.yard_cars y where y.site_id = s and y.vin = v and y.seq > q
                                     and y.departed_at is null and y.deleted_at is null) then
      reason := 'stale_round'; return next; continue;
    end if;

    arriving := st not in ('Gate-out', 'Pre Gate-out', 'Pre Gate-in') and (r->>'deleted_at') is null;
    if arriving and not coalesce((r->>'force')::boolean, false) and exists (
         select 1 from public.yard_cars y where y.vin = v and y.site_id <> s
            and y.site_id is distinct from nullif(r->>'close_from', '')
            and y.arrived_at is not null and y.departed_at is null and y.deleted_at is null) then
      reason := 'arrived_elsewhere'; return next; continue;
    end if;

    begin
      -- ยาร์ดต้นทางที่แอปย้ายรถออกมา (หรือทุกยาร์ดเมื่อแอดมินบังคับ)
      if nullif(r->>'close_from', '') is not null or (arriving and coalesce((r->>'force')::boolean, false)) then
        update public.yard_cars y set cells = y.cells || closing, departed_at = now(), updated_at = now(),
               -- แอดมินบังคับ (6.4): จดประวัติที่ยาร์ดต้นทางด้วยว่าใครบังคับ
               history = case when coalesce((r->>'force')::boolean, false) and nullif(r->>'close_from', '') is null
                 then y.history || jsonb_build_array(jsonb_build_object(
                        'at', (extract(epoch from now()) * 1000)::bigint, 'by', coalesce(nullif(r->>'forced_by', ''), 'admin') || ' · บังคับรับเข้า',
                        'field', 'Car Status', 'from', coalesce(y.cells->>'Car Status', ''), 'to', 'Gate-out',
                        'note', 'บังคับรับเข้า ' || s || ' ก่อนต้นทางออก'))
                 else y.history end
         where y.vin = v and y.site_id <> s
           and (y.site_id = nullif(r->>'close_from', '') or coalesce((r->>'force')::boolean, false))
           and y.departed_at is null and y.deleted_at is null;
      end if;
      -- รอบใหม่ที่ยาร์ดเดิม: ปิดระเบียนเปิดรอบก่อนของยาร์ดนี้
      if st not in ('Gate-out', 'Pre Gate-out') and (r->>'deleted_at') is null then
        update public.yard_cars y set cells = y.cells || closing, departed_at = now(), updated_at = now()
         where y.site_id = s and y.vin = v and y.seq < q and y.departed_at is null and y.deleted_at is null;
      end if;

      insert into public.yard_cars as y (site_id, vin, seq, cells, history, car_status, updated_at, deleted_at)
      values (s, v, q,
              coalesce(r->'cells', '{}'::jsonb), coalesce(r->'history', '[]'::jsonb), st,
              coalesce((r->>'updated_at')::timestamptz, now()), (r->>'deleted_at')::timestamptz)
      on conflict on constraint yard_cars_pkey do update
         set cells = excluded.cells, history = excluded.history, car_status = excluded.car_status,
             updated_at = excluded.updated_at, deleted_at = excluded.deleted_at;
      seq := q;
    exception when unique_violation then
      reason := 'conflict';
    end;
    return next;
  end loop;
end $$;
grant execute on function public.yard_cars_put(jsonb) to anon, authenticated;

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

-- ── 3) realtime: ยังไม่เปิดที่นี่ — เปิดใน supabase-yard-cars-flip.sql หลังเติมข้อมูลแล้ว
-- (เติม 75k ระเบียนลงตารางที่อยู่ใน publication = ข้อความ realtime ก้อนใหญ่ เหมือนเหตุโควตา 15 ธ.ค.)

-- ── 3b) ตารางพักข้อมูลย้าย (yard_cars_load) — scripts/migrate-yard-cars.ts --write เติม แล้ว
-- supabase-yard-cars-cutover.sql ตรวจและคัดลอกเข้า yard_cars ในธุรกรรมเดียว · ลบทิ้งใน flip
-- RLS เปิดแต่ไม่มี policy = anon/authenticated อ่านเขียนไม่ได้ (เขียนได้เฉพาะ service role ที่แอดมินตั้งในเครื่องตัวเอง)
create table if not exists public.yard_cars_load (
  src          text not null,                 -- live / visit / trip
  src_key      text not null,
  site_id      text not null,
  vin          text not null,
  seq          integer not null,
  cells        jsonb not null default '{}',
  history      jsonb not null default '[]',
  car_status   text,
  arrived_at   timestamptz,
  departed_at  timestamptz,
  updated_at   timestamptz not null,
  primary key (site_id, vin, seq)
);
alter table public.yard_cars_load enable row level security;
-- ข้อมูลการรันโหลดครั้งล่าสุด (สคริปต์เขียนตอนจบ): เวลาเริ่มอ่าน · จำนวนระเบียน · ยอดรายงาน
create table if not exists public.yard_cars_load_run (
  id           integer primary key default 1 check (id = 1),
  read_at      timestamptz not null,          -- เวลาที่สคริปต์เริ่มอ่าน tracking_rows (แถวที่แก้หลังนี้ = แผนเก่า)
  records      integer not null,
  report       jsonb not null,
  finished_at  timestamptz not null default now()
);
alter table public.yard_cars_load_run enable row level security;

-- ── 4) ตรวจ (อ่านอย่างเดียว) — คำสั่งสุดท้ายของไฟล์ (SQL Editor แสดงผลเฉพาะคำสั่งสุดท้าย) ─────────
select site_id,
       count(*) filter (where departed_at is null and arrived_at is not null and deleted_at is null) as in_yard,
       count(*) filter (where departed_at is null and arrived_at is null and deleted_at is null)     as pre_gate_in,
       count(*) filter (where departed_at is not null)                                            as departed
from public.yard_cars
group by site_id
order by site_id;
