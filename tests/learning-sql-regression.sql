-- Only run in the disposable cluster created by learning-sql.test.mjs.
create role anon;
create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
grant usage on schema auth to anon,authenticated;
create table public.profiles(id uuid primary key,role text default 'participant');
create table public.submissions(id uuid primary key,owner uuid references public.profiles(id),note_id text);
create schema storage;
create table public.evidence(id uuid primary key,submission_id uuid references public.submissions(id),object_path text unique,name text,mime text,size_bytes bigint);
create table storage.objects(id uuid primary key,bucket_id text,name text);
alter table public.evidence enable row level security;
alter table storage.objects enable row level security;
alter table public.submissions enable row level security;
alter table public.profiles enable row level security;
grant usage on schema storage to authenticated;
grant select on public.evidence,storage.objects,public.submissions,public.profiles to authenticated;
create policy own_submission on public.submissions for select to authenticated using(owner=auth.uid());
create policy own_profile on public.profiles for select to authenticated using(id=auth.uid());
create function public.is_staff() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.profiles where id=auth.uid() and role in ('admin','reviewer')) $$;
\ir ../supabase/migrations/20261201000006_learning_platform.sql
-- Synthetic fixtures, not published activities or policy claims.
insert into public.profiles(id) values('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002'),('00000000-0000-0000-0000-000000000003');
insert into public.learning_definitions(id,availability,completion_methods) values('test-public','available',array['self-report','evidence','organizer']),('test-example','example',array['self-report']);
insert into public.learning_definitions(id,availability,completion_methods,start,access,required_acknowledgements)
 values('test-restricted','available',array['organizer'],'organizer','restricted',array['agree']);
insert into public.submissions values('10000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000001','test-public');

create function public.assert_true(ok boolean) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'REGRESSION: assertion false or null'; end if; end $$;
create function public.expect_denied(command text) returns void language plpgsql as $$
begin
 begin execute command; exception when others then return; end;
 raise exception 'SECURITY REGRESSION: unexpectedly allowed: %',command;
end $$;
grant execute on function public.expect_denied(text) to authenticated;
create function public.expect_account_changed(command text) returns void language plpgsql as $$
begin
 begin execute command;
 exception when insufficient_privilege then
  if sqlerrm='Account changed' then return; end if;
  raise;
 end;
 raise exception 'Account boundary unexpectedly allowed: %',command;
end $$;
grant execute on function public.expect_account_changed(text) to authenticated;
set role authenticated;
select set_config('test.uid','00000000-0000-0000-0000-000000000001',false);
select public.expect_denied($q$select public.learning_save_profile('learner',array['admin'])$q$);
select public.expect_denied($q$select public.learning_list_review_queue()$q$);
select public.expect_denied($q$select public.learning_create_instance('test-example')$q$);
select public.expect_denied($q$select public.learning_create_instance('test-restricted')$q$);
select public.expect_denied($q$insert into public.learning_instances(definition_id,title,owner) values('test-public','forged',auth.uid())$q$);
select public.expect_denied($q$select public.learning_instance_json('00000000-0000-0000-0000-000000000001')$q$);
select public.expect_denied($q$select public.learning_assert_start('test-public',null,'{}')$q$);
select public.learning_save_profile('learner',array['organizer']);
select public.expect_denied($q$select public.learning_create_instance('test-restricted',p_organizer=>auth.uid())$q$);
select public.expect_denied($q$select public.learning_create_instance('test-restricted',p_organizer=>auth.uid(),p_acknowledged_requirements=>array['agree'])$q$);
reset role;
-- A pre-existing restricted session is also not an open invitation.
insert into public.learning_instances(definition_id,title,owner,organizer) values('test-restricted','Restricted','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000001') returning jsonb_build_object('id',id) as restricted \gset
insert into public.learning_definitions(id,availability,completion_methods,coordination,qualification_ids) values('test-coordination','available',array['self-report'],'organized',array['metadata-only']);
set role authenticated;
select public.learning_create_instance('test-coordination');
select public.learning_create_instance('test-public',p_organizer=>auth.uid(),p_state=>'active',p_notes=>'PRIVATE') as session \gset
select (:'session'::jsonb->>'id') as instance_id \gset
select to_jsonb(public.learning_complete_instance(:'instance_id','organizer')) as owner_completion \gset
select (:'owner_completion'::jsonb->>'id') as owner_part_id \gset
select public.expect_denied(format('select public.learning_verify_participation(%L,''verified'')',:'owner_part_id'));
select public.expect_denied(format('select public.learning_complete_instance(%L,''self-report'')',:'instance_id'));

