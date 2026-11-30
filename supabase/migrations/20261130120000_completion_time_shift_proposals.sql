-- Early and confirmed completion-time patterns (coach signals, schedule-change proposals,
-- and Daily Brief realistic-timing analysis).
--
-- 1. Widens `cadence_advisor_private.coach_signals.kind` check to include
--    `completion_time_shift`: a Behavior consistently completed (confirmed `done_at`,
--    weight 1.0) or marked early (`>= 60 min` before its set time, weight 0.5) at a
--    different clock time over the last 28 days (score >= 3.0, spread <= 60 min).
-- 2. Widens `cadence_advisor_private.behavior_change_proposals.evidence` source check to
--    include `completion_time` (counts, weekdays, basis and times only; never titles),
--    with an additive field check (`change_kind = 'time'`, basis in
--    `('confirmed', 'mixed', 'unconfirmed_early')`).
-- 3. Extends `cadence_advisor_private.advisor_analysis_payload` to include
--    `completedAt` on occurrences and `effectiveAt` / `reasonCode` on status events so
--    `realistic-timing` prefers confirmed `done_at` times and `correction-patterns`
--    skips same-status mark-detail events.
--
-- Apply before the code that writes `completion_time_shift` signals or `completion_time`
-- proposals reaches production: with the old checks, inserts would be rejected.
begin;

alter table cadence_advisor_private.coach_signals
  drop constraint coach_signals_kind_check;

alter table cadence_advisor_private.coach_signals
  add constraint coach_signals_kind_check check (kind in (
    -- Version 1 (3D).
    'completion_drop', 'repeated_move', 'late_marking', 'new_behavior_settled', 'brief_answers',
    -- Version 2 (4B).
    'weekly_numbers', 'weekday_gap', 'time_of_day_gap', 'timing_mode_gap', 'steady_behavior',
    'never_done', 'dip_recovery', 'day_shape', 'unmarked_items', 'marking_time',
    'done_together', 'crowded_hour', 'setup_gaps',
    -- Version 2, added after the owner's review (D8).
    'reminder_response', 'session_length', 'moved_vs_unmoved',
    -- Behaviors of Opportunity (Task 7).
    'opportunity_ready_to_schedule',
    -- Version 3: routines and their steps (sub-behaviors).
    'sub_behavior_dropoff',
    -- Completion-time shift (early and confirmed done_at patterns).
    'completion_time_shift'
  ));

alter table cadence_advisor_private.behavior_change_proposals
  drop constraint behavior_change_proposals_evidence_check,
  add constraint behavior_change_proposals_evidence_check check (
    jsonb_typeof(evidence) = 'object' and evidence ? 'source'
    and evidence ->> 'source' in ('repeated_move', 'card', 'tip', 'alongside_pairing', 'completion_time')
    and octet_length(evidence::text) <= 4096
  ),
  add constraint behavior_change_proposals_completion_time_fields check (
    evidence ->> 'source' is distinct from 'completion_time'
    or (change_kind = 'time'
      and evidence ->> 'basis' in ('confirmed', 'mixed', 'unconfirmed_early'))
  );

