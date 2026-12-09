-- Follow-up cadence that mirrors how clinics actually work: every logged
-- outcome closes the task it answers and schedules exactly one next task, so a
-- lead can never sit in "overdue" forever after the receptionist has touched it.
-- The old trigger used LEAST(existing, new), which kept a past date in the
-- future of a completed call and wrote duplicate pending tasks.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

-- A provisional booking is not a confirmed appointment. It gets its own stage
-- so the desk can see it and confirm it before the slot is treated as booked.
insert into public.lead_pipeline_stages (branch_id, slug, name_en, name_ar, position, color, is_closed)
select null, 'tentative-booking', 'Tentative Booking', 'حجز مبدئي', 45, '#0d9488', false
where not exists (
  select 1 from public.lead_pipeline_stages
   where branch_id is null and slug = 'tentative-booking'
);

create or replace function public.tg_lead_activity_automation()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_due timestamptz;
  v_channel text;
  v_attempt integer;
  v_next text;
begin
  -- An outcome answers the current task. Close it before writing the next one.
  if NEW.activity_type in (
       'no_answer', 'whatsapp_sent', 'appointment_booked',
       'tentative_booking', 'followup_scheduled', 'marked_lost'
     ) then
    update public.lead_followups
       set status = 'completed',
           completed_at = coalesce(NEW.occurred_at, now()),
           completed_by = NEW.created_by,
           updated_at = now()
     where lead_id = NEW.lead_id
       and status = 'pending';
  end if;

  if NEW.activity_type = 'no_answer' then
    select coalesce(number_of_calls, 0) into v_attempt
      from public.leads where id = NEW.lead_id;
    v_due := coalesce(NEW.occurred_at, now()) + (case
      when v_attempt <= 0 then interval '1 day'
      when v_attempt = 1 then interval '3 days'
      when v_attempt = 2 then interval '7 days'
      else interval '14 days' end);
    v_channel := 'call';

  elsif NEW.activity_type = 'whatsapp_sent' then
    select coalesce(number_of_whatsapp_messages, 0) into v_attempt
      from public.leads where id = NEW.lead_id;
    v_due := coalesce(NEW.occurred_at, now()) + (case
      when v_attempt <= 0 then interval '1 day'
      when v_attempt = 1 then interval '3 days'
      when v_attempt = 2 then interval '7 days'
      else interval '14 days' end);
    v_channel := 'whatsapp';

  elsif NEW.activity_type = 'appointment_booked' then
    v_due := coalesce(NEW.occurred_at, now()) + interval '12 hours';
    v_channel := 'call';

  elsif NEW.activity_type = 'tentative_booking' then
    v_due := coalesce(NEW.occurred_at, now()) + interval '1 day';
    v_channel := 'call';

  elsif NEW.activity_type = 'followup_scheduled' then
    v_next := NEW.metadata->>'next_followup_at';
    v_due := coalesce(nullif(v_next, '')::timestamptz, coalesce(NEW.occurred_at, now()) + interval '1 day');
    v_channel := coalesce(nullif(NEW.metadata->>'channel', ''), nullif(NEW.channel, ''), 'call');

  elsif NEW.activity_type = 'marked_lost' then
    -- A lost lead must leave the queue. A closed-but-active stage would keep
    -- showing red rows for a customer who asked not to be contacted.
    update public.leads
       set next_followup_at = null,
           last_activity_at = coalesce(NEW.occurred_at, now()),
           updated_at = now()
     where id = NEW.lead_id;
    return NEW;

  else
    update public.leads
       set last_activity_at = coalesce(NEW.occurred_at, now())
     where id = NEW.lead_id;
    return NEW;
  end if;

  insert into public.lead_followups (lead_id, branch_id, assigned_to, due_at, channel, status, source_rule, notes)
  select l.id, l.branch_id, coalesce(l.assigned_to, NEW.created_by), v_due, v_channel, 'pending', NEW.activity_type, nullif(NEW.body, '')
    from public.leads l
   where l.id = NEW.lead_id
  on conflict do nothing;

  update public.leads
     set next_followup_at = v_due,
         last_activity_at = coalesce(NEW.occurred_at, now()),
         updated_at = now()
   where id = NEW.lead_id;

  return NEW;
end;
$function$;

comment on function public.tg_lead_activity_automation() is
  'A lead outcome completes the current follow-up and schedules exactly one next step (1/3/7/14 days for no-answer, 12h booking confirmation).';

commit;
