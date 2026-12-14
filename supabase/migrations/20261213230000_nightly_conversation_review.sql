-- Nightly conversation review, phase 1 slice 2 (additive only, flag OFF).
--
-- IMPORTANT: this migration has NOT been applied to Production
-- (rqcmnfzfytyyicelvifk). It is recorded here for source control and review
-- only. NEVER run `supabase db push` against Production: this repo's
-- migrations directory does not match Production's applied migration
-- history, so a push would attempt to re-run hundreds of already-applied
-- migrations (see the warning at the top of supabase/config.toml). When
-- Belal approves production application, apply these statements one by one
-- via the Supabase Management API, exactly like the patient-memory layer
-- (20261212000000_patient_memory_layer.sql).
--
-- What this adds (nothing existing is altered):
--   1. conversation_review_tenant_settings -- fail-closed feature flag.
--      Absent row or review_enabled = false means the nightly review does
--      not run for that tenant at all (zero model calls, zero rows).
--   2. conversation_nightly_reviews -- one review per conversation per
--      day: summary, booking-intent score, tag, and a follow-up DRAFT.
--      Drafts are stored for human approval only; nothing in this layer
--      sends a message to a patient.
--
-- Rollback: docs/nightly-review/rollback.sql (drops only what this adds).

create table public.conversation_review_tenant_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  review_enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.conversation_review_tenant_settings is
  'Nightly conversation-review feature flag per tenant. Absent row or review_enabled=false means the review is OFF (fail-closed, same pattern as memory_tenant_settings).';

create table public.conversation_nightly_reviews (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  patient_id uuid references public.patients(id) on delete set null,
  review_date date not null,
  summary text not null check (length(btrim(summary)) > 0),
  booking_intent_score integer not null
    check (booking_intent_score between 0 and 100),
  tag text not null default 'other'
    check (tag in (
      'hot_lead', 'needs_follow_up', 'price_objection', 'waiting_reply',
      'booked', 'complaint', 'cold', 'other'
    )),
  follow_up_draft text,
  approval_status text not null default 'pending'
    check (approval_status in ('pending', 'approved', 'rejected', 'dismissed')),
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz,
  model text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- One review per conversation per day: re-running the nightly job is
  -- idempotent and never re-bills the model for the same conversation.
  constraint conversation_nightly_reviews_one_per_day
    unique (conversation_id, review_date)
);

comment on table public.conversation_nightly_reviews is
  'Nightly AI review of patient conversations (summary + booking-intent score + tag + follow-up draft). Drafts are for human approval only and are never sent automatically. Written by the nightly-conversation-review Edge Function (service_role) while the tenant flag is on; staff read and approve/reject via RLS-scoped access.';

create index conversation_nightly_reviews_tenant_date_idx
  on public.conversation_nightly_reviews (tenant_id, review_date desc);

create index conversation_nightly_reviews_pending_idx
  on public.conversation_nightly_reviews (tenant_id, booking_intent_score desc)
  where approval_status = 'pending';

create index conversation_nightly_reviews_conversation_idx
  on public.conversation_nightly_reviews (conversation_id);

alter table public.conversation_review_tenant_settings enable row level security;

alter table public.conversation_nightly_reviews enable row level security;

create policy conversation_review_settings_select_scoped
  on public.conversation_review_tenant_settings
  for select to authenticated
  using (public.user_has_tenant_access(tenant_id));

create policy conversation_review_settings_write_scoped
  on public.conversation_review_tenant_settings
  for all to authenticated
  using (
    public.has_role((select auth.uid()), 'system_owner'::public.app_role)
    or (public.user_has_tenant_access(tenant_id)
        and public.has_permission((select auth.uid()), 'settings.integrations.manage'))
  )
  with check (
    public.has_role((select auth.uid()), 'system_owner'::public.app_role)
    or (public.user_has_tenant_access(tenant_id)
        and public.has_permission((select auth.uid()), 'settings.integrations.manage'))
  );

create policy conversation_nightly_reviews_select_scoped
  on public.conversation_nightly_reviews
  for select to authenticated
  using (public.user_has_tenant_access(tenant_id));

-- Staff may only record their approval decision (and edit the draft text
-- before approving). They cannot insert reviews or rewrite the summary,
-- score, or tag: column-level grants below enforce that, and there is no
-- insert/delete policy for authenticated at all.
create policy conversation_nightly_reviews_approve_scoped
  on public.conversation_nightly_reviews
  for update to authenticated
  using (public.user_has_tenant_access(tenant_id))
  with check (public.user_has_tenant_access(tenant_id));

revoke all on public.conversation_review_tenant_settings from anon;

revoke all on public.conversation_nightly_reviews from anon;

grant select, insert, update, delete
  on public.conversation_review_tenant_settings to authenticated;

grant select on public.conversation_nightly_reviews to authenticated;

grant update (approval_status, follow_up_draft, reviewed_by, reviewed_at, updated_at)
  on public.conversation_nightly_reviews to authenticated;

grant all on public.conversation_review_tenant_settings to service_role;

grant all on public.conversation_nightly_reviews to service_role;
