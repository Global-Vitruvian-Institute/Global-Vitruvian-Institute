-- Unapplied learning schema. The published Markdown catalog is authoritative.
-- Deployment must publish its validated enforcement projection to learning_definitions
-- with the service role. No duplicated catalog seed; an empty registry fails closed.
-- Qualifications are retained as metadata, not start/credential gates.
create table public.learning_definitions (
  id text primary key,
  availability text not null check (availability in ('available','example')),
  access text not null default 'public' check (access in ('public','restricted')),
  start text not null default 'public' check (start in ('public','account','organizer')),
  coordination text not null default 'independent' check (coordination in ('independent','organized')),
  completion_methods text[] not null check (cardinality(completion_methods)>0 and completion_methods <@ array['self-report','evidence','organizer']::text[]),
  required_acknowledgements text[] not null default '{}',
  qualification_ids text[] not null default '{}'
);
create table public.learning_profiles (
  account_id uuid primary key references public.profiles(id) on delete cascade,
  account_type text not null default 'learner' check (account_type in ('learner','educator-organizer')),
  roles text[] not null default '{}' check (roles <@ array['organizer','educator','facilitator']::text[]),
  updated_at timestamptz not null default now()
);
create table public.learning_qualifications (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.profiles(id) on delete cascade,
  qualification_id text not null,
  issued_by uuid references public.profiles(id),
  issued_at timestamptz not null default now(),
  unique(account_id,qualification_id)
);
create table public.learning_instances (
  id uuid primary key default gen_random_uuid(),
  definition_id text not null references public.learning_definitions(id),
  title text not null,
  state text not null default 'planned' check (state in ('planned','active','completed','cancelled')),
  owner uuid not null references public.profiles(id) on delete cascade,
  organizer uuid references public.profiles(id),
  planned_at timestamptz,
  notes text not null default '',
  acknowledged_requirements text[] not null default '{}',
  guest_source text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(owner,guest_source),
  unique(id,definition_id),
  check (organizer is null or organizer=owner)
);
create table public.learning_instance_participants (
  instance_id uuid not null references public.learning_instances(id) on delete cascade,
  account_id uuid not null references public.profiles(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key(instance_id,account_id)
);
create table public.learning_participations (
  id uuid primary key default gen_random_uuid(),
  instance_id uuid not null,
  definition_id text not null,
  account_id uuid not null,
  method text not null check (method in ('self-report','evidence','organizer')),
  status text not null check (status in ('completed','pending','verified','changes_requested')),
  reflection text not null default '',
  artifact_url text check (artifact_url is null or artifact_url ~* '^https?://[^[:space:]/?#]+[^[:space:]]*$'),
  submission_id uuid references public.submissions(id),
  feedback text,
  verified_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key(instance_id,definition_id) references public.learning_instances(id,definition_id),
  foreign key(instance_id,account_id) references public.learning_instance_participants(instance_id,account_id),
  unique(instance_id,account_id),
  check (verified_by is null or verified_by<>account_id),
  check (method<>'evidence' or artifact_url is not null or submission_id is not null),
  check (status<>'completed' or method='self-report'),
  check (status not in ('verified','changes_requested') or verified_by is not null)
);
create index on public.learning_instances(owner);
create index on public.learning_instances(organizer);
create index on public.learning_instance_participants(account_id);
create index on public.learning_participations(account_id);

-- No browser table mutations: all writes are authorized RPCs. Security-definer
-- helpers are private unless explicitly granted at the end of this migration.
create function public.learning_can_read(p_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select auth.uid() is not null and exists(select 1 from public.learning_instances i where i.id=p_id and
 (i.owner=auth.uid() or i.organizer=auth.uid() or public.is_staff() or exists
 (select 1 from public.learning_instance_participants p where p.instance_id=i.id and p.account_id=auth.uid())));
$$;
create function public.learning_can_review(p_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select auth.uid() is not null and (public.is_staff() or exists(select 1 from public.learning_instances where id=p_id and organizer=auth.uid()));
$$;
alter table public.learning_definitions enable row level security;
alter table public.learning_profiles enable row level security;
alter table public.learning_qualifications enable row level security;
alter table public.learning_instances enable row level security;
alter table public.learning_instance_participants enable row level security;
alter table public.learning_participations enable row level security;
revoke all on public.learning_definitions,public.learning_profiles,public.learning_qualifications,public.learning_instances,public.learning_instance_participants,public.learning_participations from public,anon,authenticated;
grant select on public.learning_definitions to anon,authenticated;
grant select on public.learning_profiles,public.learning_qualifications,public.learning_instances,public.learning_instance_participants,public.learning_participations to authenticated;
create policy definitions_public on public.learning_definitions for select using(true);
create policy profile_private on public.learning_profiles for select to authenticated using(account_id=auth.uid());
create policy qualifications_private on public.learning_qualifications for select to authenticated using(account_id=auth.uid() or public.is_staff());
create policy instances_private on public.learning_instances for select to authenticated using(public.learning_can_read(id));
create policy participants_private on public.learning_instance_participants for select to authenticated using(account_id=auth.uid() or public.learning_can_review(instance_id));
create policy participations_private on public.learning_participations for select to authenticated using(account_id=auth.uid() or public.learning_can_review(instance_id));

create function public.learning_assert_start(p_definition text,p_organizer uuid,p_ack text[],p_guest boolean default false)
returns void language plpgsql security definer set search_path='' as $$
declare d public.learning_definitions;
begin
 select * into d from public.learning_definitions where id=p_definition;
 if d.id is null or d.availability<>'available' then raise exception 'Activity unavailable' using errcode='42501'; end if;
 -- No restricted-admission allowlist is defined; signed-in is not admission.
 if d.access<>'public' then raise exception 'Restricted admission not configured' using errcode='42501'; end if;
 if p_guest and (d.start<>'public' or p_organizer is not null) then
 raise exception 'Guest activity must allow public start without an organizer' using errcode='42501'; end if;
 if not (d.required_acknowledgements <@ coalesce(p_ack,'{}')) then raise exception 'Required acknowledgements missing' using errcode='22023'; end if;
 if d.start='organizer' and p_organizer is null then raise exception 'Organizer required' using errcode='42501'; end if;
 if p_organizer is not null and (p_organizer<>auth.uid() or not exists(select 1 from public.learning_profiles where account_id=auth.uid() and
 (account_type='educator-organizer' or roles && array['organizer','educator','facilitator']::text[]))) then
 raise exception 'Organizer capability required' using errcode='42501'; end if;
end $$;
create function public.learning_instance_json(p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select to_jsonb(i)-'guest_source' || jsonb_build_object('participant_ids',coalesce((select jsonb_agg(p.account_id order by p.joined_at)
 from public.learning_instance_participants p where p.instance_id=i.id and
 (p.account_id=auth.uid() or public.learning_can_review(i.id))), '[]'::jsonb)) from public.learning_instances i where id=p_id;
$$;
create function public.learning_save_profile(p_account_type text,p_roles text[] default '{}',p_expected_account_id uuid default auth.uid()) returns public.learning_profiles
language plpgsql security definer set search_path='' as $$
declare r public.learning_profiles;
begin
 if auth.uid() is null or p_expected_account_id is distinct from auth.uid() then raise exception 'Account changed' using errcode='42501'; end if;
 insert into public.learning_profiles(account_id,account_type,roles) values(auth.uid(),p_account_type,coalesce(p_roles,'{}'))
 on conflict(account_id) do update set account_type=excluded.account_type,roles=excluded.roles,updated_at=now() returning * into r;
 return r;
end $$;
create function public.learning_create_instance(p_definition_id text,p_title text default null,p_state text default 'planned',p_planned_at timestamptz default null,p_notes text default '',p_organizer uuid default null,p_acknowledged_requirements text[] default '{}',p_expected_account_id uuid default auth.uid()) returns jsonb
language plpgsql security definer set search_path='' as $$
declare r public.learning_instances;
begin
 if auth.uid() is null or p_expected_account_id is distinct from auth.uid() then raise exception 'Account changed' using errcode='42501'; end if;
 perform public.learning_assert_start(p_definition_id,p_organizer,p_acknowledged_requirements);
 if p_state is null or p_state not in ('planned','active') then raise exception 'Invalid initial state' using errcode='22023'; end if;
 insert into public.learning_instances(definition_id,title,state,owner,organizer,planned_at,notes,acknowledged_requirements)
 values(p_definition_id,coalesce(p_title,p_definition_id),p_state,auth.uid(),p_organizer,p_planned_at,coalesce(p_notes,''),coalesce(p_acknowledged_requirements,'{}')) returning * into r;
 insert into public.learning_instance_participants(instance_id,account_id) values(r.id,auth.uid());
 return public.learning_instance_json(r.id);
end $$;
create function public.learning_get_instance(p_instance_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select public.learning_instance_json(p_instance_id) where public.learning_can_read(p_instance_id);
$$;
create function public.learning_list_instances(p_organizing boolean default false) returns setof jsonb
language sql stable security definer set search_path='' as $$
 select public.learning_instance_json(i.id) from public.learning_instances i where auth.uid() is not null and
 ((p_organizing and i.organizer=auth.uid()) or (not p_organizing and (i.owner=auth.uid() or exists
 (select 1 from public.learning_instance_participants p where p.instance_id=i.id and p.account_id=auth.uid())))) order by i.created_at desc;
$$;
-- Deliberately definer: a non-member cannot SELECT the private instance.
-- Authenticated-only, public/open organized invitations, five scoped fields.
create function public.learning_get_join_preview(p_instance_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',i.id,'definitionId',i.definition_id,'title',i.title,'state',i.state,'plannedAt',i.planned_at)
 from public.learning_instances i join public.learning_definitions d on d.id=i.definition_id
 where auth.uid() is not null and i.id=p_instance_id and i.organizer is not null and i.state in ('planned','active') and d.availability='available' and d.access='public';
$$;
create function public.learning_join_instance(p_instance_id uuid,p_acknowledged_requirements text[] default '{}',p_expected_account_id uuid default auth.uid()) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or p_expected_account_id is distinct from auth.uid() then raise exception 'Account changed' using errcode='42501'; end if;
 perform 1 from public.learning_instances where id=p_instance_id for update;
 if public.learning_get_join_preview(p_instance_id) is null then raise exception 'Invitation unavailable' using errcode='42501'; end if;
 if not exists(select 1 from public.learning_instances i join public.learning_definitions d on d.id=i.definition_id where i.id=p_instance_id
 and d.required_acknowledgements <@ coalesce(p_acknowledged_requirements,'{}')) then raise exception 'Required join acknowledgements missing' using errcode='22023'; end if;
 insert into public.learning_instance_participants(instance_id,account_id) values(p_instance_id,auth.uid()) on conflict do nothing;
 return public.learning_instance_json(p_instance_id);
end $$;
create function public.learning_update_instance(p_instance_id uuid,p_patch jsonb default '{}',p_expected_account_id uuid default auth.uid()) returns jsonb
language plpgsql security definer set search_path='' as $$
declare i public.learning_instances; s text;
begin
 if auth.uid() is null or p_expected_account_id is distinct from auth.uid() then raise exception 'Account changed' using errcode='42501'; end if;
 select * into i from public.learning_instances where id=p_instance_id for update;
 if auth.uid() is null or coalesce(i.organizer,i.owner) is distinct from auth.uid() then raise exception 'Only session controller may update' using errcode='42501'; end if;
 if p_patch-'title'-'notes'-'planned_at'-'state'<>'{}'::jsonb then raise exception 'Unknown instance patch field'; end if;
 s:=case when p_patch ? 'state' then p_patch->>'state' else i.state end;
 if s is null or not (s=i.state or (i.state='planned' and s in ('active','cancelled')) or (i.state='active' and s in ('completed','cancelled'))) then raise exception 'Invalid transition' using errcode='22023'; end if;
 update public.learning_instances set title=coalesce(p_patch->>'title',title),notes=coalesce(p_patch->>'notes',notes),state=s,
 planned_at=case when p_patch ? 'planned_at' then (p_patch->>'planned_at')::timestamptz else planned_at end,updated_at=now() where id=i.id;
 return public.learning_instance_json(i.id);
end $$;
create function public.learning_list_participations(p_instance_id uuid default null) returns setof public.learning_participations
language sql stable security definer set search_path='' as $$
 select p.* from public.learning_participations p where auth.uid() is not null and
 (p_instance_id is null or p.instance_id=p_instance_id) and (p.account_id=auth.uid() or (p_instance_id is not null and public.learning_can_review(p.instance_id))) order by p.created_at desc;
$$;
create function public.learning_complete_instance(p_instance_id uuid,p_method text,p_reflection text default '',p_artifact_url text default null,p_submission_id uuid default null,p_expected_account_id uuid default auth.uid()) returns public.learning_participations
language plpgsql security definer set search_path='' as $$
declare i public.learning_instances; d public.learning_definitions; r public.learning_participations; old public.learning_participations;
begin
 if auth.uid() is null or p_expected_account_id is distinct from auth.uid() then raise exception 'Account changed' using errcode='42501'; end if;
 select * into i from public.learning_instances where id=p_instance_id for update;
 if auth.uid() is null or not exists(select 1 from public.learning_instance_participants where instance_id=i.id and account_id=auth.uid()) then raise exception 'Membership required' using errcode='42501'; end if;
 -- Existing members may report/resubmit after the session ends; joining is
 -- closed separately. Cancellation, not another member's completion, blocks it.
 if i.state='cancelled' then raise exception 'Instance cancelled' using errcode='22023'; end if;
 select * into d from public.learning_definitions where id=i.definition_id;
 if d.availability<>'available' or p_method is null or not (p_method=any(d.completion_methods)) then raise exception 'Method unavailable' using errcode='22023'; end if;
 if p_submission_id is not null and not exists(select 1 from public.submissions where id=p_submission_id and owner=auth.uid() and note_id=i.definition_id) then raise exception 'Submission must belong to participant and activity' using errcode='42501'; end if;
 select * into old from public.learning_participations where instance_id=i.id and account_id=auth.uid() for update;
 if old.id is not null and old.status<>'changes_requested' then raise exception 'Already completed' using errcode='23505'; end if;
 insert into public.learning_participations(instance_id,definition_id,account_id,method,status,reflection,artifact_url,submission_id)
 values(i.id,i.definition_id,auth.uid(),p_method,case when p_method='self-report' then 'completed' else 'pending' end,coalesce(p_reflection,''),nullif(btrim(p_artifact_url),''),p_submission_id)
 on conflict(instance_id,account_id) do update set method=excluded.method,status=excluded.status,reflection=excluded.reflection,artifact_url=excluded.artifact_url,submission_id=excluded.submission_id,feedback=null,verified_by=null,updated_at=now() returning * into r;
 return r;
end $$;
create function public.learning_verify_participation(p_participation_id uuid,p_status text,p_feedback text default '',p_expected_account_id uuid default auth.uid()) returns public.learning_participations
language plpgsql security definer set search_path='' as $$
declare r public.learning_participations;
begin
 if auth.uid() is null or p_expected_account_id is distinct from auth.uid() then raise exception 'Account changed' using errcode='42501'; end if;
 select * into r from public.learning_participations where id=p_participation_id for update;
 if auth.uid() is null or r.id is null or r.account_id=auth.uid() or not public.learning_can_review(r.instance_id) then raise exception 'Verification forbidden' using errcode='42501'; end if;
 if p_status is null or p_status not in ('verified','changes_requested') or r.status not in ('pending','completed') then raise exception 'Invalid verification transition' using errcode='22023'; end if;
 if p_status='changes_requested' and btrim(coalesce(p_feedback,''))='' then raise exception 'Feedback required' using errcode='22023'; end if;
 update public.learning_participations set status=p_status,feedback=nullif(btrim(p_feedback),''),verified_by=auth.uid(),updated_at=now() where id=r.id returning * into r;
 return r;
end $$;

-- Issued staff have a review queue for independent evidence with no organizer.
create function public.learning_list_review_queue() returns setof public.learning_participations
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or not public.is_staff() then raise exception 'Issued reviewer required' using errcode='42501'; end if;
 return query select p.* from public.learning_participations p
 where p.status='pending' and p.account_id<>auth.uid() order by p.created_at;
end $$;

-- Evidence sharing is tied to a valid learning participation, never a broad
-- organizer grant on legacy submissions, profiles, or storage path prefixes.
create function public.learning_can_read_evidence(p_submission_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select auth.uid() is not null and exists (
  select 1 from public.learning_participations p
  join public.submissions s on s.id=p.submission_id and s.owner=p.account_id and s.note_id=p.definition_id
  where p.submission_id=p_submission_id
   and (p.account_id=auth.uid() or public.learning_can_review(p.instance_id)));
$$;
create function public.learning_get_evidence_reference(p_participation_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare p public.learning_participations;
begin
 select * into p from public.learning_participations where id=p_participation_id;
 if auth.uid() is null or p.id is null or not (p.account_id=auth.uid() or public.learning_can_review(p.instance_id)) then
  raise exception 'Evidence access forbidden' using errcode='42501';
 end if;
 if p.submission_id is not null and not exists (
  select 1 from public.submissions s where s.id=p.submission_id and s.owner=p.account_id and s.note_id=p.definition_id) then
  raise exception 'Invalid linked submission' using errcode='42501';
 end if;
 return jsonb_build_object('submission_id',p.submission_id);
end $$;
create policy learning_linked_evidence_read on public.evidence for select to authenticated
 using (public.learning_can_read_evidence(submission_id));
create policy learning_linked_storage_read on storage.objects for select to authenticated
 using (bucket_id='evidence' and exists (
  select 1 from public.evidence e where e.object_path=storage.objects.name
   and public.learning_can_read_evidence(e.submission_id)));

-- Stable guest source keys survive an HTTP timeout after commit. Retries never
-- overwrite existing account work or reuse another account's imported ids.
create function public.learning_import_guest(p_payload jsonb,p_expected_account_id uuid default auth.uid()) returns jsonb
language plpgsql security definer set search_path='' as $$
declare item jsonb; part jsonb; i public.learning_instances; d public.learning_definitions; source text; n int:=0; m int:=0; ack text[];
begin
 if auth.uid() is null or p_expected_account_id is distinct from auth.uid() then raise exception 'Account changed' using errcode='42501'; end if;
 if jsonb_typeof(p_payload->'instances') is distinct from 'array' or jsonb_typeof(p_payload->'participations') is distinct from 'array' then raise exception 'Invalid import'; end if;
 -- Serialize same-account imports including timeout retries and duplicate keys.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(auth.uid()::text,0));
 for item in select value from jsonb_array_elements(p_payload->'instances') loop
  source:=item->>'id';
  if source is null or source='' or nullif(item->>'organizerId','') is not null then raise exception 'Invalid guest identity or organizer'; end if;
  ack:=array(select jsonb_array_elements_text(coalesce(item->'acknowledgedRequirements','[]')));
  perform public.learning_assert_start(item->>'definitionId',null,ack,true);
  select * into d from public.learning_definitions where id=item->>'definitionId';
  insert into public.learning_instances(definition_id,title,state,owner,planned_at,notes,acknowledged_requirements,guest_source)
  values(d.id,coalesce(item->>'title',d.id),item->>'state',auth.uid(),nullif(item->>'plannedAt','')::timestamptz,coalesce(item->>'notes',''),ack,source)
  on conflict(owner,guest_source) do nothing;
  select * into i from public.learning_instances where owner=auth.uid() and guest_source=source;
  if i.definition_id<>d.id or i.title is distinct from coalesce(item->>'title',d.id)
   or i.state is distinct from item->>'state' or i.notes is distinct from coalesce(item->>'notes','')
   or i.planned_at is distinct from nullif(item->>'plannedAt','')::timestamptz
   or i.acknowledged_requirements is distinct from ack or i.organizer is not null then
   raise exception 'Import conflicts with existing account work; guest work retained' using errcode='23505'; end if;
  insert into public.learning_instance_participants(instance_id,account_id) values(i.id,auth.uid()) on conflict do nothing;
  n:=n+1;
 end loop;
 for part in select value from jsonb_array_elements(p_payload->'participations') loop
  select * into i from public.learning_instances where owner=auth.uid() and guest_source=part->>'instanceId';
  if i.id is null or not exists(select 1 from jsonb_array_elements(p_payload->'instances') x where x->>'id'=part->>'instanceId') or i.definition_id is distinct from part->>'definitionId' then raise exception 'Invalid participation instance'; end if;
  select * into d from public.learning_definitions where id=i.definition_id;
  if part->>'method' is null or not (part->>'method'=any(d.completion_methods)) or nullif(part->>'submissionId','') is not null then raise exception 'Invalid imported completion'; end if;
  insert into public.learning_participations(instance_id,definition_id,account_id,method,status,reflection,artifact_url)
  values(i.id,i.definition_id,auth.uid(),part->>'method',case when part->>'method'='self-report' then 'completed' else 'pending' end,coalesce(part->>'reflection',''),nullif(btrim(part->>'artifactUrl'),''))
  on conflict(instance_id,account_id) do nothing;
  if exists(select 1 from public.learning_participations p where p.instance_id=i.id and p.account_id=auth.uid() and
   (p.method is distinct from part->>'method' or p.reflection is distinct from coalesce(part->>'reflection','')
   or p.artifact_url is distinct from nullif(btrim(part->>'artifactUrl'),'') or p.submission_id is not null
   or p.status is distinct from case when part->>'method'='self-report' then 'completed' else 'pending' end)) then
   raise exception 'Import conflicts with existing account completion; guest work retained' using errcode='23505'; end if;
  m:=m+1;
 end loop;
 return jsonb_build_object('instances',n,'participants',n,'participations',m);
end $$;

-- Default PostgreSQL EXECUTE is PUBLIC, including security-definer functions.
-- Revoke every learning function, then expose only the authorized API/helpers
-- required by RLS. In particular learning_instance_json is never callable.
do $$ declare f record; begin
 for f in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'learning_%' loop
 execute format('revoke all on function %s from public,anon,authenticated',f.signature);
 end loop;
end $$;
grant execute on function public.learning_list_review_queue(),public.learning_can_read_evidence(uuid),public.learning_get_evidence_reference(uuid),public.learning_can_read(uuid),public.learning_can_review(uuid),public.learning_save_profile(text,text[],uuid),public.learning_create_instance(text,text,text,timestamptz,text,uuid,text[],uuid),public.learning_get_instance(uuid),public.learning_list_instances(boolean),public.learning_get_join_preview(uuid),public.learning_join_instance(uuid,text[],uuid),public.learning_update_instance(uuid,jsonb,uuid),public.learning_list_participations(uuid),public.learning_complete_instance(uuid,text,text,text,uuid,uuid),public.learning_verify_participation(uuid,text,text,uuid),public.learning_import_guest(jsonb,uuid) to authenticated;
