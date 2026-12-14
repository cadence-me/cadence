//! Ticket 403: the Mac's half of seven multi-device sync defects
//! (docs/qa/2026-12-09-sync-chaos-simulator.md, B3, B5, B30, B37, B38).
use super::*;
use super::sync_apply::{normalized, AccountSyncEntityKind as Kind, AccountSyncOperation as Op};

fn sync(fixture: &mut Fixture, writes: Vec<AccountSyncWrite>) -> Result<Value> {
    let profile_id = fixture.profile.clone();
    execute(&mut fixture.db, Request::ApplyAccountSync { profile_id, writes })
}

fn delete<T: serde::Serialize>(kind: Kind, id: &str, row: &T) -> AccountSyncWrite {
    AccountSyncWrite { kind, id: id.into(), operation: Op::Delete, expected: Some(normalized(row).unwrap()), value: None }
}

fn upsert<T: serde::Serialize>(kind: Kind, id: &str, before: &T, after: &T) -> AccountSyncWrite {
    let value = normalized(after).unwrap();
    AccountSyncWrite { kind, id: id.into(), operation: Op::Upsert, expected: Some(normalized(before).unwrap()), value: Some(value) }
}

/// Occurrence id(10), 31 August 09:00 New York, marked Completed and then undone.
fn tapped_and_undone(fixture: &mut Fixture) -> (Occurrence, Vec<OccurrenceStatusEvent>) {
    fixture.create();
    fixture.occurrence();
    let profile = fixture.profile.clone();
    fixture.run(status_request(&profile, "unresolved", None, "completed", 20, "2026-08-30T12:01:00Z"), 120).unwrap();
    fixture.run(status_request(&profile, "completed", Some(20), "unresolved", 21, "2026-08-30T12:02:00Z"), 121).unwrap();
    let row: Occurrence = db::by_id(&fixture.db, &profile, &id(10)).unwrap();
    let events = [20, 21].map(|number| db::by_id::<OccurrenceStatusEvent>(&fixture.db, &profile, &id(number)).unwrap());
    (row, events.to_vec())
}

fn delete_with_history(row: &Occurrence, events: &[OccurrenceStatusEvent]) -> Vec<AccountSyncWrite> {
    let mut writes = vec![delete(Kind::Occurrence, &row.id, row)];
    writes.extend(events.iter().map(|event| delete(Kind::StatusEvent, &event.id, event)));
    writes
}

#[test]
fn b30_sync_deletes_a_future_unresolved_row_with_its_tap_and_undo_history() {
    let mut fixture = Fixture::new();
    let (row, events) = tapped_and_undone(&mut fixture);
    // Status history leaves only with its Occurrence, and every event must leave with it.
    let only_events = events.iter().map(|event| delete(Kind::StatusEvent, &event.id, event)).collect();
    assert_eq!(sync(&mut fixture, only_events).unwrap_err(), "Account sync cannot delete append-only history.");
    let missing_one = delete_with_history(&row, &events[..1]);
    assert!(sync(&mut fixture, missing_one).unwrap_err().contains("status history"));
    assert_eq!(fixture.count("occurrence_status_events"), 2);
    // D39: the Unresolved row leaves with all of its history.
    sync(&mut fixture, delete_with_history(&row, &events)).unwrap();
    assert_eq!(fixture.count("occurrences"), 0);
    assert_eq!(fixture.count("occurrence_status_events"), 0);
}