create or replace function cadence_advisor_private.advisor_analysis_payload(
  actor_id uuid,
  target_local_date date,
  history_start_local_date date,
  selected_behavior_ids uuid[],
  include_reminders boolean,
  include_notes boolean
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with preference as (
    select coalesce(bool_or(p.enabled and p.include_reminder_history), false) as reminders,
      coalesce(bool_or(p.enabled and p.include_notes), false) as notes
    from cadence_advisor_private.daily_brief_preferences as p
    where p.user_id = actor_id
  ), selected_behaviors as (
    select behavior.id
    from public.behaviors as behavior
    where behavior.user_id = actor_id
      and behavior.id = any(selected_behavior_ids)
      and behavior.active
  ), history as (
    select occurrence.*
    from public.occurrences as occurrence
    join selected_behaviors as behavior on behavior.id = occurrence.behavior_id
    where occurrence.user_id = actor_id
      and occurrence.local_date >= history_start_local_date
      and occurrence.local_date < target_local_date
    order by occurrence.local_date desc, occurrence.id
    limit 10001
  ), status_events as (
    select event.*
    from public.occurrence_status_events as event
    join history as occurrence on occurrence.id = event.occurrence_id
    where event.user_id = actor_id
    order by event.recorded_at, event.id
    limit 20001
  ), configuration_events as (
    select event.*
    from public.behavior_configuration_events as event
    join selected_behaviors as behavior on behavior.id = event.behavior_id
    where event.user_id = actor_id
      and event.effective_local_date <= target_local_date
    order by event.effective_at, event.id
    limit 2001
  ), reminders as (
    select delivery.*
    from public.reminder_deliveries as delivery
    join history as occurrence on occurrence.id = delivery.occurrence_id
    where delivery.user_id = actor_id
    order by delivery.scheduled_send_at, delivery.id
    limit 10001
  ), notes as (
    select occurrence.id, occurrence.behavior_id, occurrence.local_date,
      left(btrim(occurrence.note), 280) as text
    from history as occurrence
    where occurrence.status = 'not_completed'
      and occurrence.note is not null
      and btrim(occurrence.note) <> ''
    order by occurrence.local_date desc, occurrence.id
    limit 201
  )
  select jsonb_build_object(
    'timezone', (select profile.timezone from public.profiles as profile where profile.id = actor_id),
    'occurrences', coalesce((select jsonb_agg(jsonb_build_object(
      'id', occurrence.id,
      'behaviorId', occurrence.behavior_id,
      'localDate', occurrence.local_date,
      'scheduledFor', occurrence.scheduled_for,
      'scheduleKind', occurrence.schedule_kind,
      'scheduleStartTime', occurrence.schedule_start_time,
      'scheduleEndTime', occurrence.schedule_end_time,
      'status', occurrence.status,
      'statusMarkedAt', occurrence.status_marked_at,
      'completedAt', occurrence.completed_at,
      'configurationEventId', occurrence.behavior_configuration_event_id
    ) order by occurrence.local_date desc, occurrence.id) from history as occurrence), '[]'::jsonb),
    'statusEvents', coalesce((select jsonb_agg(jsonb_build_object(
      'id', event.id,
      'occurrenceId', event.occurrence_id,
      'previousStatus', event.previous_status,
      'status', event.status,
      'semantics', event.status_semantics,
      'recordedAt', event.recorded_at,
      'effectiveAt', event.effective_at,
      'reasonCode', event.reason_code,
      'revisesEventId', event.revises_event_id
    ) order by event.recorded_at, event.id) from status_events as event), '[]'::jsonb),
    'configurationEvents', coalesce((select jsonb_agg(jsonb_build_object(
      'id', event.id,
      'behaviorId', event.behavior_id,
      'eventKind', event.event_kind,
      'effectiveAt', event.effective_at,
      'effectiveLocalDate', event.effective_local_date,
      'changedFields', to_jsonb(event.changed_fields),
      'source', event.source,
      'reasonCode', event.reason_code,
      'browserReminderEnabled', coalesce((event.next_configuration ->> 'browser_reminder_enabled')::boolean, false),
      'emailReminderEnabled', coalesce((event.next_configuration ->> 'email_reminder_enabled')::boolean, false)
    ) order by event.effective_at, event.id) from configuration_events as event), '[]'::jsonb),
    'reminders', case
      when not include_reminders then to_jsonb('not_requested'::text)
      when not (select reminders from preference) then to_jsonb('not_permitted'::text)
      else coalesce((select jsonb_agg(jsonb_build_object(
        'occurrenceId', delivery.occurrence_id,
        'channel', delivery.channel,
        'status', delivery.status,
        'scheduledSendAt', delivery.scheduled_send_at
      ) order by delivery.scheduled_send_at, delivery.id) from reminders as delivery), '[]'::jsonb)
    end,
    'notes', case
      when not include_notes then to_jsonb('not_requested'::text)
      when not (select notes from preference) then to_jsonb('not_permitted'::text)
      else coalesce((select jsonb_agg(jsonb_build_object(
        'occurrenceId', note.id,
        'behaviorId', note.behavior_id,
        'localDate', note.local_date,
        'text', note.text
      ) order by note.local_date desc, note.id) from notes as note), '[]'::jsonb)
    end
  );
$$;

revoke all on function cadence_advisor_private.advisor_analysis_payload(uuid, date, date, uuid[], boolean, boolean)
  from public, anon, authenticated, service_role;

commit;
