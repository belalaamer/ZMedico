-- Nutrition library: foods / meals / day templates, doctor-confirmed
-- goals, weekly patient plans frozen as snapshots, measurements
-- (additive only).
--
-- IMPORTANT: this migration has NOT been applied to Production
-- (rqcmnfzfytyyicelvifk). It is recorded here for source control and
-- review only. NEVER run `supabase db push` against Production: this
-- repo's migrations directory does not match Production's applied
-- migration history (see the warning at the top of supabase/config.toml).
-- When Belal approves production application, apply these statements one
-- by one via the Supabase Management API, exactly like treatment goals,
-- home exercises, the body map, plan templates, grouped weekly booking
-- and session packages. The UI degrades safely ("not set up yet") while
-- these objects do not exist yet, and booking / treatment plans /
-- packages / invoices keep working unchanged.
--
-- Discovery (current schema, verified in code before building):
--   * There is no nutrition module at all: no foods, meals, plans,
--     weight or measurement tables. Built from scratch, additively.
--   * Allergies and conditions already live in medical_history
--     (has_allergies, allergies_ar/en, has_diabetes, has_hypertension,
--     has_heart_disease, has_bleeding_disorder). Plan warnings read
--     those fields; nothing is duplicated into a second record.
--
-- Safety rules enforced here:
--   * No automatic prescription: nutrition_plans.goal_kcal and
--     goal_protein_g are NOT NULL with clinical ranges, so a plan row
--     cannot exist without a goal the doctor entered/confirmed. The
--     calculator suggestion is stored only as calculator inputs jsonb
--     for documentation; it is never promoted to a goal by the system.
--   * A saved plan is a snapshot: nutrition_plan_meals.items and
--     .alternatives store resolved names/macros as jsonb at creation
--     time. Editing or archiving library foods/meals/days can never
--     rewrite a patient's saved plan (no FK from plan meals to the
--     library at all).
--   * Medication name/dose on a plan is doctor-typed free text for
--     warning display only. The system recommends no drug and no dose.
--   * Starter foods are UI suggestions only; this migration seeds
--     nothing.
--   * Nothing is sent anywhere: printing is the browser print only.
--
-- Tenant isolation: RLS on every table (tenant + branch access +
-- medical_records.view / treatment_plans.view for reads,
-- medical_records.edit for writes, same direct-write pattern as the
-- body map). Child rows carry tenant/branch and guard triggers verify
-- they match their parent. No anon anywhere.
--
-- Rollback: docs/nutrition-library/rollback.sql.

create table public.nutrition_foods (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  name_ar text,
  name_en text,
  serving_label_ar text,
  serving_label_en text,
  grams numeric(8,1) not null check (grams > 0 and grams <= 2000),
  kcal numeric(8,1) not null check (kcal >= 0 and kcal <= 5000),
  protein_g numeric(7,1) not null default 0 check (protein_g between 0 and 500),
  carbs_g numeric(7,1) not null default 0 check (carbs_g between 0 and 500),
  fat_g numeric(7,1) not null default 0 check (fat_g between 0 and 500),
  allergens text,
  is_active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint nutrition_foods_name_present
    check (nullif(trim(coalesce(name_ar, '')), '') is not null
        or nullif(trim(coalesce(name_en, '')), '') is not null)
);

comment on table public.nutrition_foods is
  'Clinic nutrition library foods per branch: household serving + grams and macros per serving, optional allergen tags for warning display. Saved patient plans snapshot these values, so editing/archiving a food never rewrites a plan. Tenant isolation via RLS.';

create table public.nutrition_meals (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  name_ar text,
  name_en text,
  meal_type text not null default 'lunch'
    check (meal_type in ('breakfast', 'lunch', 'dinner', 'snack')),
  notes text,
  is_active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint nutrition_meals_name_present
    check (nullif(trim(coalesce(name_ar, '')), '') is not null
        or nullif(trim(coalesce(name_en, '')), '') is not null)
);

