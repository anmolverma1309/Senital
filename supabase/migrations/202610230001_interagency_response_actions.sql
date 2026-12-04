-- Prototype agency labels for the shared pre-crisis response-action pilot.
-- These records do not represent integrations with government systems.

create table public.response_agencies (
  id uuid primary key,
  code text not null unique,
  name text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint response_agencies_code_check
    check (code in ('state_eoc', 'grid_ops', 'weather_forecasting'))
);

insert into public.response_agencies (id, code, name)
values
  ('a3100000-0000-4000-8000-000000000001', 'state_eoc', 'State Emergency Operations'),
  ('a3100000-0000-4000-8000-000000000002', 'grid_ops', 'Power-Grid Operations'),
  ('a3100000-0000-4000-8000-000000000003', 'weather_forecasting', 'Weather and Forecasting')
on conflict (code) do update
set name = excluded.name, active = true;

create table public.response_agency_memberships (
  agency_id uuid not null references public.response_agencies(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  display_name text not null check (length(btrim(display_name)) between 1 and 120),
  agency_role text not null check (agency_role in ('operator', 'lead')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (agency_id, user_id)
);

create table public.pre_crisis_response_actions (
  id uuid primary key default gen_random_uuid(),
  alert_id uuid not null references public.pre_crisis_alerts(id) on delete restrict,
  title text not null check (length(btrim(title)) between 1 and 160),
  description text not null default '' check (length(description) <= 4000),
  assigned_agency_id uuid not null references public.response_agencies(id) on delete restrict,
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  status text not null default 'open'
    check (status in ('open', 'in_progress', 'blocked', 'completed', 'cancelled')),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_by uuid not null references auth.users(id) on delete restrict,
  updated_at timestamptz not null default now(),
  acknowledged_by uuid references auth.users(id) on delete restrict,
  acknowledged_at timestamptz,
  constraint pre_crisis_response_actions_ack_pair_check
    check ((acknowledged_by is null) = (acknowledged_at is null))
);

create index pre_crisis_response_actions_alert_created_idx
  on public.pre_crisis_response_actions (alert_id, created_at, id);
create index response_agency_memberships_user_active_idx
  on public.response_agency_memberships (user_id, active, agency_id);

create or replace function public.is_active_pilot_response_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.response_agency_memberships as m
    join public.response_agencies as a on a.id = m.agency_id
    where m.user_id = (select auth.uid())
      and m.active
      and a.active
      and a.code in ('state_eoc', 'grid_ops', 'weather_forecasting')
  );
$function$;

create or replace function public.is_active_pilot_response_member_of(p_agency_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.response_agency_memberships as m
    join public.response_agencies as a on a.id = m.agency_id
    where m.user_id = (select auth.uid())
      and m.agency_id = p_agency_id
      and m.active
      and a.active
      and a.code in ('state_eoc', 'grid_ops', 'weather_forecasting')
  );
$function$;

create or replace function public.is_active_pilot_response_lead_of(p_agency_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.response_agency_memberships as m
    join public.response_agencies as a on a.id = m.agency_id
    where m.user_id = (select auth.uid())
      and m.agency_id = p_agency_id
      and m.agency_role = 'lead'
      and m.active
      and a.active
      and a.code in ('state_eoc', 'grid_ops', 'weather_forecasting')
  );
$function$;

create or replace function public.stamp_pre_crisis_response_action()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := (select auth.uid());
begin
  if v_actor is null then
    raise exception using errcode = '42501', message = 'An authenticated user is required.';
  end if;

  if not exists (
    select 1
    from public.response_agency_memberships as m
    join public.response_agencies as a on a.id = m.agency_id
    where m.user_id = v_actor
      and m.agency_id = new.assigned_agency_id
      and m.active
      and a.active
      and a.code in ('state_eoc', 'grid_ops', 'weather_forecasting')
  ) then
    raise exception using errcode = '42501', message = 'The assigned agency membership is not active.';
  end if;

  if not exists (
    select 1
    from public.response_agency_memberships as owner_membership
    join public.response_agencies as owner_agency on owner_agency.id = owner_membership.agency_id
    where owner_membership.user_id = new.owner_user_id
      and owner_membership.agency_id = new.assigned_agency_id
      and owner_membership.active
      and owner_agency.active
      and owner_agency.code in ('state_eoc', 'grid_ops', 'weather_forecasting')
  ) then
    raise exception using errcode = '23514', message = 'The owner must be an active member of the assigned agency.';
  end if;

  if tg_op = 'INSERT' then
    new.created_by := v_actor;
    new.created_at := pg_catalog.now();
    new.updated_by := v_actor;
    new.updated_at := pg_catalog.now();
    new.acknowledged_by := null;
    new.acknowledged_at := null;
    return new;
  end if;

  if new.id is distinct from old.id
    or new.alert_id is distinct from old.alert_id
    or new.assigned_agency_id is distinct from old.assigned_agency_id
    or new.created_by is distinct from old.created_by
    or new.created_at is distinct from old.created_at then
    raise exception using errcode = '42501', message = 'Action identity, alert, agency, and creator are immutable.';
  end if;

  if new.acknowledged_by is distinct from old.acknowledged_by
    or new.acknowledged_at is distinct from old.acknowledged_at then
    if old.acknowledged_by is not null or old.acknowledged_at is not null then
      raise exception using errcode = '42501', message = 'Acknowledgement attribution is immutable.';
    end if;
    if new.acknowledged_by is null or new.acknowledged_at is null then
      raise exception using errcode = '23514', message = 'Acknowledgement identity and time must be set together.';
    end if;
    if v_actor is distinct from old.owner_user_id
      and not public.is_active_pilot_response_lead_of(old.assigned_agency_id) then
      raise exception using errcode = '42501', message = 'Only the assigned owner or an agency lead may acknowledge this action.';
    end if;
    new.acknowledged_by := v_actor;
    new.acknowledged_at := pg_catalog.now();
  end if;

  new.updated_by := v_actor;
  new.updated_at := pg_catalog.now();
  return new;
end;
$function$;

create trigger pre_crisis_response_action_stamp
before insert or update on public.pre_crisis_response_actions
for each row execute function public.stamp_pre_crisis_response_action();

create or replace function public.acknowledge_pre_crisis_response_action(p_action_id uuid)
returns setof public.pre_crisis_response_actions
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_action public.pre_crisis_response_actions%rowtype;
begin
  select * into v_action
  from public.pre_crisis_response_actions as action
  where action.id = p_action_id;

  if not found then
    raise exception using errcode = 'P0002', message = 'Response action not found.';
  end if;

  if v_action.owner_user_id is distinct from (select auth.uid())
    and not public.is_active_pilot_response_lead_of(v_action.assigned_agency_id) then
    raise exception using errcode = '42501', message = 'Only the assigned owner or an agency lead may acknowledge this action.';
  end if;

  if v_action.acknowledged_at is null then
    update public.pre_crisis_response_actions as action
      set acknowledged_by = (select auth.uid()), acknowledged_at = pg_catalog.now()
      where action.id = p_action_id
      returning * into v_action;
  end if;

  return next v_action;
end;
$function$;

revoke all on function public.is_active_pilot_response_member() from public, anon;
revoke all on function public.is_active_pilot_response_member_of(uuid) from public, anon;
revoke all on function public.is_active_pilot_response_lead_of(uuid) from public, anon;
revoke all on function public.stamp_pre_crisis_response_action() from public, anon, authenticated;
revoke all on function public.acknowledge_pre_crisis_response_action(uuid) from public, anon;
grant execute on function public.is_active_pilot_response_member() to authenticated;
grant execute on function public.is_active_pilot_response_member_of(uuid) to authenticated;
grant execute on function public.is_active_pilot_response_lead_of(uuid) to authenticated;
grant execute on function public.acknowledge_pre_crisis_response_action(uuid) to authenticated;

alter table public.response_agencies enable row level security;
alter table public.response_agency_memberships enable row level security;
alter table public.pre_crisis_response_actions enable row level security;

revoke all on public.response_agencies from anon, authenticated;
revoke all on public.response_agency_memberships from anon, authenticated;
revoke all on public.pre_crisis_response_actions from anon, authenticated;
grant select on public.response_agencies to authenticated;
grant select on public.response_agency_memberships to authenticated;
grant select, insert, update on public.pre_crisis_response_actions to authenticated;

create policy response_agencies_read_active_pilot
on public.response_agencies for select to authenticated
using (active and public.is_active_pilot_response_member());

create policy response_agency_memberships_read_active_pilot
on public.response_agency_memberships for select to authenticated
using (active and public.is_active_pilot_response_member());

create policy pre_crisis_response_actions_read_shared_pilot
on public.pre_crisis_response_actions for select to authenticated
using (public.is_active_pilot_response_member());

create policy pre_crisis_response_actions_create_assigned_agency
on public.pre_crisis_response_actions for insert to authenticated
with check (public.is_active_pilot_response_member_of(assigned_agency_id));

create policy pre_crisis_response_actions_update_assigned_agency
on public.pre_crisis_response_actions for update to authenticated
using (public.is_active_pilot_response_member_of(assigned_agency_id))
with check (public.is_active_pilot_response_member_of(assigned_agency_id));
