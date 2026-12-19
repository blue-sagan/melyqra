-- Self-service organisation onboarding for Google-authenticated human users.
-- The owner assignment is server-side and derived only from auth.uid().
create schema if not exists private;
alter table public.sites add column if not exists address text;
alter table public.sites add column if not exists operational_details text;
drop function if exists public.setup_initial_account(text,text,text,text,text,text,text,text);
drop function if exists private.setup_initial_account(text,text,text,text,text,text,text,text);
revoke all on schema private from public, anon, authenticated;

create table if not exists public.tenant_members (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner','admin','operator','viewer')),
  status text not null default 'active' check (status in ('active','invited','suspended')),
  created_at timestamptz not null default now(),
  unique (tenant_id, user_id)
);
create index if not exists tenant_members_user_status_idx
  on public.tenant_members(user_id, status);
create unique index if not exists tenant_members_one_active_owner_per_user
  on public.tenant_members(user_id) where role = 'owner' and status = 'active';
alter table public.tenant_members enable row level security;
revoke all on public.tenant_members from anon, authenticated;
grant select on public.tenant_members to authenticated;
drop policy if exists tenant_members_read_self on public.tenant_members;
create policy tenant_members_read_self on public.tenant_members
  for select to authenticated using (user_id = (select auth.uid()));

create table if not exists public.tenant_profiles (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  business_type text not null,
  country text not null,
  contact_name text,
  contact_email text,
  contact_phone text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.tenant_profiles enable row level security;
grant select on public.tenants to authenticated;
drop policy if exists tenants_member_read on public.tenants;
create policy tenants_member_read on public.tenants
  for select to authenticated using (
    exists (
      select 1 from public.tenant_members m
      where m.tenant_id = tenants.id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );
revoke all on public.tenant_profiles from anon, authenticated;
grant select on public.tenant_profiles to authenticated;
drop policy if exists tenant_profiles_member_read on public.tenant_profiles;
create policy tenant_profiles_member_read on public.tenant_profiles
  for select to authenticated using (
    exists (
      select 1 from public.tenant_members m
      where m.tenant_id = tenant_profiles.tenant_id
        and m.user_id = (select auth.uid())
        and m.status = 'active'
    )
  );

create or replace function private.setup_initial_account(
  p_business_name text,
  p_business_type text,
  p_country text,
  p_contact_name text,
  p_contact_email text,
  p_contact_phone text,
  p_site_name text,
  p_site_address text,
  p_operational_details text,
  p_timezone text
) returns table(tenant_id uuid, site_id uuid, created boolean)
language plpgsql security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_user uuid := auth.uid();
  v_tenant uuid;
  v_site uuid;
  v_slug text;
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  perform 1 from auth.users where id = v_user for update;
  if length(trim(coalesce(p_business_name,''))) not between 2 and 120
     or length(trim(coalesce(p_site_name,''))) not between 2 and 120
     or length(trim(coalesce(p_business_type,''))) not between 2 and 80
     or length(trim(coalesce(p_country,''))) not between 2 and 80
     or length(trim(coalesce(p_site_address,''))) not between 3 and 250
     or length(coalesce(p_operational_details,'')) > 2000 then
    raise exception 'Please provide valid organisation and premises details' using errcode = '22023';
  end if;

  select m.tenant_id into v_tenant
  from public.tenant_members m
  where m.user_id = v_user and m.status = 'active' and m.role = 'owner'
  order by m.created_at limit 1;
  if v_tenant is not null then
    select s.id into v_site from public.sites s
      where s.tenant_id = v_tenant order by s.created_at limit 1;
    return query select v_tenant, v_site, false;
    return;
  end if;

  v_slug := trim(both '-' from regexp_replace(lower(trim(p_business_name)), '[^a-z0-9]+', '-', 'g'));
  if v_slug = '' then v_slug := 'organisation'; end if;
  v_slug := left(v_slug, 48) || '-' || substr(replace(gen_random_uuid()::text,'-',''),1,8);

  insert into public.tenants(name, slug, timezone)
    values (trim(p_business_name), v_slug, coalesce(nullif(trim(p_timezone),''),'Africa/Nairobi'))
    returning id into v_tenant;
  insert into public.sites(tenant_id, name, address, operational_details, timezone)
    values (v_tenant, trim(p_site_name), trim(p_site_address), nullif(trim(p_operational_details),''), coalesce(nullif(trim(p_timezone),''),'Africa/Nairobi'))
    returning id into v_site;
  insert into public.tenant_members(tenant_id,user_id,role,status)
    values (v_tenant,v_user,'owner','active');
  insert into public.tenant_profiles(tenant_id,business_type,country,contact_name,contact_email,contact_phone)
    values (v_tenant,trim(p_business_type),trim(p_country),nullif(trim(p_contact_name),''),nullif(trim(p_contact_email),''),nullif(trim(p_contact_phone),''));
  return query select v_tenant, v_site, true;
end;
$$;
revoke all on function private.setup_initial_account(text,text,text,text,text,text,text,text,text,text) from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.setup_initial_account(text,text,text,text,text,text,text,text,text,text) to authenticated;

create or replace function public.setup_initial_account(
  p_business_name text,
  p_business_type text,
  p_country text,
  p_contact_name text,
  p_contact_email text,
  p_contact_phone text,
  p_site_name text,
  p_site_address text,
  p_operational_details text,
  p_timezone text
) returns table(tenant_id uuid, site_id uuid, created boolean)
language sql security invoker
set search_path = pg_catalog, public
as $$
  select * from private.setup_initial_account(
    p_business_name,p_business_type,p_country,p_contact_name,p_contact_email,
    p_contact_phone,p_site_name,p_site_address,p_operational_details,p_timezone
  );
$$;
revoke all on function public.setup_initial_account(text,text,text,text,text,text,text,text,text,text) from public, anon;
grant execute on function public.setup_initial_account(text,text,text,text,text,text,text,text,text,text) to authenticated;

notify pgrst, 'reload schema';