#[test]
fn b30_completed_noted_timed_and_opportunity_rows_stay_protected() {
    let refused = "Account sync cannot delete an Occurrence with a Note, status history, tracked time, or resolved status.";
    // Completed (tap only).
    let mut fixture = Fixture::new();
    fixture.create();
    fixture.occurrence();
    let profile = fixture.profile.clone();
    fixture.run(status_request(&profile, "unresolved", None, "completed", 20, "2026-08-30T12:01:00Z"), 120).unwrap();
    let row: Occurrence = db::by_id(&fixture.db, &profile, &id(10)).unwrap();
    let event: OccurrenceStatusEvent = db::by_id(&fixture.db, &profile, &id(20)).unwrap();
    assert!(sync(&mut fixture, delete_with_history(&row, &[event])).is_err());
    assert_eq!(fixture.count("occurrences"), 1);

    // A Note.
    let mut fixture = Fixture::new();
    let (mut row, events) = tapped_and_undone(&mut fixture);
    row.note = Some("Keep this note".into());
    db::update(&fixture.db, &fixture.profile, &row.id, &row).unwrap();
    assert_eq!(sync(&mut fixture, delete_with_history(&row, &events)).unwrap_err(), refused);

    // A time session.
    let mut fixture = Fixture::new();
    let (row, events) = tapped_and_undone(&mut fixture);
    fixture.db.execute("INSERT INTO occurrence_time_sessions(id,user_id,occurrence_id,behavior_id,started_at,stopped_at,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?5,?5,?5)",
        params![id(30), fixture.profile, row.id, id(1), "2026-08-30T12:03:00Z"]).unwrap();
    assert_eq!(sync(&mut fixture, delete_with_history(&row, &events)).unwrap_err(), refused);

    // A Note of only a line break is still a Note (spaces alone are not), as in Postgres.
    let mut fixture = Fixture::new();
    let (mut row, events) = tapped_and_undone(&mut fixture);
    row.note = Some("\n".into());
    db::update(&fixture.db, &fixture.profile, &row.id, &row).unwrap();
    assert_eq!(sync(&mut fixture, delete_with_history(&row, &events)).unwrap_err(), refused);

    // An opportunity Occurrence keeps its status history.
    let mut fixture = Fixture::new();
    let (row, events) = tapped_and_undone(&mut fixture);
    // `origin` never changes on a real row; the test turns the fixture's row into an added one.
    fixture.db.execute_batch("DROP TRIGGER occurrences_origin_immutable; UPDATE occurrences SET origin='opportunity', added_by='user';").unwrap();
    let row: Occurrence = db::by_id(&fixture.db, &fixture.profile, &row.id).unwrap();
    assert_eq!(row.origin, "opportunity");
    assert_eq!(sync(&mut fixture, delete_with_history(&row, &events)).unwrap_err(), refused);
    assert_eq!(fixture.count("occurrence_status_events"), 2);
}

/// The guard reads no clock: generation judged the row future when it removed it, and the
/// delete must still apply when it syncs after the row's time, whatever was recorded since.
#[test]
fn b30_a_delete_decided_earlier_still_applies_after_the_rows_time_and_a_later_configuration() {
    let mut fixture = Fixture::new();
    fixture.create();
    let mut row = fixture.occurrence();
    // The row started before the Behavior's current configuration was recorded.
    row.scheduled_for = "2026-08-30T11:00:00Z".into();
    db::update(&fixture.db, &fixture.profile, &row.id, &row).unwrap();
    let profile = fixture.profile.clone();
    fixture.run(status_request(&profile, "unresolved", None, "completed", 20, "2026-08-30T12:01:00Z"), 120).unwrap();
    fixture.run(status_request(&profile, "completed", Some(20), "unresolved", 21, "2026-08-30T12:02:00Z"), 121).unwrap();
    let row: Occurrence = db::by_id(&fixture.db, &profile, &id(10)).unwrap();
    let events = [20, 21].map(|number| db::by_id::<OccurrenceStatusEvent>(&fixture.db, &profile, &id(number)).unwrap());
    sync(&mut fixture, delete_with_history(&row, &events)).unwrap();
    assert_eq!(fixture.count("occurrences"), 0);
    assert_eq!(fixture.count("occurrence_status_events"), 0);
}

/// A second 10:00 time on the fixture's schedule, with its own Occurrence on 31 August.
fn two_times(fixture: &mut Fixture) -> (BehaviorScheduleSlot, BehaviorScheduleSlot, Occurrence, Occurrence) {
    fixture.create();
    let nine = fixture.occurrence();
    let profile = fixture.profile.clone();
    let mut ten_slot: BehaviorScheduleSlot = db::by_id(&fixture.db, &profile, &id(3)).unwrap();
    ten_slot.id = id(31);
    ten_slot.start_time = "10:00:00".into();
    ten_slot.sort_order = 1;
    db::insert(&fixture.db, &profile, &ten_slot).unwrap();
    let mut ten = nine.clone();
    ten.id = id(11);
    ten.behavior_schedule_slot_id = Some(id(31));
    ten.schedule_start_time = "10:00:00".into();
    ten.scheduled_for = "2026-08-31T14:00:00Z".into();
    db::insert(&fixture.db, &profile, &ten).unwrap();
    let nine_slot = db::by_id(&fixture.db, &profile, &id(3)).unwrap();
    let ten = db::by_id(&fixture.db, &profile, &id(11)).unwrap();
    (nine_slot, ten_slot, nine, ten)
}

