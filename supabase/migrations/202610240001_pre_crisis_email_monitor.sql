-- Durable edge-triggered pre-crisis email notifications.
-- Prerequisites: public.pre_crisis_alerts and Supabase's standard service_role must exist.
-- The application calls these functions only after Supabase Auth/operator verification.
-- Supabase service_role is privileged and bypasses RLS; RLS does not authenticate Clerk/Supabase users here.

create table public.pre_crisis_email_monitor_state (
  singleton boolean primary key default true check (singleton),
  above_threshold boolean not null default false,
  active_event_key text,
  updated_at timestamptz not null default now(),
  check (above_threshold = (active_event_key is not null))
);

insert into public.pre_crisis_email_monitor_state (singleton, above_threshold, active_event_key)
values (true, false, null)
on conflict (singleton) do nothing;

create table public.pre_crisis_email_outbox (
  id uuid primary key default gen_random_uuid(),
  alert_id uuid not null unique references public.pre_crisis_alerts(id) on delete restrict,
  event_key text not null unique,
  delivery_mode text not null check (delivery_mode in ('disabled', 'unconfigured', 'real', 'simulated')),
  status text not null check (status in ('disabled', 'not_configured', 'pending', 'sending', 'accepted', 'simulated', 'failed', 'unknown')),
  highest_risk_state text not null,
  projected_probability_percent numeric not null check (projected_probability_percent between 0 and 100),
  threshold_percent numeric not null check (threshold_percent = 20),
  horizon_hours integer not null check (horizon_hours > 0 and horizon_hours <= 168),
  forecast_hazard_score numeric not null check (forecast_hazard_score between 0 and 100),
  evaluated_at timestamptz not null,
  forecast_source text not null,
  forecast_retrieved_at timestamptz not null,
  stale_weather_location_count integer not null check (stale_weather_location_count >= 0),
  model_notice text not null,
  crossing_reason text not null,
  recommended_action text not null,
  attempts integer not null default 0 check (attempts between 0 and 3),
  next_attempt_at timestamptz,
  claim_token uuid,
  lease_expires_at timestamptz,
  provider_name text,
  provider_message_id text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((claim_token is null) = (lease_expires_at is null)),
  check ((status = 'sending') = (claim_token is not null)),
  check (status <> 'simulated' or delivery_mode = 'simulated'),
  check (status <> 'accepted' or delivery_mode = 'real')
);

create index pre_crisis_email_outbox_retry_idx
  on public.pre_crisis_email_outbox (next_attempt_at)
  where status = 'failed' and attempts < 3;

alter table public.pre_crisis_email_monitor_state enable row level security;
alter table public.pre_crisis_email_outbox enable row level security;

-- No direct REST table access, including service_role. The SECURITY DEFINER functions below
-- perform the narrowly scoped writes. Supabase's service_role remains a trusted server secret.
revoke all on table public.pre_crisis_email_monitor_state from public, anon, authenticated, service_role;
revoke all on table public.pre_crisis_email_outbox from public, anon, authenticated, service_role;

