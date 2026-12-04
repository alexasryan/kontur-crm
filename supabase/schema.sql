-- Kontur CRM: isolated schema additions. No demo records or user credentials.
-- Apply in the selected Supabase project as its database owner.
begin;

create table if not exists public.kontur_crm_bridge (
  id text primary key,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  workspace_id uuid not null
);
create table if not exists public.kontur_crm_leads (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  body jsonb not null check (jsonb_typeof(body) = 'object')
);
create table if not exists public.kontur_crm_tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  body jsonb not null check (jsonb_typeof(body) = 'object')
);
create table if not exists public.kontur_crm_integrations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  provider text not null check (provider in ('telegram','whatsapp','avito','vk','instagram','tiktok','custom')),
  secret text not null,
  updated_at timestamptz not null default now(),
  unique (workspace_id, provider)
);
create table if not exists public.kontur_crm_events (
  integration_id uuid not null references public.kontur_crm_integrations(id) on delete cascade,
  event_id text not null,
  primary key (integration_id, event_id)
);
create index if not exists kontur_crm_leads_workspace on public.kontur_crm_leads(workspace_id, id);
create index if not exists kontur_crm_leads_contact on public.kontur_crm_leads(workspace_id, (body->>'source'), (body->>'externalContactId'));
create index if not exists kontur_crm_tasks_workspace on public.kontur_crm_tasks(workspace_id, id);

alter table public.kontur_crm_bridge enable row level security;
alter table public.kontur_crm_leads enable row level security;
alter table public.kontur_crm_tasks enable row level security;
alter table public.kontur_crm_integrations enable row level security;
alter table public.kontur_crm_events enable row level security;
revoke all on public.kontur_crm_bridge, public.kontur_crm_leads, public.kontur_crm_tasks, public.kontur_crm_integrations, public.kontur_crm_events from public, anon, authenticated;
grant select, insert, update, delete on public.kontur_crm_bridge, public.kontur_crm_leads, public.kontur_crm_tasks, public.kontur_crm_integrations, public.kontur_crm_events to service_role;
-- No anon/authenticated policies: the Edge Function alone accesses these tables.

-- Atomically claim a provider event and merge its message into the contact lead.
-- The unique event key rolls back together with a failed lead write.
create or replace function public.kontur_crm_ingest(p_integration_id uuid, p_event_id text, p_lead jsonb)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  integration public.kontur_crm_integrations%rowtype;
  previous public.kontur_crm_leads%rowtype;
  contact text := coalesce(p_lead->>'externalContactId','');
  lead_uuid uuid;
  merged jsonb;
begin
  select * into integration from public.kontur_crm_integrations where id=p_integration_id;
  if not found then raise exception 'Integration not found' using errcode='P0002'; end if;
  if p_event_id is null or length(p_event_id)=0 or length(p_event_id)>256 then raise exception 'Invalid event id' using errcode='22023'; end if;
  -- Same contact is serialized; same event is also serialized with or without contact.
  perform pg_advisory_xact_lock(hashtextextended(p_integration_id::text || ':event:' || p_event_id, 0));
  if exists(select 1 from public.kontur_crm_events where integration_id=p_integration_id and event_id=p_event_id) then return jsonb_build_object('duplicate',true); end if;
  if contact<>'' then
    perform pg_advisory_xact_lock(hashtextextended(p_integration_id::text || ':contact:' || contact, 0));
    select * into previous from public.kontur_crm_leads
      where workspace_id=integration.workspace_id and body->>'source'=integration.provider and body->>'externalContactId'=contact
      limit 1 for update;
  end if;
  if previous.id is not null then
    lead_uuid := previous.id;
    merged := previous.body || jsonb_build_object('notes',right(concat_ws(E'\n',nullif(previous.body->>'notes',''),nullif(coalesce(p_lead->>'notes',p_lead->>'title'),'')),10000),'updatedAt',to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
    update public.kontur_crm_leads set body=merged where id=lead_uuid and workspace_id=integration.workspace_id;
  else
    lead_uuid := gen_random_uuid();
    merged := p_lead || jsonb_build_object('id',lead_uuid,'source',integration.provider);
    insert into public.kontur_crm_leads(id,workspace_id,body) values (lead_uuid,integration.workspace_id,merged);
  end if;
  insert into public.kontur_crm_events(integration_id,event_id) values(p_integration_id,p_event_id);
  return jsonb_build_object('leadId',lead_uuid,'updated',previous.id is not null);
end;
$$;

-- Merge only changed fields while holding a row lock; incoming messages cannot
-- overwrite a concurrent stage edit, and a stage edit cannot discard new notes.
create or replace function public.kontur_crm_patch(p_workspace_id uuid, p_collection text, p_id uuid, p_patch jsonb)
returns jsonb language plpgsql security invoker set search_path = public, pg_temp as $$
declare result jsonb;
begin
  if p_collection='leads' then
    update public.kontur_crm_leads set body=body || (p_patch-'id'-'createdAt') where workspace_id=p_workspace_id and id=p_id returning body into result;
  elsif p_collection='tasks' then
    update public.kontur_crm_tasks set body=body || (p_patch-'id'-'createdAt') where workspace_id=p_workspace_id and id=p_id returning body into result;
  else raise exception 'Invalid collection' using errcode='22023'; end if;
  return result;
end;
$$;

create or replace function public.kontur_crm_append_note(p_workspace_id uuid, p_lead_id uuid, p_note text)
returns boolean language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  update public.kontur_crm_leads set body=body || jsonb_build_object('notes',right(concat_ws(E'\n',nullif(body->>'notes',''),p_note),10000),'updatedAt',to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    where workspace_id=p_workspace_id and id=p_lead_id;
  return found;
end;
$$;

create or replace function public.kontur_crm_delete(p_workspace_id uuid, p_collection text, p_id uuid)
returns boolean language plpgsql security invoker set search_path = public, pg_temp as $$
declare removed boolean;
begin
  if p_collection='leads' then
    delete from public.kontur_crm_leads where workspace_id=p_workspace_id and id=p_id;
    removed := found;
    if removed then
      update public.kontur_crm_tasks set body=body || jsonb_build_object('leadId','') where workspace_id=p_workspace_id and body->>'leadId'=p_id::text;
    end if;
  elsif p_collection='tasks' then
    delete from public.kontur_crm_tasks where workspace_id=p_workspace_id and id=p_id;
    removed := found;
  else raise exception 'Invalid collection' using errcode='22023'; end if;
  return removed;
end;
$$;

revoke all on function public.kontur_crm_ingest(uuid,text,jsonb), public.kontur_crm_patch(uuid,text,uuid,jsonb), public.kontur_crm_append_note(uuid,uuid,text), public.kontur_crm_delete(uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.kontur_crm_ingest(uuid,text,jsonb), public.kontur_crm_patch(uuid,text,uuid,jsonb), public.kontur_crm_append_note(uuid,uuid,text), public.kontur_crm_delete(uuid,text,uuid) to service_role;
commit;