select set_config('test.uid','00000000-0000-0000-0000-000000000002',false);
do $$ begin
 if (select count(*) from public.learning_instances)<>0 then raise exception 'RLS instance leak'; end if;
 if (select count(*) from public.learning_instance_participants)<>0 then raise exception 'RLS participant leak'; end if;
 if (select count(*) from public.learning_participations)<>0 then raise exception 'RLS completion leak'; end if;
end $$;
select public.expect_denied(format('select public.learning_complete_instance(%L,''self-report'')',:'instance_id'));
select public.expect_denied($q$select public.learning_create_instance('test-coordination',p_organizer=>auth.uid())$q$);
select public.learning_create_instance('test-coordination');
select public.expect_denied(format('select public.learning_join_instance(%L)',:'restricted'::jsonb->>'id'));
-- Assert the direct non-member RPC, not a nullable \gset variable.
select public.assert_true(public.learning_get_join_preview(:'instance_id') is not null);
select public.learning_get_join_preview(:'instance_id') as preview \gset
select public.assert_true(:'preview'::jsonb = jsonb_build_object('id',:'instance_id','definitionId','test-public','title','test-public','state','active','plannedAt',null));
select public.learning_get_instance(:'instance_id') is null as private_before_join \gset
\if :private_before_join
\else
 \quit 1
\endif
do $$ begin
 if public.learning_get_instance('00000000-0000-0000-0000-000000000001') is not null then raise exception 'Private instance leak'; end if;
end $$;
reset role;
update public.learning_definitions set required_acknowledgements=array['join-agree'] where id='test-public';
set role authenticated;
select public.expect_denied(format('select public.learning_join_instance(%L)',:'instance_id'));
select public.learning_join_instance(:'instance_id',array['join-agree']);
-- A and B are BOTH members. The initiating A id must not authorize B's token.
select public.expect_account_changed(format('select public.learning_complete_instance(%L,''self-report'',p_expected_account_id=>''00000000-0000-0000-0000-000000000001'')',:'instance_id'));
select public.assert_true((select count(*)=0 from public.learning_list_participations(:'instance_id')));
-- Every mutation checks identity at entry, before reading/validating its args.
do $$ declare expected text; command text; begin
 foreach expected in array array['''00000000-0000-0000-0000-000000000001''','null'] loop
  foreach command in array array[
   'learning_save_profile(null,p_expected_account_id=>',
   'learning_create_instance(null,p_expected_account_id=>',
   'learning_update_instance(null,p_expected_account_id=>',
   'learning_join_instance(null,p_expected_account_id=>',
   'learning_complete_instance(null,null,p_expected_account_id=>',
   'learning_verify_participation(null,null,p_expected_account_id=>',
   'learning_import_guest(null,p_expected_account_id=>'] loop
   perform public.expect_account_changed('select public.'||command||expected||')');
  end loop;
 end loop;
end $$;
reset role;
update public.learning_definitions set required_acknowledgements='{}' where id='test-public';
set role authenticated;
select public.expect_denied(format('select public.learning_complete_instance(%L,''evidence'',p_submission_id=>''10000000-0000-0000-0000-000000000001'')',:'instance_id'));
select public.expect_denied(format('select public.learning_complete_instance(%L,''evidence'')',:'instance_id'));
select public.expect_denied(format('select public.learning_complete_instance(%L,''evidence'',p_artifact_url=>''javascript:bad'')',:'instance_id'));
reset role;
insert into public.submissions values
 ('10000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000002','test-public'),
 ('10000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000002','test-public'),
 ('10000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-000000000002','wrong-definition');
insert into public.evidence values
 ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','linked/file','linked.txt','text/plain',4),
 ('20000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000003','legacy/file','legacy.txt','text/plain',4);
insert into storage.objects values
 ('30000000-0000-0000-0000-000000000002','evidence','linked/file'),
 ('30000000-0000-0000-0000-000000000003','evidence','legacy/file'),
 ('30000000-0000-0000-0000-000000000004','other','linked/file');
