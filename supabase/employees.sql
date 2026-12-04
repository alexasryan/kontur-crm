-- Apply after pages-auth.sql. Adds employee roles without replacing existing
-- email, workspace or Auth user bindings.
begin;
alter table public.kontur_crm_pages_access
  add column if not exists role text not null default 'employee' check (role in ('admin','employee')),
  add column if not exists active boolean not null default true,
  add column if not exists name text not null default '';
-- The explicitly approved workspace owner remains the administrator.
update public.kontur_crm_pages_access
  set role='admin', active=true
  where workspace_id in (select workspace_id from public.kontur_crm_bridge where id='kontur-sites')
    and (select count(*) from public.kontur_crm_pages_access as members where members.workspace_id=kontur_crm_pages_access.workspace_id)=1;
alter table public.kontur_crm_pages_access enable row level security;
revoke all on public.kontur_crm_pages_access from public, anon, authenticated;
grant select, insert, update, delete on public.kontur_crm_pages_access to service_role;
commit;
