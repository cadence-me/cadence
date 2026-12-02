\set ON_ERROR_STOP on
begin;
insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data) values
  ('fa510000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'schedule-import@example.invalid', '{}', '{}');
insert into public.profiles (id, email, timezone) values
  ('fa510000-0000-4000-8000-000000000001', 'schedule-import@example.invalid', 'America/New_York')
on conflict (id) do nothing;
set local role authenticated;
select set_config('request.jwt.claim.sub', 'fa510000-0000-4000-8000-000000000001', true);

do $test$
declare
  accepted uuid;
  fingerprint text := repeat('a', 64);
  bundle text := repeat('b', 64);
  request jsonb;
  result jsonb;
  parent public.behaviors;
  child public.behaviors;
  empty_parent public.behaviors;
  slot_id uuid;
begin
  insert into public.behaviorlog_import_runs(user_id,bundle_format,bundle_fingerprint,import_mode,dry_run_summary)
    values (auth.uid(),'behaviorlog.bundle',bundle,'merge_preview',
      jsonb_build_object('previewFingerprint',fingerprint,'bundleFingerprint',bundle)) returning id into accepted;
  request := jsonb_build_object(
    'accepted_preview_run_id', accepted, 'accepted_preview_fingerprint', fingerprint, 'import_mode', 'create_missing_only',
    'run', jsonb_build_object('bundle_format','behaviorlog.bundle','bundle_fingerprint',bundle,'dry_run_summary','{}'::jsonb),
    'preview', jsonb_build_object('valid',true,'previewFingerprint',fingerprint,'bundleFingerprint',bundle,'plan', '{
      "behaviors":[
        {"action":"create","title":"Routine","externalId":"routine","cadenceRoutineSchedule":{"kind":"parent","times":[{"slotId":"p1","name":"Morning"}]}},
        {"action":"create","title":"Unscheduled","externalId":"empty","cadenceTimezone":"Asia/Tokyo","cadenceRoutineSchedule":{"kind":"parent","times":[]}},
        {"action":"create","title":"Step","externalId":"step","cadenceParentBehaviorExternalId":"routine","cadenceInheritParentSchedule":true,
         "cadenceRoutineSchedule":{"kind":"follow","slotIds":["p1"]}}
      ],
      "schedules":[
        {"action":"create","externalId":"p1","behaviorExternalId":"routine","localTime":"08:00","timezone":"America/New_York",
          "anchorLocalDate":"2026-09-04","recurrenceProfile":"behaviorlog.calendar_simple.v1","recurrence":{"type":"every_n_days","interval":3}},
        {"action":"create","externalId":"c1","behaviorExternalId":"step","localTime":"08:00","timezone":"America/New_York",
          "anchorLocalDate":"2026-09-04","recurrenceProfile":"behaviorlog.calendar_simple.v1","recurrence":{"type":"every_n_days","interval":3}}
      ]
    }'::jsonb));
  result := public.apply_behaviorlog_import(request);
  if result->>'status' is distinct from 'applied' then raise exception 'Import failed: %', result->>'failure_message'; end if;
  select * into strict parent from public.behaviors where user_id = auth.uid() and title = 'Routine';
  select * into strict child from public.behaviors where user_id = auth.uid() and title = 'Step';
  select * into strict empty_parent from public.behaviors where user_id = auth.uid() and title = 'Unscheduled';
  select id into strict slot_id from public.behavior_schedule_slots where user_id = auth.uid() and behavior_id = parent.id;
  if parent.recurrence_rule->>'anchorDate' is distinct from '2026-09-04'
    or child.recurrence_rule->>'anchorDate' is distinct from '2026-09-04'
    or (select count(*) from public.behavior_schedules where behavior_id in (parent.id,child.id)
      and recurrence_rule->>'anchorDate' = '2026-09-04') <> 2
    then raise exception 'BehaviorLog import lost the interval recurrence phase'; end if;
  if parent.routine_schedule is distinct from jsonb_build_object('kind','parent','times',jsonb_build_array(jsonb_build_object('name','Morning','slotId',slot_id)))
    or child.parent_behavior_id is distinct from parent.id or not child.inherit_parent_schedule
    or child.routine_schedule is distinct from jsonb_build_object('kind','follow','slotIds',jsonb_build_array(slot_id))
    or empty_parent.routine_schedule is distinct from '{"kind":"parent","times":[]}'::jsonb
    or empty_parent.scheduled_time is not null or empty_parent.recurrence_rule is not null or empty_parent.timezone <> 'Asia/Tokyo'
    or (select next_configuration->'routine_schedule' from public.behavior_configuration_events where id = child.current_configuration_event_id)
      is distinct from child.routine_schedule then raise exception 'Import did not preserve the parent schedule or its baseline'; end if;
  perform public.apply_behaviorlog_import(request);
  if (select count(*) from public.behaviors where user_id = auth.uid()) <> 3 then raise exception 'Import replay created extra Behaviors'; end if;
end;
$test$;
set constraints all immediate;
rollback;
