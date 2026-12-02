-- Security phase 2 · step 1 — add an "authenticated, tenant = sjwd" policy next to the old ones.
--
-- What it does: for every table in schema public that has row level security
-- ON, it adds ONE extra permissive policy for the `authenticated` role.
--   - The policy allows a row only when the JWT says
--     app_metadata.tenant = 'sjwd' (see functions/api/login.ts).
--   - It also grants `authenticated` the same table rights `anon` has today.
--
-- What it does NOT do: it removes nothing. The old "allow all … to anon"
-- policies stay, so every device on the current app works exactly as before.
-- Cutting the old access is a later, separate step (step 5).
--
-- app_users and app_sessions are skipped: they stay locked (phase 1) and are
-- reached only through the sjwd_* functions.
--
-- How to run: Supabase → SQL Editor → paste the whole file → Run.
-- It is safe to run more than once (it drops and re-creates its own policy).

-- ① preview (optional): tables that will get the policy
select c.relname as table_name, c.relrowsecurity as rls_on
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p')
  and c.relname not in ('app_users', 'app_sessions')
order by 1;

-- ② apply
do $$
declare t record; grants text;
begin
  for t in
    select c.relname as name
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relrowsecurity
      and c.relname not in ('app_users', 'app_sessions')
  loop
    execute format('drop policy if exists "p2 authenticated sjwd" on public.%I', t.name);
    execute format($p$
      create policy "p2 authenticated sjwd" on public.%I
        for all to authenticated
        using ((auth.jwt() -> 'app_metadata' ->> 'tenant') = 'sjwd')
        with check ((auth.jwt() -> 'app_metadata' ->> 'tenant') = 'sjwd')
    $p$, t.name);

    -- give authenticated the same table rights anon has now (select/insert/update/delete …)
    select string_agg(privilege_type, ', ') into grants
    from information_schema.role_table_grants
    where table_schema = 'public' and table_name = t.name and grantee = 'anon'
      and privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE');
    if grants is not null then
      execute format('grant %s on public.%I to authenticated', grants, t.name);
    end if;
  end loop;
end $$;

-- ③ check: every RLS table now has the new policy
select tablename, policyname, roles, cmd
from pg_policies
where schemaname = 'public' and policyname = 'p2 authenticated sjwd'
order by 1;

-- Rollback (only if needed — removes just what this file added; the grants are harmless):
-- do $$ declare t record; begin
--   for t in select tablename from pg_policies where schemaname = 'public' and policyname = 'p2 authenticated sjwd' loop
--     execute format('drop policy "p2 authenticated sjwd" on public.%I', t.tablename);
--   end loop; end $$;
