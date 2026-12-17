-- yard_cars — CUTOVER ส่วนที่ 1: คัดลอกแผนจากตารางพัก (yard_cars_load) เข้า yard_cars + ตรวจยอด
-- ลำดับทั้งหมด: docs/cutover-step3.md · ก่อนรัน: หยุดสแกนแล้ว + scripts/migrate-yard-cars.ts --write จบแล้ว
--
-- รันซ้ำได้ (ล้าง yard_cars แล้วเติมใหม่ทั้งหมด) ตราบใดที่ยังไม่รัน flip — แอปยังไม่อ่าน yard_cars จนกว่าจะ flip
-- หลัง flip ไฟล์นี้จะไม่ยอมรัน (ไม่งั้นงานที่หน้างานเขียนหลังสลับจะหาย)
-- ผลตรวจอยู่ในคำสั่งสุดท้าย: ทุกแถวต้อง ok = true ก่อนไป flip

begin;

-- ── 0) กันรันผิดจังหวะ ─────────────────────────────────────────────────────────────────────
do $$
begin
  if coalesce((select value ->> 'mode' from public.app_config where id = 'cars_mode'), 'tracking') = 'yard_cars' then
    raise exception 'cars_mode = yard_cars แล้ว (flip ไปแล้ว) — ห้ามรันไฟล์นี้ซ้ำ จะลบงานที่เขียนหลังสลับ';
  end if;
  if not exists (select 1 from public.yard_cars_load_run) then
    raise exception 'ยังไม่มีผลจาก scripts/migrate-yard-cars.ts --write (yard_cars_load_run ว่าง)';
  end if;
  if (select records from public.yard_cars_load_run) <> (select count(*) from public.yard_cars_load) then
    raise exception 'yard_cars_load ไม่ครบ (สคริปต์อาจหยุดกลางทาง) — รันสคริปต์ --write ใหม่';
  end if;
  -- ไฟล์ setup ฉบับร่างก่อน 17 ธ.ค. ใส่ yard_cars ใน realtime ไว้ — เอาออกก่อนเติม 75k ระเบียน (flip ใส่คืน)
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'yard_cars') then
    alter publication supabase_realtime drop table public.yard_cars;
  end if;
end $$;

-- ── 1) แทนที่ทั้งตาราง ──────────────────────────────────────────────────────────────────────
-- ปิด trigger สถานะเฉพาะตอนเติม: แผนคำนวณ arrived/departed ครบแล้ว (shuttle ร่วมเป็น Pre Gate-in ทุกยาร์ด candidate
-- แม้ช่องจะเขียนอย่างอื่น) — ถ้าให้ trigger คิดใหม่จากช่อง อาจกลายเป็น "อยู่ในยาร์ด" หลายยาร์ดพร้อมกัน
lock table public.yard_cars in access exclusive mode;
truncate public.yard_cars;
alter table public.yard_cars disable trigger yard_cars_sync_status;
insert into public.yard_cars (site_id, vin, seq, cells, history, car_status, arrived_at, departed_at, updated_at, deleted_at)
select site_id, vin, seq, cells, history, car_status, arrived_at, departed_at, updated_at, null
from public.yard_cars_load;
alter table public.yard_cars enable trigger yard_cars_sync_status;

commit;