comment on table public.nutrition_meals is
  'Reusable library meals composed of nutrition_meal_items. Plans snapshot resolved items, so meal edits never rewrite saved plans.';

create table public.nutrition_meal_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  meal_id uuid not null references public.nutrition_meals(id) on delete cascade,
  food_id uuid references public.nutrition_foods(id) on delete set null,
  quantity numeric(6,2) not null default 1 check (quantity > 0 and quantity <= 20),
  sort_order integer not null default 1 check (sort_order between 1 and 100),
  created_at timestamptz not null default now()
);

comment on table public.nutrition_meal_items is
  'Food lines of a library meal (servings quantity). Guard trigger keeps tenant/branch identical to the parent meal and the food.';

create table public.nutrition_day_templates (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  name_ar text,
  name_en text,
  is_active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint nutrition_day_templates_name_present
    check (nullif(trim(coalesce(name_ar, '')), '') is not null
        or nullif(trim(coalesce(name_en, '')), '') is not null)
);

comment on table public.nutrition_day_templates is
  'Reusable ready-made nutrition days composed of library meals. Applying one to a patient snapshots resolved values into the plan.';

create table public.nutrition_day_template_meals (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  day_template_id uuid not null references public.nutrition_day_templates(id) on delete cascade,
  meal_id uuid not null references public.nutrition_meals(id) on delete cascade,
  slot text not null check (slot in ('breakfast', 'lunch', 'dinner', 'snack')),
  sort_order integer not null default 1 check (sort_order between 1 and 100),
  created_at timestamptz not null default now()
);

comment on table public.nutrition_day_template_meals is
  'Meal slots of a day template. Guard trigger keeps tenant/branch identical to the parent day and the meal.';

