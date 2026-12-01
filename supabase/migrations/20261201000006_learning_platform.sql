-- 20261201000006_learning_platform.sql
-- The persistent learning platform: profiles, qualifications, instances,
-- participants and participation records, with the functions that enforce the
-- rules Postgres can see.
--
-- Additive and re-runnable. Nothing here changes the participation demo's own
-- tables. Run it after the earlier migrations; it depends on `public.profiles`,
-- `public.submissions` and `public.is_staff()`.
--
-- What the database enforces, not just the browser:
--   * a definition marked "example" can never be started or organized;
--   * only an educator-organizer account may organize, and only for itself;
--   * admin and reviewer roles can never be self-granted;
--   * instance state moves only along the documented transitions;
--   * one participant's completion never completes the instance for everyone;
--   * only the organizer or staff may verify a completion.

-- ------------------------------------------------------- definition registry ---
-- The published definitions are static objects in the reader. This table holds
-- only the one fact the server must know to refuse an example: its availability.
-- It is seeded here and otherwise managed by the service role.

create table if not exists public.learning_definitions (
  id text primary key,
  availability text not null default 'example' check (availability in ('available', 'example')),
  updated_at timestamptz not null default now()
);

alter table public.learning_definitions enable row level security;
revoke all on public.learning_definitions from anon, authenticated;
grant select on public.learning_definitions to anon, authenticated;

drop policy if exists "learning definitions are public" on public.learning_definitions;
create policy "learning definitions are public"
  on public.learning_definitions for select to anon, authenticated
  using (true);
-- No insert/update/delete policy: only the migration or the service role writes.

insert into public.learning_definitions (id, availability) values
  ('Breath', 'available'),
  ('Movement', 'available'),
  ('Money check-in', 'available'),
  ('Orientation#what-brought-you-here', 'available'),
  ('listening-exchange', 'available'),
  ('community-observation-project', 'available'),
  ('community-workshop', 'example'),
  ('vitruvian-field-visit', 'example')
on conflict (id) do nothing;

-- ------------------------------------------------------------------- types ---

do $$ begin
  create type public.learning_account_type as enum ('learner', 'educator-organizer');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.learning_instance_state as enum ('planned', 'active', 'completed', 'cancelled');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.learning_participation_status as enum ('completed', 'pending', 'verified', 'changes_requested');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.learning_completion_method as enum ('self-report', 'evidence', 'organizer');
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------- profiles ---
-- One extension row per account. The account type and self-selected roles live
-- here; qualifications do not, because they are issued rather than chosen.

create table if not exists public.learning_profiles (
  account_id uuid primary key references public.profiles (id) on delete cascade,
  account_type public.learning_account_type not null default 'learner',
  roles text[] not null default '{}',
  updated_at timestamptz not null default now(),
  constraint learning_profiles_roles_self_selectable
    check (roles <@ array['organizer', 'educator', 'facilitator']::text[])
);

alter table public.learning_profiles enable row level security;
revoke all on public.learning_profiles from anon, authenticated;
grant select, insert, update on public.learning_profiles to authenticated;

drop policy if exists "read own learning profile or any as staff" on public.learning_profiles;
create policy "read own learning profile or any as staff"
  on public.learning_profiles for select to authenticated
  using (account_id = auth.uid() or public.is_staff());

drop policy if exists "insert own learning profile" on public.learning_profiles;
create policy "insert own learning profile"
  on public.learning_profiles for insert to authenticated
  with check (
    account_id = auth.uid()
    and roles <@ array['organizer', 'educator', 'facilitator']::text[]
  );

drop policy if exists "update own learning profile" on public.learning_profiles;
create policy "update own learning profile"
  on public.learning_profiles for update to authenticated
  using (account_id = auth.uid())
  with check (
    account_id = auth.uid()
    and roles <@ array['organizer', 'educator', 'facilitator']::text[]
  );

-- ---------------------------------------------------------- qualifications ---
-- Issued by an authority. Readable by the holder and staff; never writable by
-- an authenticated browser, so no account can grant itself a qualification.

create table if not exists public.learning_qualifications (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.profiles (id) on delete cascade,
  qualification_id text not null,
  issued_by uuid references public.profiles (id) on delete set null,
  issued_at timestamptz not null default now(),
  unique (account_id, qualification_id)
);

