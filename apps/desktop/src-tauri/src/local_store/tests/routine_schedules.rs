use super::*;

pub(super) fn set_role(request: &mut Value, metadata: Value) {
    request["graph"]["behavior"]["routine_schedule"] = metadata.clone();
    request["configurationEvent"]["next_configuration"]["routineSchedule"] = metadata;
    request["configurationEvent"]["changed_fields"].as_array_mut().unwrap().push(json!("routine_schedule"));
}

#[test]
fn empty_parent_and_selected_follower_survive_native_graph_writes() {
    let mut fixture = Fixture::new();
    let mut empty = sub_behavior_create(&fixture.profile, 60, "Empty", None);
    empty["graph"]["behavior"]["recurrence_rule"] = Value::Null;
    empty["graph"]["behavior"]["scheduled_time"] = Value::Null;
    empty["graph"]["schedules"] = json!([]);
    empty["graph"]["slots"] = json!([]);
    empty["configurationEvent"]["next_configuration"]["scheduleGraph"] = json!([]);
    set_role(&mut empty, json!({"kind":"parent","times":[]}));
    fixture.run(json!({"operation":"createBehaviorGroup","items":[group_item(empty)]}), 100).unwrap();
    assert!(db::by_id::<Behavior>(&fixture.db,&fixture.profile,&id(60)).unwrap().is_routine_parent());
    assert_eq!(fixture.count("occurrences"), 0);
    assert_eq!(fixture.count("behavior_schedule_slots"), 0);

    let mut parent = sub_behavior_create(&fixture.profile, 70, "Routine", None);
    let metadata = json!({"kind":"parent","times":[{"slotId":id(72),"name":"Morning"}]});
    set_role(&mut parent, metadata.clone());
    let mut step = sub_behavior_create(&fixture.profile, 80, "Step", Some(70));
    set_role(&mut step, json!({"kind":"follow","slotIds":[id(72)]}));
    fixture.run(json!({"operation":"createBehaviorGroup","items":[group_item(parent),group_item(step)]}), 101).unwrap();
    let stored = db::by_id::<Behavior>(&fixture.db,&fixture.profile,&id(70)).unwrap();
    assert_eq!(stored.routine_schedule, Some(metadata));
    let mut wrong = sub_behavior_create(&fixture.profile, 90, "Other step", Some(70));
    set_role(&mut wrong, json!({"kind":"follow","slotIds":[id(999)]}));
    let count = fixture.count("behavior_configuration_events");
    assert!(fixture.run(wrong, 102).unwrap_err().contains("shared time"));
    let mut stale = sub_behavior_create(&fixture.profile, 90, "Stale step", Some(70));
    set_role(&mut stale, json!({"kind":"follow","slotIds":[id(72)]}));
    stale["graph"]["behavior"]["scheduled_time"] = json!("11:30:00");
    stale["graph"]["slots"][0]["start_time"] = json!("11:30:00");
    stale["configurationEvent"]["next_configuration"]["scheduleGraph"][0]["timeEntries"][0]["startTime"] = json!("11:30:00");
    assert!(fixture.run(stale, 103).unwrap_err().contains("updated together"));
    assert_eq!(fixture.count("behavior_configuration_events"), count);
}

#[test]
fn migrating_routines_preserves_history_slots_and_an_empty_parent_after_detach() {
    let mut fixture = Fixture::at_schema(31);
    create_routine(&mut fixture);
    let history = fixture.count("behavior_configuration_events");
    db::migrate(&mut fixture.db, db::MIGRATIONS).unwrap();
    let graph = behavior::graph(&fixture.db, &fixture.profile, &id(60)).unwrap();
    assert_eq!(graph.behavior.routine_schedule, Some(json!({"kind":"parent","times":[{"slotId":id(62),"name":"09:00"}]})));
    assert_eq!(graph.slots[0].id, id(62));
    fixture.db.execute("UPDATE behaviors SET parent_behavior_id=NULL,inherit_parent_schedule=0 WHERE parent_behavior_id=?1",[id(60)]).unwrap();
    assert!(db::by_id::<Behavior>(&fixture.db, &fixture.profile, &id(60)).unwrap().is_routine_parent());
    assert_eq!(behavior::graph(&fixture.db, &fixture.profile, &id(40)).unwrap().slots[0].id, id(42));
    assert_eq!(fixture.count("behavior_configuration_events"), history);
}