-- ── 2) ผลตรวจ (คำสั่งสุดท้าย — SQL Editor แสดงผลเฉพาะคำสั่งนี้) ─────────────────────────────────
with run as (select * from public.yard_cars_load_run),
unassigned as (select jsonb_array_elements_text(report -> 'unassignedVins') as vin from run),
live as (select vin, cells, site, updated_at from public.tracking_rows where deleted_at is null),
-- ตัดสินใจแล้ว 17 ธ.ค. 2569: รถ "BYD Factory" Pre Gate-in ชุดนำเข้า 2 ก.ค. 2569 (233 คัน ไม่เคยเข้าลานไหน) ไม่ย้าย
-- ข้อมูลยังอยู่ใน tracking_rows · คันไหนถูกแก้หลังวันนั้น (มีคนแตะ = อาจมาจริง) หลุดจากกลุ่มนี้ไปนับในข้อ 7
accepted_byd as (
  select l.vin from live l join unassigned u on u.vin = l.vin
  where l.site is null and trim(coalesce(l.cells ->> 'Location yard', '')) = 'BYD Factory'
    and coalesce(nullif(trim(l.cells ->> 'Car Status'), ''), 'Pre Gate-in') = 'Pre Gate-in'
    and l.updated_at < '2026-07-03'
),
stat as (
  -- สถานะแบบเดียวกับ trigger: Total loss (Vin Of Status) ชนะช่อง Car Status
  select y.departed_at, y.arrived_at,
         case when coalesce(y.cells ->> 'Vin Of Status', '') ~* 'total\s*loss' then 'Total loss'
              else coalesce(nullif(trim(y.cells ->> 'Car Status'), ''), nullif(trim(y.car_status), ''), 'Pre Gate-in') end as st
  from public.yard_cars y
),
mism as (
  select st from stat
  where (case when departed_at is not null then 'closed' when arrived_at is not null then 'arrived' else 'pre' end)
     <> (case st when 'Gate-out' then 'closed' when 'Pre Gate-out' then 'closed' when 'Pre Gate-in' then 'pre' else 'arrived' end)
),
load_live as (select distinct on (src_key) src_key, cells from public.yard_cars_load where src = 'live' order by src_key),
checks as (
  -- แผนยังสด: ช่องของแถวสดตอนนี้ = ช่องตอนสคริปต์อ่าน (มีคนยิง/แก้หลังอ่าน = ต้องรันสคริปต์ใหม่)
  select 1 as n, 'แถวที่ถูกแก้หลังสคริปต์อ่าน (ต้องเป็น 0)' as check_name,
         (select count(*) from live l join load_live p on p.src_key = l.vin where (l.cells - '__trips') is distinct from p.cells) as actual,
         0::bigint as expected
  union all
  select 2, 'รถใหม่ที่เพิ่มหลังสคริปต์อ่าน (ต้องเป็น 0)',
         (select count(*) from live l where not exists (select 1 from load_live p where p.src_key = l.vin)
                                        and not exists (select 1 from unassigned u where u.vin = l.vin)), 0
  union all
  select 3, 'รถที่ถูกลบหลังสคริปต์อ่าน (ต้องเป็น 0)',
         (select count(*) from load_live p where not exists (select 1 from live l where l.vin = p.src_key)), 0
  union all
  select 4, 'แถวรอบ (visits) ครบ: ทั้งหมด = ย้าย + ไม่รู้ยาร์ด',
         (select count(*) from public.visits),
         (select count(*) from public.yard_cars_load where src = 'visit') + (select (report ->> 'visitsNoSite')::bigint from run)
  union all
  select 5, 'yard_cars = yard_cars_load',
         (select count(*) from public.yard_cars), (select count(*) from public.yard_cars_load)
  union all
  select 6, 'ระเบียน "อยู่ในยาร์ด" ซ้อนหลายยาร์ด (ต้องเป็น 0)',
         (select count(*) from (select vin from public.yard_cars where arrived_at is not null and departed_at is null and deleted_at is null
                                group by vin having count(*) > 1) x), 0
  union all
  -- รถที่หายาร์ดไม่เจอและยังไม่ออก = จะหายจากทุกยาร์ดหลังสลับ — ต้องแก้ป้ายยาร์ดก่อน (ส่งภาพให้ผู้ดูแลระบบ)
  select 7, 'รถไม่รู้ยาร์ดที่ยังไม่ Gate-out (ต้องเป็น 0)',
         (select count(*) from live l join unassigned u on u.vin = l.vin
          where coalesce(nullif(trim(l.cells ->> 'Car Status'), ''), 'Pre Gate-in') <> 'Gate-out'
            and not exists (select 1 from accepted_byd a where a.vin = l.vin)), 0
  union all
  select 10, 'รถ BYD Factory Pre Gate-in ชุด 2 ก.ค. — ไม่ย้าย (ตัดสินใจ 17 ธ.ค. · ข้อมูล)',
         (select count(*) from accepted_byd), 233
  union all
  -- trigger สถานะ (ปิดไว้ตอนเติม) จะคิดใหม่จากช่อง Car Status ครั้งแรกที่มีคนแก้ระเบียน — ถ้าคิดได้ไม่ตรงกับแผน
  -- ระเบียนจะเปิด/ปิดเองตอนนั้น (เช่น Pre Gate-out ที่เลยรอบตัด 09:30 แผนนับเป็นออกแล้ว แต่ช่องยังเขียน Pre Gate-out)
  select 9, 'ระเบียนที่ trigger จะคิดสถานะต่างจากแผน (ต้องเป็น 0) · ตามสถานะในช่อง',
         (select count(*) from mism), 0
  union all
  select 8, 'รถไม่รู้ยาร์ดที่ Gate-out แล้ว (ไม่ย้าย · ข้อมูล)',
         (select count(*) from live l join unassigned u on u.vin = l.vin
          where coalesce(nullif(trim(l.cells ->> 'Car Status'), ''), 'Pre Gate-in') = 'Gate-out'),
         (select count(*) from live l join unassigned u on u.vin = l.vin
          where coalesce(nullif(trim(l.cells ->> 'Car Status'), ''), 'Pre Gate-in') = 'Gate-out')
),
per_site as (
  select 100 + row_number() over (order by s.name) as n,
         'ยาร์ด ' || s.name || ': In Yard / Pre Gate-in / ออกแล้ว' as check_name,
         c.in_yard, c.pre, c.departed
  from public.sites s
  join (select site_id,
               count(*) filter (where arrived_at is not null and departed_at is null) as in_yard,
               count(*) filter (where arrived_at is null and departed_at is null) as pre,
               count(*) filter (where departed_at is not null) as departed
        from public.yard_cars group by site_id) c on c.site_id = s.id
)
select n, check_name,
       actual::text || case when n = 9 and actual > 0
         then ' (' || (select string_agg(st || ' ' || c, ', ' order by c desc) from (select st, count(*) c from mism group by st) x) || ')' else '' end as actual,
       expected::text as expected, actual = expected as ok from checks
union all
select n, check_name, in_yard || ' / ' || pre || ' / ' || departed, '(เทียบภาพ Yard Plan)', true from per_site
union all
select 999, 'สคริปต์อ่านเมื่อ (เวลาไทย) · remap',
       to_char((select read_at from public.yard_cars_load_run) at time zone 'Asia/Bangkok', 'DD/MM HH24:MI'),
       coalesce((select report ->> 'remap' from public.yard_cars_load_run), '{}'), true
order by n;
