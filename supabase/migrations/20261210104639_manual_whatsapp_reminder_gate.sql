-- A WhatsApp reminder must never enter the automatic queue while the branch
-- has no working WhatsApp provider: send-reminder would mark it failed and the
-- patient would never be messaged. The template enqueuer keeps scheduling it
-- automatically; this gate only changes its delivery mode to the manual desk.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function public._tg_reminder_manual_when_no_whatsapp()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_auto boolean := false;
begin
  if NEW.reminder_type = 'whatsapp' and NEW.status = 'pending' then
    select (
      coalesce(ns.whatsapp_enabled, false)
      and (
        ns.whatsapp_provider is not null
        or coalesce(ns.whatsapp_api_url, '') <> ''
        or coalesce(ns.whatsapp_api_key, '') <> ''
        or coalesce(ns.meta_phone_number_id, '') <> ''
        or coalesce(ns.twilio_account_sid, '') <> ''
      )
    )
      into v_auto
      from public.notification_settings ns
     where ns.branch_id = NEW.branch_id
     limit 1;
    if not coalesce(v_auto, false) then
      NEW.status := 'manual';
    end if;
  end if;
  return NEW;
end;
$function$;

revoke all on function public._tg_reminder_manual_when_no_whatsapp()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_reminder_manual_when_no_whatsapp on public.reminders;
create trigger trg_reminder_manual_when_no_whatsapp
before insert on public.reminders
for each row execute function public._tg_reminder_manual_when_no_whatsapp();

comment on function public._tg_reminder_manual_when_no_whatsapp() is
  'Marks WhatsApp reminders manual when the branch lacks a working WhatsApp provider, so the automated sender cannot fail them.';

notify pgrst, 'reload schema';

commit;