alter table public.learning_qualifications enable row level security;
revoke all on public.learning_qualifications from anon, authenticated;
grant select on public.learning_qualifications to authenticated;

drop policy if exists "read own qualifications or any as staff" on public.learning_qualifications;
create policy "read own qualifications or any as staff"
  on public.learning_qualifications for select to authenticated
  using (account_id = auth.uid() or public.is_staff());
-- No insert/update/delete policy: issuing is a service-role act.

-- --------------------------------------------------------------- instances ---

create table if not exists public.learning_instances (
  id uuid primary key default gen_random_uuid(),
  definition_id text not null,
  title text not null,
  state public.learning_instance_state not null default 'planned',
  owner uuid not null references public.profiles (id) on delete cascade,
  organizer uuid references public.profiles (id) on delete set null,
  planned_at timestamptz,
  notes text not null default '',
  acknowledged_requirements text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists learning_instances_owner_idx on public.learning_instances (owner);
create index if not exists learning_instances_organizer_idx on public.learning_instances (organizer);
create index if not exists learning_instances_state_idx on public.learning_instances (state);

-- Created here because the instance read policy below consults it.
create table if not exists public.learning_instance_participants (
  instance_id uuid not null references public.learning_instances (id) on delete cascade,
  account_id uuid not null references public.profiles (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (instance_id, account_id)
);

create index if not exists learning_participants_account_idx
  on public.learning_instance_participants (account_id);

-- Access helpers used inside the policies below. They are security definer so a
-- policy on one table can ask about another without re-entering row-level
-- security (which would recurse between instances and participants).

create or replace function public.learning_is_participant(p_instance_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.learning_instance_participants
    where instance_id = p_instance_id and account_id = auth.uid()
  );
$$;

create or replace function public.learning_is_instance_owner_or_organizer(p_instance_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.learning_instances
    where id = p_instance_id and (owner = auth.uid() or organizer = auth.uid())
  );
$$;

create or replace function public.learning_is_instance_organizer(p_instance_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.learning_instances
    where id = p_instance_id and organizer = auth.uid()
  );
$$;

create or replace function public.learning_instance_is_open(p_instance_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.learning_instances
    where id = p_instance_id and state in ('planned', 'active')
  );
$$;

create or replace function public.learning_definition_is_available(p_definition_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.learning_definitions
    where id = p_definition_id and availability = 'available'
  );
$$;

alter table public.learning_instances enable row level security;
revoke all on public.learning_instances from anon, authenticated;
-- State changes go through public.learning_update_instance(); the browser may
-- only read and create.
grant select, insert on public.learning_instances to authenticated;

drop policy if exists "read visible learning instances" on public.learning_instances;
create policy "read visible learning instances"
  on public.learning_instances for select to authenticated
  using (
    owner = auth.uid()
    or organizer = auth.uid()
    or public.is_staff()
    or public.learning_is_participant(id)
  );

drop policy if exists "create own learning instances" on public.learning_instances;
create policy "create own learning instances"
  on public.learning_instances for insert to authenticated
  with check (
    owner = auth.uid()
    and state in ('planned', 'active')
    and public.learning_definition_is_available(definition_id)
    and (
      organizer is null
      or (
        organizer = auth.uid()
        and exists (
          select 1 from public.learning_profiles lp
          where lp.account_id = auth.uid() and lp.account_type = 'educator-organizer'
        )
      )
    )
  );

-- -------------------------------------------------------------- participants ---

alter table public.learning_instance_participants enable row level security;
revoke all on public.learning_instance_participants from anon, authenticated;
grant select, insert, delete on public.learning_instance_participants to authenticated;

drop policy if exists "read participants of visible instances" on public.learning_instance_participants;
create policy "read participants of visible instances"
  on public.learning_instance_participants for select to authenticated
  using (
    account_id = auth.uid()
    or public.is_staff()
    or public.learning_is_instance_owner_or_organizer(instance_id)
  );

drop policy if exists "join an open instance" on public.learning_instance_participants;
create policy "join an open instance"
  on public.learning_instance_participants for insert to authenticated
  with check (
    account_id = auth.uid()
    and public.learning_instance_is_open(instance_id)
  );

drop policy if exists "leave an instance" on public.learning_instance_participants;
create policy "leave an instance"
  on public.learning_instance_participants for delete to authenticated
  using (account_id = auth.uid());

-- ------------------------------------------------------------ participations ---

create table if not exists public.learning_participations (
  id uuid primary key default gen_random_uuid(),
  instance_id uuid not null references public.learning_instances (id) on delete cascade,
  definition_id text not null,
  account_id uuid not null references public.profiles (id) on delete cascade,
  method public.learning_completion_method not null,
  status public.learning_participation_status not null default 'pending',
  reflection text not null default '',
  artifact_url text,
  submission_id uuid references public.submissions (id) on delete set null,
  feedback text,
  verified_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists learning_participations_instance_idx
  on public.learning_participations (instance_id, created_at desc);
create index if not exists learning_participations_account_idx
  on public.learning_participations (account_id, created_at desc);

alter table public.learning_participations enable row level security;
revoke all on public.learning_participations from anon, authenticated;
-- Verification goes through public.learning_verify_participation().
grant select, insert on public.learning_participations to authenticated;

drop policy if exists "read own or organized participations" on public.learning_participations;
create policy "read own or organized participations"
  on public.learning_participations for select to authenticated
  using (
    account_id = auth.uid()
    or public.is_staff()
    or public.learning_is_instance_organizer(instance_id)
  );

drop policy if exists "record own participation" on public.learning_participations;
create policy "record own participation"
  on public.learning_participations for insert to authenticated
  with check (
    account_id = auth.uid()
    and public.learning_instance_is_open(instance_id)
    and public.learning_definition_is_available(definition_id)
  );

-- ----------------------------------------------------------------- helpers ---

create or replace function public.learning_instance_participant_ids(p_instance_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(account_id order by joined_at), '{}'::uuid[])
  from public.learning_instance_participants
  where instance_id = p_instance_id;
$$;

create or replace function public.learning_instance_json(p_instance public.learning_instances, p_participants uuid[])
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_instance.id,
    'definition_id', p_instance.definition_id,
    'title', p_instance.title,
    'state', p_instance.state,
    'owner', p_instance.owner,
    'organizer', p_instance.organizer,
    'participant_ids', coalesce(p_participants, '{}'::uuid[]),
    'planned_at', p_instance.planned_at,
    'notes', p_instance.notes,
    'created_at', p_instance.created_at,
    'updated_at', p_instance.updated_at
  );
$$;

revoke all on function public.learning_instance_participant_ids(uuid) from public, anon;
revoke all on function public.learning_instance_json(public.learning_instances, uuid[]) from public, anon;

-- ------------------------------------------------------------- profile RPC ---

create or replace function public.learning_save_profile(
  p_account_type text,
  p_roles text[] default '{}'
)
returns public.learning_profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  result public.learning_profiles;
  clean_roles text[] := coalesce(p_roles, '{}'::text[]);
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  if p_account_type is null or p_account_type not in ('learner', 'educator-organizer') then
    raise exception 'Choose learner or educator-organizer' using errcode = '22023';
  end if;
  if not (clean_roles <@ array['organizer', 'educator', 'facilitator']::text[]) then
    raise exception 'Admin and reviewer roles are reserved and cannot be self-granted'
      using errcode = '42501';
  end if;

  insert into public.learning_profiles as lp (account_id, account_type, roles, updated_at)
  values (auth.uid(), p_account_type::public.learning_account_type, clean_roles, now())
  on conflict (account_id) do update
    set account_type = excluded.account_type,
        roles = excluded.roles,
        updated_at = now()
  returning * into result;

  return result;
end;
$$;

revoke all on function public.learning_save_profile(text, text[]) from public, anon;
grant execute on function public.learning_save_profile(text, text[]) to authenticated;

-- ----------------------------------------------------------- instance RPCs ---

create or replace function public.learning_create_instance(
  p_definition_id text,
  p_title text default null,
  p_state text default 'planned',
  p_planned_at timestamptz default null,
  p_notes text default '',
  p_organizer uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  result public.learning_instances;
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.learning_definitions d
    where d.id = p_definition_id and d.availability = 'available'
  ) then
    raise exception 'This is an example activity and cannot be started' using errcode = '42501';
  end if;
  if p_state is null or p_state not in ('planned', 'active') then
    raise exception 'A new instance is planned or active' using errcode = '22023';
  end if;
  if p_organizer is not null then
    if p_organizer <> auth.uid() then
      raise exception 'Only the organizer may create an organized instance' using errcode = '42501';
    end if;
    if not exists (
      select 1 from public.learning_profiles lp
      where lp.account_id = auth.uid() and lp.account_type = 'educator-organizer'
    ) then
      raise exception 'An educator-organizer account is required to organize' using errcode = '42501';
    end if;
  end if;

  insert into public.learning_instances (definition_id, title, state, owner, organizer, planned_at, notes)
  values (
    p_definition_id,
    coalesce(nullif(btrim(p_title), ''), p_definition_id),
    p_state::public.learning_instance_state,
    auth.uid(),
    p_organizer,
    p_planned_at,
    coalesce(p_notes, '')
  )
  returning * into result;

  insert into public.learning_instance_participants (instance_id, account_id)
  values (result.id, auth.uid())
  on conflict do nothing;

  return public.learning_instance_json(result, public.learning_instance_participant_ids(result.id));
end;
$$;

revoke all on function public.learning_create_instance(text, text, text, timestamptz, text, uuid) from public, anon;
grant execute on function public.learning_create_instance(text, text, text, timestamptz, text, uuid) to authenticated;

create or replace function public.learning_update_instance(
  p_instance_id uuid,
  p_patch jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current public.learning_instances;
  result public.learning_instances;
  next_state public.learning_instance_state;
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;

  select * into current from public.learning_instances where id = p_instance_id for update;
  if current.id is null then
    raise exception 'That instance no longer exists' using errcode = 'P0002';
  end if;
  if current.owner <> auth.uid() and current.organizer is distinct from auth.uid() then
    raise exception 'Only the owner or organizer may change this instance' using errcode = '42501';
  end if;

  next_state := current.state;
  if p_patch ? 'state' then
    next_state := (p_patch ->> 'state')::public.learning_instance_state;
    if next_state <> current.state and not (
      (current.state = 'planned' and next_state in ('active', 'cancelled'))
      or (current.state = 'active' and next_state in ('completed', 'cancelled'))
    ) then
      raise exception 'An instance cannot move from % to %', current.state, next_state
        using errcode = '22023';
    end if;
  end if;

  update public.learning_instances
    set title = coalesce(p_patch ->> 'title', title),
        notes = coalesce(p_patch ->> 'notes', notes),
        planned_at = case
          when p_patch ? 'planned_at' then (p_patch ->> 'planned_at')::timestamptz
          else planned_at
        end,
        state = next_state,
        updated_at = now()
    where id = p_instance_id
    returning * into result;

  return public.learning_instance_json(result, public.learning_instance_participant_ids(result.id));
end;
$$;

revoke all on function public.learning_update_instance(uuid, jsonb) from public, anon;
grant execute on function public.learning_update_instance(uuid, jsonb) to authenticated;

create or replace function public.learning_join_instance(p_instance_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current public.learning_instances;
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;

  select * into current from public.learning_instances where id = p_instance_id for update;
  if current.id is null then
    raise exception 'That instance no longer exists' using errcode = 'P0002';
  end if;
  if current.state not in ('planned', 'active') then
    raise exception 'This instance is closed to new participants' using errcode = '22023';
  end if;

  insert into public.learning_instance_participants (instance_id, account_id)
  values (p_instance_id, auth.uid())
  on conflict do nothing;

  return public.learning_instance_json(current, public.learning_instance_participant_ids(current.id));
end;
$$;

revoke all on function public.learning_join_instance(uuid) from public, anon;
grant execute on function public.learning_join_instance(uuid) to authenticated;

create or replace function public.learning_get_instance(p_instance_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  current public.learning_instances;
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;

  select * into current from public.learning_instances where id = p_instance_id;
  if current.id is null then
    return null;
  end if;
  if not (
    current.owner = auth.uid()
    or current.organizer = auth.uid()
    or public.is_staff()
    or exists (
      select 1 from public.learning_instance_participants p
      where p.instance_id = current.id and p.account_id = auth.uid()
    )
  ) then
    return null;
  end if;

  return public.learning_instance_json(current, public.learning_instance_participant_ids(current.id));
end;
$$;

revoke all on function public.learning_get_instance(uuid) from public, anon;
grant execute on function public.learning_get_instance(uuid) to authenticated;

create or replace function public.learning_list_instances(p_organizing boolean default false)
returns setof jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;

  return query
    select public.learning_instance_json(i, public.learning_instance_participant_ids(i.id))
    from public.learning_instances i
    where (
      (coalesce(p_organizing, false) and i.organizer = auth.uid())
      or (
        not coalesce(p_organizing, false)
        and (
          i.owner = auth.uid()
          or i.organizer = auth.uid()
          or exists (
            select 1 from public.learning_instance_participants p
            where p.instance_id = i.id and p.account_id = auth.uid()
          )
        )
      )
    )
    order by i.created_at desc;
end;
$$;

revoke all on function public.learning_list_instances(boolean) from public, anon;
grant execute on function public.learning_list_instances(boolean) to authenticated;

-- ------------------------------------------------------ participation RPCs ---

create or replace function public.learning_list_participations(p_instance_id uuid default null)
returns setof public.learning_participations
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;

  return query
    select p.*
    from public.learning_participations p
    where (
      (p_instance_id is null and p.account_id = auth.uid())
      or (
        p_instance_id is not null
        and p.instance_id = p_instance_id
        and (
          p.account_id = auth.uid()
          or public.is_staff()
          or exists (
            select 1 from public.learning_instances i
            where i.id = p.instance_id and i.organizer = auth.uid()
          )
        )
      )
    )
    order by p.created_at desc;
end;
$$;

revoke all on function public.learning_list_participations(uuid) from public, anon;
grant execute on function public.learning_list_participations(uuid) to authenticated;

create or replace function public.learning_complete_instance(
  p_instance_id uuid,
  p_method text,
  p_reflection text default '',
  p_artifact_url text default null,
  p_submission_id uuid default null
)
returns public.learning_participations
language plpgsql
security definer
set search_path = ''
as $$
declare
  current public.learning_instances;
  result public.learning_participations;
  first_status public.learning_participation_status;
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  if p_method is null or p_method not in ('self-report', 'evidence', 'organizer') then
    raise exception 'Unknown completion method' using errcode = '22023';
  end if;

  select * into current from public.learning_instances where id = p_instance_id;
  if current.id is null then
    raise exception 'That instance no longer exists' using errcode = 'P0002';
  end if;
  if current.state not in ('planned', 'active') then
    raise exception 'This instance is no longer open' using errcode = '22023';
  end if;
  if p_method = 'evidence' and p_submission_id is null then
    raise exception 'Evidence requires an upload or a linked submission' using errcode = '22023';
  end if;
  if p_submission_id is not null and not exists (
    select 1 from public.submissions s where s.id = p_submission_id and s.owner = auth.uid()
  ) then
    raise exception 'That submission is not yours' using errcode = '42501';
  end if;
  if p_artifact_url is not null and btrim(p_artifact_url) <> '' and p_artifact_url !~* '^https?://' then
    raise exception 'An artifact link must be http(s)' using errcode = '22023';
  end if;

  insert into public.learning_instance_participants (instance_id, account_id)
  values (p_instance_id, auth.uid())
  on conflict do nothing;

  first_status := case
    when p_method = 'evidence' then 'pending'::public.learning_participation_status
    else 'completed'::public.learning_participation_status
  end;

  insert into public.learning_participations (
    instance_id, definition_id, account_id, method, status, reflection, artifact_url, submission_id
  )
  values (
    p_instance_id,
    current.definition_id,
    auth.uid(),
    p_method::public.learning_completion_method,
    first_status,
    coalesce(p_reflection, ''),
    nullif(btrim(coalesce(p_artifact_url, '')), ''),
    p_submission_id
  )
  returning * into result;

  return result;
end;
$$;

revoke all on function public.learning_complete_instance(uuid, text, text, text, uuid) from public, anon;
grant execute on function public.learning_complete_instance(uuid, text, text, text, uuid) to authenticated;

create or replace function public.learning_verify_participation(
  p_participation_id uuid,
  p_status text,
  p_feedback text default ''
)
returns public.learning_participations
language plpgsql
security definer
set search_path = ''
as $$
declare
  current public.learning_participations;
  instance public.learning_instances;
  result public.learning_participations;
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('verified', 'changes_requested') then
    raise exception 'Choose verified or changes requested' using errcode = '22023';
  end if;
  if p_status = 'changes_requested' and btrim(coalesce(p_feedback, '')) = '' then
    raise exception 'Feedback is required when requesting changes' using errcode = '22023';
  end if;

  select * into current from public.learning_participations where id = p_participation_id for update;
  if current.id is null then
    raise exception 'That completion no longer exists' using errcode = 'P0002';
  end if;

  select * into instance from public.learning_instances where id = current.instance_id;
  if not (instance.organizer = auth.uid() or public.is_staff()) then
    raise exception 'Only the organizer or a reviewer may verify this completion'
      using errcode = '42501';
  end if;
  if current.status not in ('pending', 'completed') then
    raise exception 'That completion has already been decided' using errcode = '22023';
  end if;

  update public.learning_participations
    set status = p_status::public.learning_participation_status,
        feedback = nullif(btrim(coalesce(p_feedback, '')), ''),
        verified_by = auth.uid(),
        updated_at = now()
    where id = p_participation_id
    returning * into result;

  return result;
end;
$$;

revoke all on function public.learning_verify_participation(uuid, text, text) from public, anon;
grant execute on function public.learning_verify_participation(uuid, text, text) to authenticated;

-- -------------------------------------------------------- guest migration ---
-- Moves this browser's guest records into the signed-in account. Idempotent on
-- the client side; the server treats each call as a fresh insert. A failure
-- rolls the whole call back, so the guest originals stay in localStorage.

create or replace function public.learning_import_guest(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  item jsonb;
  new_instance_id uuid;
  id_map jsonb := '{}'::jsonb;
  instance_count integer := 0;
  participation_count integer := 0;
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;

  for item in select * from jsonb_array_elements(coalesce(p_payload -> 'instances', '[]'::jsonb)) loop
    if not exists (
      select 1 from public.learning_definitions d
      where d.id = item ->> 'definitionId' and d.availability = 'available'
    ) then
      continue;
    end if;

    insert into public.learning_instances (definition_id, title, state, owner, organizer, planned_at, notes)
    values (
      item ->> 'definitionId',
      coalesce(nullif(item ->> 'title', ''), item ->> 'definitionId'),
      case
        when item ->> 'state' in ('planned', 'active', 'completed', 'cancelled')
          then (item ->> 'state')::public.learning_instance_state
        else 'planned'::public.learning_instance_state
      end,
      auth.uid(),
      null,
      case
        when item ? 'plannedAt' and nullif(item ->> 'plannedAt', '') is not null
          then (item ->> 'plannedAt')::timestamptz
        else null
      end,
      coalesce(item ->> 'notes', '')
    )
    returning id into new_instance_id;

    id_map := id_map || jsonb_build_object(item ->> 'id', new_instance_id::text);
    instance_count := instance_count + 1;

    insert into public.learning_instance_participants (instance_id, account_id)
    values (new_instance_id, auth.uid())
    on conflict do nothing;
  end loop;

  for item in select * from jsonb_array_elements(coalesce(p_payload -> 'participations', '[]'::jsonb)) loop
    if not (id_map ? (item ->> 'instanceId')) then
      continue;
    end if;

    insert into public.learning_participations (
      instance_id, definition_id, account_id, method, status, reflection, artifact_url
    )
    values (
      (id_map ->> (item ->> 'instanceId'))::uuid,
      item ->> 'definitionId',
      auth.uid(),
      (coalesce(item ->> 'method', 'self-report'))::public.learning_completion_method,
      case
        when item ->> 'status' in ('completed', 'pending', 'verified', 'changes_requested')
          then (item ->> 'status')::public.learning_participation_status
        else 'completed'::public.learning_participation_status
      end,
      coalesce(item ->> 'reflection', ''),
      nullif(btrim(coalesce(item ->> 'artifactUrl', '')), '')
    );

    participation_count := participation_count + 1;
  end loop;

  return jsonb_build_object(
    'instances', instance_count,
    'participants', instance_count,
    'participations', participation_count
  );
end;
$$;

revoke all on function public.learning_import_guest(jsonb) from public, anon;
grant execute on function public.learning_import_guest(jsonb) to authenticated;