#[test]
fn b5_sync_applies_two_swapped_times_and_their_occurrences() {
    let mut fixture = Fixture::new();
    let (nine_slot, ten_slot, nine, ten) = two_times(&mut fixture);
    let (mut a, mut b) = (nine_slot.clone(), ten_slot.clone());
    (a.start_time, b.start_time) = (b.start_time.clone(), a.start_time.clone());
    let (mut c, mut d) = (nine.clone(), ten.clone());
    (c.schedule_start_time, d.schedule_start_time) = (ten.schedule_start_time.clone(), nine.schedule_start_time.clone());
    (c.scheduled_for, d.scheduled_for) = (ten.scheduled_for.clone(), nine.scheduled_for.clone());
    sync(&mut fixture, vec![
        upsert(Kind::ScheduleSlot, &a.id, &nine_slot, &a), upsert(Kind::ScheduleSlot, &b.id, &ten_slot, &b),
        upsert(Kind::Occurrence, &c.id, &nine, &c), upsert(Kind::Occurrence, &d.id, &ten, &d),
    ]).unwrap();
    let profile = fixture.profile.clone();
    assert_eq!(db::by_id::<BehaviorScheduleSlot>(&fixture.db, &profile, &id(3)).unwrap().start_time, "10:00:00");
    assert_eq!(db::by_id::<BehaviorScheduleSlot>(&fixture.db, &profile, &id(31)).unwrap().start_time, "09:00:00");
    assert_eq!(db::by_id::<Occurrence>(&fixture.db, &profile, &id(10)).unwrap().schedule_start_time, "10:00:00");
    assert_eq!(db::by_id::<Occurrence>(&fixture.db, &profile, &id(11)).unwrap().schedule_start_time, "09:00:00");
}

#[test]
fn b5_sync_removes_a_time_and_moves_another_onto_it() {
    let mut fixture = Fixture::new();
    let (nine_slot, ten_slot, nine, ten) = two_times(&mut fixture);
    let mut moved = nine_slot.clone();
    moved.start_time = "10:00:00".into();
    let mut moved_row = nine.clone();
    moved_row.schedule_start_time = "10:00:00".into();
    moved_row.scheduled_for = "2026-08-31T14:00:00Z".into();
    sync(&mut fixture, vec![
        delete(Kind::Occurrence, &ten.id, &ten), delete(Kind::ScheduleSlot, &ten_slot.id, &ten_slot),
        upsert(Kind::ScheduleSlot, &moved.id, &nine_slot, &moved), upsert(Kind::Occurrence, &moved_row.id, &nine, &moved_row),
    ]).unwrap();
    assert_eq!(fixture.count("behavior_schedule_slots"), 1);
    assert_eq!(db::by_id::<Occurrence>(&fixture.db, &fixture.profile, &id(10)).unwrap().schedule_start_time, "10:00:00");
}

#[test]
fn b5_a_real_duplicate_names_the_failed_constraint_and_rolls_back() {
    let mut fixture = Fixture::new();
    let (nine_slot, ten_slot, _, _) = two_times(&mut fixture);
    let mut clash = nine_slot.clone();
    clash.start_time = ten_slot.start_time.clone();
    let error = sync(&mut fixture, vec![upsert(Kind::ScheduleSlot, &clash.id, &nine_slot, &clash)]).unwrap_err();
    assert_eq!(error, "A local ownership, uniqueness, history, or data constraint rejected the transaction (UNIQUE constraint failed: behavior_schedule_slots.behavior_schedule_id, behavior_schedule_slots.start_time).");
    assert_eq!(db::by_id::<BehaviorScheduleSlot>(&fixture.db, &fixture.profile, &id(3)).unwrap().start_time, "09:00:00");
}

#[test]
fn b3_retiring_a_time_clears_the_lineage_of_its_occurrences_only() {
    let mut fixture = Fixture::new();
    let (_, _, nine, ten) = two_times(&mut fixture);
    assert!(nine.behavior_configuration_event_id.is_some() && ten.behavior_configuration_event_id.is_some());
    fixture.db.execute("UPDATE occurrences SET behavior_schedule_slot_id=NULL WHERE id=?1", [&ten.id]).unwrap();
    fixture.db.execute("DELETE FROM behavior_schedule_slots WHERE id=?1", [id(3)]).unwrap();
    let retired: Occurrence = db::by_id(&fixture.db, &fixture.profile, &nine.id).unwrap();
    assert_eq!((retired.behavior_schedule_slot_id, retired.behavior_configuration_event_id), (None, None));
    // A row that no longer named the time keeps its lineage, as in Postgres.
    let other: Occurrence = db::by_id(&fixture.db, &fixture.profile, &ten.id).unwrap();
    assert_eq!(other.behavior_configuration_event_id, Some(id(5)));
}