create or replace function public.record_pre_crisis_email_evaluation(
  p_projected_risk numeric,
  p_threshold numeric,
  p_horizon_hours integer,
  p_highest_risk_state text,
  p_forecast_hazard_score numeric,
  p_evaluated_at timestamptz,
  p_forecast_retrieved_at timestamptz,
  p_stale_weather_location_count integer,
  p_model_notice text,
  p_delivery_mode text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  current_state public.pre_crisis_email_monitor_state%rowtype;
  v_event_key text;
  v_alert_id uuid;
  v_status text;
  v_crossing_reason text;
  v_action text := 'Review the forecast and corroborate this model estimate with operator telemetry; assess reserve and flexible-load options under established operating procedures.';
begin
  if p_projected_risk is null or p_projected_risk::text in ('NaN', 'Infinity', '-Infinity')
     or p_projected_risk < 0 or p_projected_risk > 100
     or p_threshold is distinct from 20
     or p_horizon_hours is null or p_horizon_hours < 1 or p_horizon_hours > 168
     or p_highest_risk_state is null or length(trim(p_highest_risk_state)) not between 1 and 100
     or p_forecast_hazard_score is null or p_forecast_hazard_score::text in ('NaN', 'Infinity', '-Infinity')
     or p_forecast_hazard_score < 0 or p_forecast_hazard_score > 100
     or p_evaluated_at is null or p_forecast_retrieved_at is null
     or p_stale_weather_location_count is null or p_stale_weather_location_count < 0
     or p_model_notice is null or length(p_model_notice) > 1000
     or p_delivery_mode is null
     or p_delivery_mode not in ('disabled', 'unconfigured', 'real', 'simulated') then
    raise exception using errcode = '22023', message = 'Invalid server forecast evaluation.';
  end if;

  select * into current_state
  from public.pre_crisis_email_monitor_state
  where singleton = true
  for update;

  if p_projected_risk < p_threshold then
    update public.pre_crisis_email_monitor_state
    set above_threshold = false, active_event_key = null, updated_at = clock_timestamp()
    where singleton = true;
    return jsonb_build_object('outcome', 'below_threshold');
  end if;

  if current_state.above_threshold then
    return jsonb_build_object('outcome', 'already_above', 'event_key', current_state.active_event_key);
  end if;

  v_event_key := 'precrisis:episode:' || gen_random_uuid()::text;
  v_crossing_reason := format(
    'The server-computed heuristic shortfall-risk estimate of %s%% met or exceeded the fixed %s%% threshold (inclusive comparison).',
    to_char(p_projected_risk, 'FM990.0'), to_char(p_threshold, 'FM990.0')
  );

  insert into public.pre_crisis_alerts (
    event_key, generated_at, projected_probability_percent, threshold_percent,
    horizon_hours, highest_risk_state, forecast_hazard_score, model_notice,
    notification_status, provider_message_id
  ) values (
    v_event_key, p_evaluated_at, p_projected_risk, p_threshold,
    p_horizon_hours, trim(p_highest_risk_state), p_forecast_hazard_score, p_model_notice,
    'not_sent', null
  ) returning id into v_alert_id;

  v_status := case p_delivery_mode
    when 'disabled' then 'disabled'
    when 'unconfigured' then 'not_configured'
    else 'pending'
  end;

  insert into public.pre_crisis_email_outbox (
    alert_id, event_key, delivery_mode, status, highest_risk_state,
    projected_probability_percent, threshold_percent, horizon_hours,
    forecast_hazard_score, evaluated_at, forecast_source, forecast_retrieved_at,
    stale_weather_location_count, model_notice, crossing_reason, recommended_action
  ) values (
    v_alert_id, v_event_key, p_delivery_mode, v_status, trim(p_highest_risk_state),
    p_projected_risk, p_threshold, p_horizon_hours, p_forecast_hazard_score,
    p_evaluated_at, 'Open-Meteo hourly forecast + seeded Monte Carlo heuristic',
    p_forecast_retrieved_at, p_stale_weather_location_count, p_model_notice,
    v_crossing_reason, v_action
  );

  update public.pre_crisis_email_monitor_state
  set above_threshold = true, active_event_key = v_event_key, updated_at = clock_timestamp()
  where singleton = true;

  return jsonb_build_object('outcome', 'inserted', 'event_key', v_event_key, 'alert_id', v_alert_id);
end;
$$;

create or replace function public.claim_pre_crisis_email(p_event_key text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  item public.pre_crisis_email_outbox%rowtype;
  v_token uuid;
begin
  select * into item from public.pre_crisis_email_outbox
  where event_key = p_event_key for update;
  if not found then return jsonb_build_object('claimed', false, 'status', 'not_found'); end if;

  if item.status = 'sending' and item.lease_expires_at <= clock_timestamp() then
    update public.pre_crisis_email_outbox
    set status = 'unknown', claim_token = null, lease_expires_at = null,
        last_error = 'The sender lease expired before an outcome was confirmed; automatic retry is suppressed.',
        updated_at = clock_timestamp()
    where id = item.id;
    return jsonb_build_object('claimed', false, 'status', 'unknown');
  end if;

  if item.status not in ('pending', 'failed')
     or item.delivery_mode not in ('real', 'simulated')
     or item.attempts >= 3
     or (item.next_attempt_at is not null and item.next_attempt_at > clock_timestamp()) then
    return jsonb_build_object('claimed', false, 'status', item.status);
  end if;

  v_token := gen_random_uuid();
  update public.pre_crisis_email_outbox
  set status = 'sending', attempts = attempts + 1, claim_token = v_token,
      lease_expires_at = clock_timestamp() + interval '2 minutes',
      next_attempt_at = null, updated_at = clock_timestamp()
  where id = item.id returning * into item;

  return jsonb_build_object(
    'claimed', true, 'claim_token', v_token, 'delivery_mode', item.delivery_mode,
    'event_key', item.event_key, 'highest_risk_state', item.highest_risk_state,
    'projected_probability_percent', item.projected_probability_percent,
    'threshold_percent', item.threshold_percent, 'horizon_hours', item.horizon_hours,
    'forecast_hazard_score', item.forecast_hazard_score, 'evaluated_at', item.evaluated_at,
    'forecast_source', item.forecast_source, 'forecast_retrieved_at', item.forecast_retrieved_at,
    'stale_weather_location_count', item.stale_weather_location_count,
    'model_notice', item.model_notice, 'crossing_reason', item.crossing_reason,
    'recommended_action', item.recommended_action, 'attempts', item.attempts
  );
end;
$$;

create or replace function public.finish_pre_crisis_email(
  p_event_key text,
  p_claim_token uuid,
  p_outcome text,
  p_provider_name text,
  p_provider_message_id text default null,
  p_safe_error text default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  item public.pre_crisis_email_outbox%rowtype;
  v_next_attempt timestamptz;
begin
  select * into item from public.pre_crisis_email_outbox
  where event_key = p_event_key and status = 'sending' and claim_token = p_claim_token
  for update;
  if not found then return jsonb_build_object('confirmed', false, 'status', 'unknown'); end if;

  if p_outcome not in ('accepted', 'simulated', 'failed', 'unknown')
     or p_provider_name is null or length(p_provider_name) > 32
     or (p_provider_message_id is not null and length(p_provider_message_id) > 200)
     or (p_safe_error is not null and length(p_safe_error) > 500)
     or p_provider_name not in ('resend', 'gmail', 'simulator')
     or (p_outcome = 'accepted' and item.delivery_mode <> 'real')
     or (p_outcome = 'simulated' and item.delivery_mode <> 'simulated') then
    raise exception using errcode = '22023', message = 'Invalid notification outcome.';
  end if;

  if p_outcome = 'failed' and item.attempts < 3 then
    v_next_attempt := clock_timestamp() + interval '5 minutes';
  end if;

  update public.pre_crisis_email_outbox
  set status = p_outcome, provider_name = p_provider_name,
      provider_message_id = p_provider_message_id, last_error = p_safe_error,
      next_attempt_at = v_next_attempt, claim_token = null, lease_expires_at = null,
      updated_at = clock_timestamp()
  where id = item.id;

  return jsonb_build_object('confirmed', true, 'status', p_outcome, 'attempts', item.attempts,
    'retry_at', v_next_attempt);
end;
$$;

create or replace function public.list_pre_crisis_email_statuses(p_event_keys text[])
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if p_event_keys is null or cardinality(p_event_keys) > 100 then
    raise exception using errcode = '22023', message = 'Invalid alert reference list.';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'event_key', event_key,
      'status', status,
      'attempts', attempts,
      'updated_at', updated_at,
      'provider_name', provider_name,
      'provider_message_id', provider_message_id,
      'last_error', last_error
    ) order by created_at desc)
    from public.pre_crisis_email_outbox
    where event_key = any(p_event_keys)
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.record_pre_crisis_email_evaluation(numeric, numeric, integer, text, numeric, timestamptz, timestamptz, integer, text, text) from public, anon, authenticated;
revoke all on function public.claim_pre_crisis_email(text) from public, anon, authenticated;
revoke all on function public.finish_pre_crisis_email(text, uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.list_pre_crisis_email_statuses(text[]) from public, anon, authenticated;
grant execute on function public.record_pre_crisis_email_evaluation(numeric, numeric, integer, text, numeric, timestamptz, timestamptz, integer, text, text) to service_role;
grant execute on function public.claim_pre_crisis_email(text) to service_role;
grant execute on function public.finish_pre_crisis_email(text, uuid, text, text, text, text) to service_role;
grant execute on function public.list_pre_crisis_email_statuses(text[]) to service_role;
