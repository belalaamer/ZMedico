-- WhatsApp reminders without a working provider are a manual desk task, not a
-- failed automation. The new status tells pg_cron / send-reminder to leave
-- them alone while the desk sends the pre-rendered message from WhatsApp.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter type public.reminder_status add value if not exists 'manual';

commit;