#[test]
fn b3_migration_33_upgrades_a_populated_store_without_rewriting_lineage() {
    let mut fixture = Fixture::at_schema(32);
    fixture.create();
    let row = fixture.occurrence();
    fixture.db.execute("UPDATE occurrences SET behavior_schedule_slot_id=NULL WHERE id=?1", [&row.id]).unwrap();
    // Up to migration 33 exactly; later migrations have their own upgrade tests.
    db::migrate(&mut fixture.db, &db::MIGRATIONS[..33]).unwrap();
    assert_eq!(db::schema_version(&fixture.db).unwrap(), 33);
    // A null time entry alone does not show a retirement, so existing lineage stays.
    let kept: Occurrence = db::by_id(&fixture.db, &fixture.profile, &row.id).unwrap();
    assert_eq!(kept.behavior_configuration_event_id, Some(id(5)));
    fixture.db.execute("UPDATE occurrences SET behavior_schedule_slot_id=?2 WHERE id=?1", [&row.id, &id(3)]).unwrap();
    fixture.db.execute("DELETE FROM behavior_schedule_slots WHERE id=?1", [id(3)]).unwrap();
    let cleared: Occurrence = db::by_id(&fixture.db, &fixture.profile, &row.id).unwrap();
    assert_eq!(cleared.behavior_configuration_event_id, None);
}

#[test]
fn b37_an_archived_step_keeps_its_old_timezone_through_a_timezone_change() {
    let mut fixture = Fixture::new();
    let mut parent = sub_behavior_create(&fixture.profile, 70, "Routine", None);
    routine_schedules::set_role(&mut parent, json!({"kind":"parent","times":[{"slotId":id(72),"name":"Morning"}]}));
    let mut step = sub_behavior_create(&fixture.profile, 80, "Step", Some(70));
    routine_schedules::set_role(&mut step, json!({"kind":"follow","slotIds":[id(72)]}));
    fixture.run(json!({"operation":"createBehaviorGroup","items":[group_item(parent),group_item(step)]}), 101).unwrap();
    // The timezone change moves active Behaviors only.
    fixture.db.execute("UPDATE behaviors SET active=0,archived_at=?2 WHERE id=?1", params![id(80), NOW]).unwrap();
    fixture.db.execute("UPDATE behaviors SET timezone='Europe/Madrid' WHERE id=?1", [id(70)]).unwrap();
    behavior::validate_routine_members(&fixture.db, &fixture.profile).unwrap();
    // An active step in another zone still differs.
    fixture.db.execute("UPDATE behaviors SET active=1,archived_at=NULL WHERE id=?1", [id(80)]).unwrap();
    assert!(behavior::validate_routine_members(&fixture.db, &fixture.profile).unwrap_err().contains("updated together"));
}

#[test]
fn b38_the_guard_judges_a_passed_row_by_its_instant_in_the_behaviors_new_zone() {
    // Walk was paused in Tokyo and is back on 30 August. Today's 06:30 Tokyo row (29 August
    // 21:30Z) passed unmarked and keeps its Tokyo date. After a move to Los Angeles the
    // pause start is re-expressed there; the row starts 29 August 14:30 in Los Angeles,
    // inside the pause, so the planner deletes it and the Mac must accept that delete.
    for noted in [true, false] {
        let mut fixture = Fixture::new();
        fixture.create();
        let mut row = fixture.occurrence();
        row.local_date = "2026-08-30".into();
        row.scheduled_for = "2026-08-29T21:30:00Z".into();
        row.schedule_start_time = "06:30:00".into();
        row.note = noted.then(|| "Keep this note".to_string());
        db::update(&fixture.db, &fixture.profile, &row.id, &row).unwrap();
        let mut walk: Behavior = db::by_id(&fixture.db, &fixture.profile, &id(1)).unwrap();
        walk.timezone = "America/Los_Angeles".into();
        walk.pause_from_on = Some("2026-08-28".into());
        walk.pause_from_time = Some("16:00:00".into());
        walk.pause_back_on = Some("2026-08-30".into());
        db::update(&fixture.db, &fixture.profile, &walk.id, &walk).unwrap();
        let request = json!({"operation":"applyOccurrenceGeneration","behaviorId":id(1),"expectedConfigurationEventId":id(5),"create":[],"update":[],"delete":[row]});
        let result = fixture.run(request, 102);
        assert_eq!(result.is_ok(), !noted, "noted: {noted}");
        assert_eq!(fixture.count("occurrences"), i64::from(noted));
    }
}