create table public.nutrition_plans (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  title text,
  starts_on date not null,
  goal_kcal integer not null check (goal_kcal between 800 and 6000),
  goal_protein_g integer not null check (goal_protein_g between 20 and 400),
  calculator jsonb,
  medication_name text,
  medication_dose text,
  show_calories boolean not null default true,
  status text not null default 'active' check (status in ('active', 'archived')),
  notes text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.nutrition_plans is
  'Weekly nutrition plan for a patient. goal_kcal/goal_protein_g are doctor-entered/confirmed and NOT NULL by design: the calculator only suggests, a plan cannot exist without the doctor goal. medication_* is doctor-typed free text for warning display only, never a system recommendation.';

create table public.nutrition_plan_meals (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  plan_id uuid not null references public.nutrition_plans(id) on delete cascade,
  day_index integer not null check (day_index between 1 and 7),
  slot text not null check (slot in ('breakfast', 'lunch', 'dinner', 'snack')),
  name text not null check (nullif(trim(name), '') is not null),
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  alternatives jsonb not null default '[]'::jsonb check (jsonb_typeof(alternatives) = 'array'),
  sort_order integer not null default 1 check (sort_order between 1 and 100),
  created_at timestamptz not null default now()
);

comment on table public.nutrition_plan_meals is
  'Frozen snapshot meals of a saved plan: items/alternatives are resolved name+macro jsonb lines with no FK to the library, so library edits/archives can never rewrite a saved plan. Guard trigger keeps tenant/branch identical to the parent plan.';

create table public.nutrition_measurements (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  plan_id uuid references public.nutrition_plans(id) on delete set null,
  measured_on date not null,
  weight_kg numeric(6,1) check (weight_kg between 20 and 400),
  waist_cm numeric(6,1) check (waist_cm between 30 and 300),
  chest_cm numeric(6,1) check (chest_cm between 30 and 300),
  hips_cm numeric(6,1) check (hips_cm between 30 and 300),
  arm_cm numeric(5,1) check (arm_cm between 10 and 100),
  thigh_cm numeric(5,1) check (thigh_cm between 20 and 150),
  body_fat_pct numeric(4,1) check (body_fat_pct between 2 and 70),
  notes text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint nutrition_measurements_not_empty check (
    weight_kg is not null or waist_cm is not null or chest_cm is not null
    or hips_cm is not null or arm_cm is not null or thigh_cm is not null
    or body_fat_pct is not null
  )
);

comment on table public.nutrition_measurements is
  'Dated weight/body measurements for nutrition follow-up, optionally linked to a plan. Display only; nothing is sent anywhere.';

create index nutrition_foods_branch_idx
  on public.nutrition_foods (branch_id, is_active);

create index nutrition_meals_branch_idx
  on public.nutrition_meals (branch_id, is_active);

create index nutrition_meal_items_meal_idx
  on public.nutrition_meal_items (meal_id, sort_order);

create index nutrition_day_template_meals_day_idx
  on public.nutrition_day_template_meals (day_template_id, sort_order);

create index nutrition_plans_patient_idx
  on public.nutrition_plans (patient_id, starts_on desc);

create index nutrition_plan_meals_plan_idx
  on public.nutrition_plan_meals (plan_id, day_index, sort_order);

create index nutrition_measurements_patient_idx
  on public.nutrition_measurements (patient_id, measured_on desc);

-- Guard: child tenant/branch must match the parent row (and the food /
-- meal being referenced), so denormalized scope columns can never point
-- a child at another tenant's parent.
create or replace function public.guard_nutrition_meal_item_scope()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_meal public.nutrition_meals%rowtype;
  v_food public.nutrition_foods%rowtype;
begin
  select * into v_meal from public.nutrition_meals where id = new.meal_id;
  if not found or v_meal.tenant_id <> new.tenant_id or v_meal.branch_id <> new.branch_id then
    raise exception 'nutrition_scope_mismatch';
  end if;
  if new.food_id is not null then
    select * into v_food from public.nutrition_foods where id = new.food_id;
    if not found or v_food.tenant_id <> new.tenant_id or v_food.branch_id <> new.branch_id then
      raise exception 'nutrition_scope_mismatch';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.guard_nutrition_meal_item_scope() from public, anon, authenticated;

create trigger nutrition_meal_items_scope_guard
  before insert or update on public.nutrition_meal_items
  for each row execute function public.guard_nutrition_meal_item_scope();

create or replace function public.guard_nutrition_day_meal_scope()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day public.nutrition_day_templates%rowtype;
  v_meal public.nutrition_meals%rowtype;
begin
  select * into v_day from public.nutrition_day_templates where id = new.day_template_id;
  if not found or v_day.tenant_id <> new.tenant_id or v_day.branch_id <> new.branch_id then
    raise exception 'nutrition_scope_mismatch';
  end if;
  select * into v_meal from public.nutrition_meals where id = new.meal_id;
  if not found or v_meal.tenant_id <> new.tenant_id or v_meal.branch_id <> new.branch_id then
    raise exception 'nutrition_scope_mismatch';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_nutrition_day_meal_scope() from public, anon, authenticated;

create trigger nutrition_day_template_meals_scope_guard
  before insert or update on public.nutrition_day_template_meals
  for each row execute function public.guard_nutrition_day_meal_scope();

create or replace function public.guard_nutrition_plan_meal_scope()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan public.nutrition_plans%rowtype;
begin
  select * into v_plan from public.nutrition_plans where id = new.plan_id;
  if not found or v_plan.tenant_id <> new.tenant_id or v_plan.branch_id <> new.branch_id then
    raise exception 'nutrition_scope_mismatch';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_nutrition_plan_meal_scope() from public, anon, authenticated;

create trigger nutrition_plan_meals_scope_guard
  before insert or update on public.nutrition_plan_meals
  for each row execute function public.guard_nutrition_plan_meal_scope();

alter table public.nutrition_foods enable row level security;

alter table public.nutrition_meals enable row level security;

alter table public.nutrition_meal_items enable row level security;

alter table public.nutrition_day_templates enable row level security;

alter table public.nutrition_day_template_meals enable row level security;

alter table public.nutrition_plans enable row level security;

alter table public.nutrition_plan_meals enable row level security;

alter table public.nutrition_measurements enable row level security;

create policy nutrition_foods_select_scoped
  on public.nutrition_foods
  for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'medical_records.view')
      or public.has_permission((select auth.uid()), 'treatment_plans.view')
    )
  );

