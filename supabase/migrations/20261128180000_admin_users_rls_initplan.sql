-- Avoid per-row auth.uid() evaluation in the admin self-read policy.
-- This preserves the exact row-level access rule while allowing PostgreSQL to
-- evaluate the stable auth value once per statement.

drop policy if exists admin_users_self on public.admin_users;
create policy admin_users_self
  on public.admin_users
  for select
  to authenticated
  using ((select auth.uid()) = id);
