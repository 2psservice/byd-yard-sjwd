-- yard_cars — ROLLBACK: กลับไปใช้ tracking_rows / visits
-- รันเมื่อเจอปัญหาหลัง flip แล้วให้ทุกเครื่องรีเฟรชแอป (เครื่องที่เปิดอยู่เห็นป้ายเองภายใน ~30 วินาที)
--
-- งานที่หน้างานทำหลังสลับ (ยิงเข้า/ออก/ย้ายช่อง/สถานี) คัดลอกกลับให้ (ส่วนที่ 2):
--   รถแต่ละคันที่มีระเบียนแก้หลังเวลาสลับ → แถว tracking_rows ได้ช่องของ "ระเบียนปัจจุบัน" (อยู่ในยาร์ด > Pre Gate-in > ปิดล่าสุด)
--   + ประวัติหลังสลับต่อท้าย · ก้อนรอบเก่า (__trips) ของแถวเดิมคงไว้
--   ข้อจำกัด: รอบที่ปิดหลังสลับ (รถออกจาก A แล้วเข้า B) ไม่กลายเป็นแถว visits — แถว tracking_rows เป็นของ B ตามจริง
-- yard_cars ไม่ถูกลบ (สลับกลับมาใหม่ได้ด้วยการรัน cutover ใหม่ทั้งชุด)

begin;

-- 1) เปิดให้เขียนตารางเดิมได้อีก
drop trigger if exists tracking_frozen_guard on public.tracking_rows;
drop trigger if exists tracking_frozen_guard on public.visits;

-- 2) คัดลอกงานหลังสลับกลับ tracking_rows
with flip as (
  select coalesce((value ->> 'flipped_at')::timestamptz, now()) as at
  from public.app_config where id = 'cars_mode' and value ->> 'mode' = 'yard_cars'
),
cur as (
  select distinct on (y.vin) y.*
  from public.yard_cars y, flip
  where y.deleted_at is null
    and y.vin in (select vin from public.yard_cars, flip f2 where updated_at >= f2.at)
  order by y.vin,
           (y.arrived_at is not null and y.departed_at is null) desc,
           (y.departed_at is null) desc,
           y.seq desc, y.updated_at desc
),
newh as (
  select c.vin, coalesce(jsonb_agg(e order by (e ->> 'at')::bigint) filter (where e is not null), '[]'::jsonb) as h
  from cur c cross join flip
  left join lateral jsonb_array_elements(c.history) e
    on (e ->> 'at') ~ '^[0-9]+$' and (e ->> 'at')::bigint >= (extract(epoch from flip.at) * 1000)::bigint
  group by c.vin
),
upd as (
  update public.tracking_rows t
  set cells = c.cells || coalesce(jsonb_build_object('__trips', t.cells -> '__trips'), '{}'::jsonb),
      site = c.site_id,
      history = coalesce(t.history, '[]'::jsonb) || n.h,
      updated_at = now(),
      deleted_at = null
  from cur c join newh n on n.vin = c.vin
  where t.vin = c.vin
  returning t.vin
)
insert into public.tracking_rows (vin, cells, history, site, updated_at)
select c.vin, c.cells, c.history, c.site_id, now()
from cur c
where not exists (select 1 from upd u where u.vin = c.vin)
  and not exists (select 1 from public.tracking_rows t where t.vin = c.vin);

-- 3) ปิด realtime ของ yard_cars + ปิดสวิตช์
do $$
begin
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'yard_cars') then
    alter publication supabase_realtime drop table public.yard_cars;
  end if;
end $$;

insert into public.app_config (id, value, updated_at)
values ('cars_mode', jsonb_build_object('mode', 'tracking', 'rolled_back_at', now()), now())
on conflict (id) do update set value = excluded.value, updated_at = now();

commit;

notify pgrst, 'reload schema';

-- ผลตรวจ (คำสั่งสุดท้าย): switch_mode = tracking · tracking_locked = false · visits_locked = false · in_realtime = false
select (select value ->> 'mode' from public.app_config where id = 'cars_mode') as switch_mode,
       exists (select 1 from pg_trigger where tgrelid = 'public.tracking_rows'::regclass and tgname = 'tracking_frozen_guard' and not tgisinternal) as tracking_locked,
       exists (select 1 from pg_trigger where tgrelid = 'public.visits'::regclass and tgname = 'tracking_frozen_guard' and not tgisinternal) as visits_locked,
       exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'yard_cars') as in_realtime;
