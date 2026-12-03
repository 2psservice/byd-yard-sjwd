-- Security phase 2 · step 1 — add an "authenticated, tenant = sjwd" policy next to the old ones.
--
-- What it does: for every table in schema public that has row level security
-- ON, it adds ONE extra permissive policy for the `authenticated` role.
--   - The policy allows a row only when the JWT says
--     app_metadata.tenant = 'sjwd' (see functions/api/login.ts).
--   (authenticated already has the table grants — see the 2 Dec inventory.)
--
-- What it does NOT do: it removes nothing. The old "allow all … to anon"
-- policies stay, so every device on the current app works exactly as before.
-- Cutting the old access is a later, separate step (step 5).
--
-- app_users and app_sessions are skipped: they stay locked (phase 1) and are
-- reached only through the sjwd_* functions. ops_queues_archive is skipped too
-- (closed to everyone today). The two log tables keep their limited commands.
--
-- How to run: Supabase → SQL Editor → paste the whole file → Run.
-- It is safe to run more than once (it drops and re-creates its own policy).

-- ① preview (optional): tables that will get the policy
select c.relname as table_name, c.relrowsecurity as rls_on
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p')
  and c.relname not in ('app_users', 'app_sessions', 'ops_queues_archive')
order by 1;

-- ② apply
-- Each table gets the same commands it allows today (from the 2 Dec inventory):
--   - the two log tables stay append/read-only;
--   - ops_queues_archive has no policy today (no one can read it) and stays closed.
do $$
declare t record; grants text; cmds text[];
begin
  for t in
    select c.relname as name
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relrowsecurity
      and c.relname not in ('app_users', 'app_sessions', 'ops_queues_archive')
  loop
    cmds := case t.name
      when 'client_build_log' then array['select', 'insert']
      when 'unit_guard_log'   then array['select']
      else array['all'] end;
    execute format('drop policy if exists "p2 authenticated sjwd" on public.%I', t.name);
    execute format('drop policy if exists "p2 authenticated sjwd insert" on public.%I', t.name);
    if cmds = array['all'] then
      execute format($p$
        create policy "p2 authenticated sjwd" on public.%I
          for all to authenticated
          using ((auth.jwt() -> 'app_metadata' ->> 'tenant') = 'sjwd')
          with check ((auth.jwt() -> 'app_metadata' ->> 'tenant') = 'sjwd')
      $p$, t.name);
    else
      execute format($p$
        create policy "p2 authenticated sjwd" on public.%I
          for select to authenticated
          using ((auth.jwt() -> 'app_metadata' ->> 'tenant') = 'sjwd')
      $p$, t.name);
      if 'insert' = any(cmds) then
        execute format($p$
          create policy "p2 authenticated sjwd insert" on public.%I
            for insert to authenticated
            with check ((auth.jwt() -> 'app_metadata' ->> 'tenant') = 'sjwd')
        $p$, t.name);
      end if;
    end if;
  end loop;
end $$;

-- ③ check: every RLS table now has the new policy
select tablename, policyname, roles, cmd
from pg_policies
where schemaname = 'public' and policyname like 'p2 authenticated sjwd%'
order by 1;

-- Rollback (only if needed — removes just what this file added):
-- do $$ declare t record; begin
--   for t in select tablename, policyname from pg_policies where schemaname = 'public' and policyname like 'p2 authenticated sjwd%' loop
--     execute format('drop policy %I on public.%I', t.policyname, t.tablename);
--   end loop; end $$;
