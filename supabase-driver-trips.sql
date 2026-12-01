-- driver_trips — เที่ยวขับของ Driver (เริ่มขับ → จอด): ใครขับ · จากไหนไปไหน · เวลา · ระยะทาง · ความเร็ว · เส้นทาง GPS
-- (01/12) เดิมเก็บแค่ในมือถือเครื่องที่ขับ หน้าคอม/เครื่องอื่นเห็นเป็น 0 เที่ยว
-- รันครั้งเดียวใน Supabase Dashboard → SQL Editor → Run · สร้างตารางใหม่อย่างเดียว ไม่แตะข้อมูลเดิม
-- ไม่ได้เพิ่มเข้า Realtime (ไม่กินโควตา Realtime Messages) — แอปดึงเมื่อเปิดดูรถคันนั้น

create table if not exists public.driver_trips (
  id          text primary key,
  vin         text not null,
  site_id     text,
  driver      text,
  from_label  text,
  to_label    text,
  started_at  timestamptz not null,
  ended_at    timestamptz,
  distance_m  integer,
  avg_kmh     integer,
  max_kmh     integer,
  sim         boolean default false,
  path        jsonb not null default '[]',   -- จุด GPS (ย่อเหลือไม่เกิน 200 จุด)
  created_at  timestamptz default now()
);

create index if not exists driver_trips_vin_idx on public.driver_trips (vin, started_at);
create index if not exists driver_trips_site_idx on public.driver_trips (site_id, started_at);

alter table public.driver_trips enable row level security;

drop policy if exists "allow all driver_trips" on public.driver_trips;
create policy "allow all driver_trips" on public.driver_trips
  for all to anon, authenticated using (true) with check (true);
