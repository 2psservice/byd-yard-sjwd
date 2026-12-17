-- ซ้อมแอปโหมด yard_cars บนฐานจริง (docs/cutover-step3.md "ซ้อมแอปบนฐานจริง") — นอกเวลางาน
-- ต้องรันหลัง "ซ้อมใหญ่" (--write + supabase-yard-cars-cutover.sql) แล้วเท่านั้น: yard_cars ต้องมีข้อมูล
-- ไม่เปิดสวิตช์ cars_mode · ไม่ล็อก tracking_rows/visits — เครื่องหน้างานไม่รู้เรื่อง
-- รันส่วน A ก่อนซ้อม · ส่วน B หลังซ้อมเสร็จ (ห้ามลืม — ไม่งั้น realtime ส่ง yard_cars ให้ใครก็ตามที่ฟัง)

-- ═══ A. ก่อนซ้อม: เปิด realtime ของ yard_cars ═══
do $$
begin
  if (select count(*) from public.yard_cars) = 0 then
    raise exception 'yard_cars ว่าง — รันซ้อมใหญ่ (--write + cutover.sql) ก่อน';
  end if;
  if (select value->>'mode' from public.app_config where id = 'cars_mode') = 'yard_cars' then
    raise exception 'cars_mode = yard_cars อยู่แล้ว — นี่ไม่ใช่การซ้อม';
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'yard_cars') then
    alter publication supabase_realtime add table public.yard_cars;
  end if;
end $$;
select (select count(*) from public.yard_cars) as yard_cars_rows,
       exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'yard_cars') as in_realtime,
       coalesce((select value->>'mode' from public.app_config where id = 'cars_mode'), 'tracking') as cars_mode;

-- ═══ B. หลังซ้อม: ปิด realtime ของ yard_cars (คืนสภาพ) ═══
-- do $$
-- begin
--   if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'yard_cars') then
--     alter publication supabase_realtime drop table public.yard_cars;
--   end if;
-- end $$;
-- select exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'yard_cars') as in_realtime;  -- ต้อง false
