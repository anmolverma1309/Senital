alter table public.pre_crisis_alerts
  add column if not exists notification_updated_at timestamptz,
  add column if not exists notification_error text;

alter table public.pre_crisis_alerts
  drop constraint if exists pre_crisis_alerts_notification_status_check;

alter table public.pre_crisis_alerts
  add constraint pre_crisis_alerts_notification_status_check
  check (notification_status in ('not_sent', 'pending', 'sent', 'accepted', 'failed', 'unknown'));
