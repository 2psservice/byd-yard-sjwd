-- yard_cars — CUTOVER ส่วนที่ 2: สลับแอปไปใช้ yard_cars (รันเมื่อผลของ supabase-yard-cars-cutover.sql ได้ ok = true ทุกแถว)
-- ลำดับทั้งหมด: docs/cutover-step3.md · ย้อนกลับ: supabase-yard-cars-rollback.sql
--
-- ทำตามลำดับ: (1) ปิดการเขียน tracking_rows / visits · (2) เปิด realtime ของ yard_cars · (3) เปิดสวิตช์ cars_mode
-- หลังรัน: เครื่องที่เปิดแอปอยู่จะเห็นป้ายให้รีเฟรชภายใน ~30 วินาที แล้วโหลดเฉพาะรถของยาร์ดที่เลือก

do $$
begin
  if not exists (select 1 from public.yard_cars limit 1) then
    raise exception 'yard_cars ว่าง — รัน supabase-yard-cars-cutover.sql ก่อน';
  end if;
end $$;

-- ── 1) ปิดการเขียนตารางเดิม ─────────────────────────────────────────────────────────────────
-- เครื่องที่ยังเป็นแอปรุ่นเก่าจะเห็น "บันทึกไม่สำเร็จ" แทนที่จะยิงแล้วหายเงียบ ๆ (ไม่มีใครอ่านตารางเดิมแล้ว)
-- อ่านได้ตามเดิม (รายงาน/สคริปต์เก่า) · rollback เปิดคืน
create or replace function public.tracking_frozen_guard()
returns trigger
language plpgsql
as $$
begin
  raise exception 'ตารางนี้ถูกปิดการแก้ไข: แอปใช้ข้อมูลรถแยกยาร์ด (yard_cars) แล้ว — ปิดแอปแล้วเปิดใหม่ให้เป็นเวอร์ชันล่าสุด'
    using errcode = 'P0001';
end;
$$;

drop trigger if exists tracking_frozen_guard on public.tracking_rows;
create trigger tracking_frozen_guard before insert or update or delete on public.tracking_rows
  for each row execute function public.tracking_frozen_guard();
drop trigger if exists tracking_frozen_guard on public.visits;
create trigger tracking_frozen_guard before insert or update or delete on public.visits
  for each row execute function public.tracking_frozen_guard();

-- ── 2) realtime ของ yard_cars (หลังเติมข้อมูลแล้ว — เติมก้อนใหญ่ตอนอยู่ใน publication = ข้อความ realtime ล้น) ──
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'yard_cars') then
    alter publication supabase_realtime add table public.yard_cars;
  end if;
end $$;

-- ── 3) เปิดสวิตช์ (จดเวลาสลับไว้ — rollback ใช้คัดลอกงานหลังสลับกลับ) ─────────────────────────────
insert into public.app_config (id, value, updated_at)
values ('cars_mode', jsonb_build_object('mode', 'yard_cars', 'flipped_at', now()), now())
on conflict (id) do update set value = excluded.value, updated_at = now();

notify pgrst, 'reload schema';

-- ผลตรวจ (คำสั่งสุดท้าย): switch_mode = yard_cars · tracking_locked = true · visits_locked = true · in_realtime = true
select (select value ->> 'mode' from public.app_config where id = 'cars_mode') as switch_mode,
       exists (select 1 from pg_trigger where tgrelid = 'public.tracking_rows'::regclass and tgname = 'tracking_frozen_guard' and not tgisinternal) as tracking_locked,
       exists (select 1 from pg_trigger where tgrelid = 'public.visits'::regclass and tgname = 'tracking_frozen_guard' and not tgisinternal) as visits_locked,
       exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'yard_cars') as in_realtime,
       (select count(*) from public.yard_cars where departed_at is null and deleted_at is null) as open_records;