set role authenticated;
select public.expect_denied(format('select public.learning_complete_instance(%L,''evidence'',p_submission_id=>''10000000-0000-0000-0000-000000000004'')',:'instance_id'));
select to_jsonb(public.learning_complete_instance(:'instance_id','evidence',p_artifact_url=>'https://example.test/artifact',p_submission_id=>'10000000-0000-0000-0000-000000000002')) as participant_completion \gset
select (:'participant_completion'::jsonb->>'id') as participant_id \gset
select public.assert_true(public.learning_get_evidence_reference(:'participant_id')->>'submission_id'='10000000-0000-0000-0000-000000000002');
select public.assert_true((select count(*)=1 from public.evidence));
select public.assert_true((select count(*)=1 from storage.objects));
-- Neither an unrelated learner nor a self-selected unrelated organizer is admitted.
select set_config('test.uid','00000000-0000-0000-0000-000000000003',false);
select public.expect_denied(format('select public.learning_get_evidence_reference(%L)',:'participant_id'));
select public.assert_true((select count(*)=0 from public.evidence));
select public.assert_true((select count(*)=0 from storage.objects));
select public.learning_save_profile('learner',array['organizer']);
select public.expect_denied(format('select public.learning_get_evidence_reference(%L)',:'participant_id'));
select public.assert_true((select count(*)=0 from public.evidence));
-- An issued reviewer role (not self-selected learning profile) can inspect.
reset role;
insert into public.profiles(id,role) values('00000000-0000-0000-0000-000000000004','reviewer');
set role authenticated;
select set_config('test.uid','00000000-0000-0000-0000-000000000004',false);
select public.assert_true(public.learning_get_evidence_reference(:'participant_id')->>'submission_id'='10000000-0000-0000-0000-000000000002');
select public.assert_true((select count(*)=1 from public.evidence));
select public.assert_true((select count(*)=1 from storage.objects));
select set_config('test.uid','00000000-0000-0000-0000-000000000001',false);
select public.assert_true(public.learning_get_evidence_reference(:'participant_id')->>'submission_id'='10000000-0000-0000-0000-000000000002');
select public.assert_true((select count(*)=1 from public.evidence));
select public.assert_true((select count(*)=1 from storage.objects));
select public.assert_true((select count(*)=1 from public.submissions));
select public.assert_true((select count(*)=1 from public.profiles));
select public.expect_denied($q$insert into storage.objects values(gen_random_uuid(),'evidence','forged')$q$);
select public.expect_denied($q$insert into public.evidence values(gen_random_uuid(),'10000000-0000-0000-0000-000000000002','forged','x','text/plain',1)$q$);
select set_config('test.uid','00000000-0000-0000-0000-000000000002',false);
select public.expect_denied(format('select public.learning_complete_instance(%L,''evidence'',p_artifact_url=>''https://example.test/retry'')',:'instance_id'));
select public.expect_denied(format('select public.learning_update_instance(%L,''{"state":"completed"}'')',:'instance_id'));
select (count(*)=1) as only_own from public.learning_list_participations(:'instance_id') \gset
\if :only_own
\else
 \quit 1
\endif
reset role;
insert into public.profiles(id,role) values('00000000-0000-0000-0000-000000000005','reviewer');
set role authenticated;
select set_config('test.uid','00000000-0000-0000-0000-000000000005',false);
do $$ begin
 if (select count(*) from public.learning_list_review_queue())<>2 then raise exception 'Reviewer queue omitted pending work'; end if;
end $$;
select set_config('test.uid','00000000-0000-0000-0000-000000000001',false);
select public.learning_verify_participation(:'participant_id','changes_requested','Revise');
select public.learning_update_instance(:'instance_id','{"state":"completed"}');
select set_config('test.uid','00000000-0000-0000-0000-000000000002',false);
select public.learning_complete_instance(:'instance_id','evidence',p_artifact_url=>'https://example.test/revised');
select set_config('test.uid','00000000-0000-0000-0000-000000000001',false);
select public.learning_verify_participation(:'participant_id','verified');