create policy nutrition_foods_write_scoped
  on public.nutrition_foods
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  );

create policy nutrition_meals_select_scoped
  on public.nutrition_meals
  for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'medical_records.view')
      or public.has_permission((select auth.uid()), 'treatment_plans.view')
    )
  );

create policy nutrition_meals_write_scoped
  on public.nutrition_meals
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  );

create policy nutrition_meal_items_select_scoped
  on public.nutrition_meal_items
  for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'medical_records.view')
      or public.has_permission((select auth.uid()), 'treatment_plans.view')
    )
  );

create policy nutrition_meal_items_write_scoped
  on public.nutrition_meal_items
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  );

create policy nutrition_day_templates_select_scoped
  on public.nutrition_day_templates
  for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'medical_records.view')
      or public.has_permission((select auth.uid()), 'treatment_plans.view')
    )
  );

create policy nutrition_day_templates_write_scoped
  on public.nutrition_day_templates
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  );

create policy nutrition_day_template_meals_select_scoped
  on public.nutrition_day_template_meals
  for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'medical_records.view')
      or public.has_permission((select auth.uid()), 'treatment_plans.view')
    )
  );

create policy nutrition_day_template_meals_write_scoped
  on public.nutrition_day_template_meals
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  );

create policy nutrition_plans_select_scoped
  on public.nutrition_plans
  for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'medical_records.view')
      or public.has_permission((select auth.uid()), 'treatment_plans.view')
    )
  );

create policy nutrition_plans_write_scoped
  on public.nutrition_plans
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  );

create policy nutrition_plan_meals_select_scoped
  on public.nutrition_plan_meals
  for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'medical_records.view')
      or public.has_permission((select auth.uid()), 'treatment_plans.view')
    )
  );

create policy nutrition_plan_meals_write_scoped
  on public.nutrition_plan_meals
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  );

create policy nutrition_measurements_select_scoped
  on public.nutrition_measurements
  for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'medical_records.view')
      or public.has_permission((select auth.uid()), 'treatment_plans.view')
    )
  );

create policy nutrition_measurements_write_scoped
  on public.nutrition_measurements
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  );

revoke all on public.nutrition_foods from anon;

revoke all on public.nutrition_meals from anon;

revoke all on public.nutrition_meal_items from anon;

revoke all on public.nutrition_day_templates from anon;

revoke all on public.nutrition_day_template_meals from anon;

revoke all on public.nutrition_plans from anon;

revoke all on public.nutrition_plan_meals from anon;

revoke all on public.nutrition_measurements from anon;

grant select, insert, update, delete on public.nutrition_foods to authenticated;

grant select, insert, update, delete on public.nutrition_meals to authenticated;

grant select, insert, update, delete on public.nutrition_meal_items to authenticated;

grant select, insert, update, delete on public.nutrition_day_templates to authenticated;

grant select, insert, update, delete on public.nutrition_day_template_meals to authenticated;

grant select, insert, update, delete on public.nutrition_plans to authenticated;

grant select, insert, update, delete on public.nutrition_plan_meals to authenticated;

grant select, insert, update, delete on public.nutrition_measurements to authenticated;

grant all on public.nutrition_foods to service_role;

grant all on public.nutrition_meals to service_role;

grant all on public.nutrition_meal_items to service_role;

grant all on public.nutrition_day_templates to service_role;

grant all on public.nutrition_day_template_meals to service_role;

grant all on public.nutrition_plans to service_role;

grant all on public.nutrition_plan_meals to service_role;

grant all on public.nutrition_measurements to service_role;
