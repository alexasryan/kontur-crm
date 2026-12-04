-- Run after schema.sql. Add only the explicitly approved owner's email and
-- workspace mapping through a trusted administrator; no public signup grants.
begin;
create table if not exists public.kontur_crm_pages_access (
  email text primary key check (email=lower(trim(email)) and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  workspace_id uuid not null,
  auth_user_id uuid unique references auth.users(id) on delete set null
);
create index if not exists kontur_crm_pages_access_workspace on public.kontur_crm_pages_access(workspace_id);
alter table public.kontur_crm_pages_access enable row level security;
revoke all on public.kontur_crm_pages_access from public, anon, authenticated;
grant select, insert, update, delete on public.kontur_crm_pages_access to service_role;
-- No RLS policies for anonymous or signed-in clients. The Edge Function checks
-- both the verified Supabase Auth user ID AND email before selecting workspace.
commit;