select set_config('test.uid','00000000-0000-0000-0000-000000000003',false);
-- The payload's forged authority/status/identity is ignored or rejected.
select public.learning_import_guest('{"instances":[{"id":"guest:1","definitionId":"test-public","state":"active","title":"Imported"}],"participations":[{"instanceId":"guest:1","definitionId":"test-public","method":"organizer","status":"verified","verifiedBy":"00000000-0000-0000-0000-000000000001"}]}');
select public.learning_import_guest('{"instances":[{"id":"guest:1","definitionId":"test-public","state":"active","title":"Imported"}],"participations":[{"instanceId":"guest:1","definitionId":"test-public","method":"organizer","status":"verified"}]}');
do $$ begin
 if (select count(*) from public.learning_instances)<>1 then raise exception 'Import not idempotent'; end if;
 if (select count(*) from public.learning_participations)<>1 then raise exception 'Import completion duplicated'; end if;
 if exists(select 1 from public.learning_participations where status<>'pending' or verified_by is not null) then raise exception 'Forged verification imported'; end if;
end $$;
-- Cleanup failure followed by an account edit must never erase retained guest work on retry.
select public.learning_update_instance((select id from public.learning_instances limit 1),'{"notes":"account edit"}');
select public.expect_denied($q$select public.learning_import_guest('{"instances":[{"id":"guest:1","definitionId":"test-public","state":"active","title":"Imported"}],"participations":[]}')$q$);
select public.assert_true((select notes='account edit' from public.learning_instances limit 1));
select public.learning_update_instance((select id from public.learning_instances limit 1),'{"notes":""}');
-- Retrying changed guest content must report conflict, not count skipped data as imported.
select public.expect_denied($q$select public.learning_import_guest('{"instances":[{"id":"guest:1","definitionId":"test-public","state":"active","title":"Guest edit"}],"participations":[]}')$q$);
select public.expect_denied($q$select public.learning_import_guest('{"instances":[{"id":"guest:1","definitionId":"test-public","state":"active","title":"Imported"}],"participations":[{"instanceId":"guest:1","definitionId":"test-public","method":"organizer","reflection":"Guest edit"}]}')$q$);
select public.expect_denied($q$select public.learning_import_guest('{"instances":[{"id":"bad","definitionId":"test-restricted","state":"active"}],"participations":[]}')$q$);
select public.expect_denied($q$select public.learning_import_guest('{"instances":[{"id":"bad","definitionId":"test-example","state":"active"}],"participations":[]}')$q$);
select public.expect_denied($q$select public.learning_import_guest('{"instances":[{"id":"bad","definitionId":"test-public","state":"active","organizerId":"00000000-0000-0000-0000-000000000003"}],"participations":[]}')$q$);
select public.expect_denied($q$insert into public.learning_participations(instance_id,definition_id,account_id,method,status) values(gen_random_uuid(),'test-public',auth.uid(),'organizer','verified')$q$);
reset role;
select not (:'preview'::jsonb ?| array['notes','participant_ids','participantIds','owner','organizer']) as safe_preview \gset
\if :safe_preview
\else
 \quit 1
\endif
set role authenticated;
select public.learning_import_guest('{"instances":[{"id":"guest:coordination","definitionId":"test-coordination","state":"active"}],"participations":[]}');
select set_config('test.uid','',false);
select public.assert_true(public.learning_get_join_preview(:'instance_id') is null);
select public.expect_denied(format('select public.learning_get_evidence_reference(%L)',:'participant_id'));
reset role;
set role anon;
select public.expect_denied(format('select public.learning_get_join_preview(%L)',:'instance_id'));
select public.expect_denied(format('select public.learning_get_evidence_reference(%L)',:'participant_id'));
reset role;
-- Withdrawn offers/methods do not filter already issued participation history.
update public.learning_definitions set availability='example',completion_methods=array['organizer'] where id='test-public';
set role authenticated;
select set_config('test.uid','00000000-0000-0000-0000-000000000002',false);
select public.assert_true(public.learning_get_instance(:'instance_id')->>'title'='test-public');
select public.assert_true((select count(*)=1 from public.learning_list_participations() where status='verified'));
select public.expect_denied(format('select public.learning_complete_instance(%L,''self-report'')',:'instance_id'));
reset role;
update public.learning_definitions set availability='available',completion_methods=array['self-report','evidence','organizer'] where id='test-public';
select 'learning SQL regressions passed';
