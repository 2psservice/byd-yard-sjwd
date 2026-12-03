-- Make the user-list view app_users_public read-only.
-- The app only ever SELECTs from it (src/lib/db.ts), so this changes nothing
-- for any device. Safe to run more than once.
-- How to run: Supabase → SQL Editor → paste → Run.

revoke insert, update, delete, truncate, references, trigger
  on public.app_users_public from anon, authenticated;
grant select on public.app_users_public to anon, authenticated;

-- check: anon and authenticated must show SELECT only
select grantee, string_agg(privilege_type, ',' order by privilege_type) as privileges
from information_schema.role_table_grants
where table_schema = 'public' and table_name = 'app_users_public' and grantee in ('anon', 'authenticated')
group by grantee;
