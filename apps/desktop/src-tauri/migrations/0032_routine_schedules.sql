-- Rebuild the Behavior table to allow a parent to keep an empty schedule graph.
-- As in migration 0027, the runner suspends foreign keys and verifies them before commit.
PRAGMA legacy_alter_table = ON;

CREATE TABLE behaviors_v32 (
    active INTEGER NOT NULL CHECK (active IN (0,1)),
    archived_at TEXT,
    browser_reminder_enabled INTEGER NOT NULL CHECK (browser_reminder_enabled IN (0,1)),
    category_id TEXT,
    created_at TEXT NOT NULL,
    current_configuration_event_id TEXT,
    description TEXT,
    email_reminder_enabled INTEGER NOT NULL CHECK (email_reminder_enabled IN (0,1)),
    id TEXT PRIMARY KEY NOT NULL,
    recurrence_rule TEXT CHECK (recurrence_rule IS NULL OR json_valid(recurrence_rule)),
    reminder_offset_minutes INTEGER NOT NULL,
    scheduled_time TEXT,
    timezone TEXT NOT NULL,
    title TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    archive_notes TEXT NOT NULL DEFAULT '[]'
        CHECK (json_valid(archive_notes) AND json_type(archive_notes) = 'array'),
    default_duration_minutes INTEGER
        CHECK (default_duration_minutes IS NULL OR default_duration_minutes BETWEEN 1 AND 1440),
    auto_archived_at TEXT
        CHECK (auto_archived_at IS NULL OR (active = 0 AND archived_at IS NOT NULL)),
    location_text TEXT
        CHECK (location_text IS NULL OR (
            length(trim(location_text)) BETWEEN 1 AND 500
            AND location_text = trim(location_text)
        )),
    where_kind TEXT
        CHECK (where_kind IS NULL OR where_kind IN ('anywhere', 'home', 'place')),
    end_on TEXT
        CHECK (end_on IS NULL OR (
            length(end_on) = 10
            AND end_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
            AND end_on >= '0001-01-01'
            AND end_on <= '9999-12-30'
            AND date(end_on, '+0 days') = end_on
        )),
    end_time TEXT
        CHECK (end_time IS NULL OR (
            end_on IS NOT NULL
            AND length(end_time) = 8
            AND end_time GLOB '[0-2][0-9]:[0-5][0-9]:00'
            AND end_time < '24:00:00'
        )),
    pause_from_on TEXT
        CHECK (pause_from_on IS NULL OR (
            length(pause_from_on) = 10
            AND pause_from_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
            AND pause_from_on >= '0001-01-01'
            AND date(pause_from_on, '+0 days') = pause_from_on
        )),
    pause_from_time TEXT
        CHECK (pause_from_time IS NULL OR (
            pause_from_on IS NOT NULL
            AND length(pause_from_time) = 8
            AND pause_from_time GLOB '[0-2][0-9]:[0-5][0-9]:00'
            AND pause_from_time < '24:00:00'
        )),
    pause_back_on TEXT
        CHECK (
            (pause_back_on IS NULL) = (pause_from_on IS NULL)
            AND (
                pause_back_on IS NULL OR (
                    length(pause_back_on) = 10
                    AND pause_back_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                    AND date(pause_back_on, '+0 days') = pause_back_on
                    AND pause_back_on > pause_from_on
                )
            )
        ),
    is_opportunity INTEGER NOT NULL DEFAULT 0 CHECK (is_opportunity IN (0,1)),
    parent_behavior_id TEXT REFERENCES behaviors(id) ON DELETE SET NULL CHECK (parent_behavior_id IS NULL OR parent_behavior_id <> id),
    sub_behavior_sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sub_behavior_sort_order >= 0),
    inherit_parent_schedule INTEGER NOT NULL DEFAULT 0 CHECK (inherit_parent_schedule IN (0,1) AND (parent_behavior_id IS NOT NULL OR inherit_parent_schedule = 0)),
    alongside INTEGER CHECK (alongside IS NULL OR alongside IN (0,1)),
    routine_schedule TEXT CHECK (routine_schedule IS NULL OR (
      json_valid(routine_schedule) AND is_opportunity = 0 AND (
        (json_extract(routine_schedule, '$.kind') IS 'parent' AND parent_behavior_id IS NULL AND json_type(routine_schedule, '$.times') IS 'array')
        OR (json_extract(routine_schedule, '$.kind') IS 'follow' AND inherit_parent_schedule = 1
            AND json_type(routine_schedule, '$.slotIds') IS 'array' AND json_array_length(routine_schedule, '$.slotIds') > 0)
      ))),
    UNIQUE (user_id, id),
    FOREIGN KEY (user_id, category_id) REFERENCES categories(user_id, id),
    FOREIGN KEY (user_id, id, current_configuration_event_id) REFERENCES behavior_configuration_events(user_id, behavior_id, id) DEFERRABLE INITIALLY DEFERRED,
    CHECK (length(trim(title)) > 0),
    CHECK (length(trim(timezone)) > 0),
    CHECK (json_type(recurrence_rule) = 'object'),
    CHECK ((recurrence_rule IS NOT NULL AND scheduled_time IS NOT NULL)
      OR is_opportunity = 1 OR json_extract(routine_schedule, '$.kind') IS 'parent')
) STRICT;

INSERT INTO behaviors_v32 (
    active, archived_at, browser_reminder_enabled, category_id, created_at,
    current_configuration_event_id, description, email_reminder_enabled, id, recurrence_rule,
    reminder_offset_minutes, scheduled_time, timezone, title, updated_at, user_id,
    archive_notes, default_duration_minutes, auto_archived_at, location_text, where_kind,
    end_on, end_time, pause_from_on, pause_from_time, pause_back_on, is_opportunity,
    parent_behavior_id, sub_behavior_sort_order, inherit_parent_schedule, alongside
)
SELECT
    active, archived_at, browser_reminder_enabled, category_id, created_at,
    current_configuration_event_id, description, email_reminder_enabled, id, recurrence_rule,
    reminder_offset_minutes, scheduled_time, timezone, title, updated_at, user_id,
    archive_notes, default_duration_minutes, auto_archived_at, location_text, where_kind,
    end_on, end_time, pause_from_on, pause_from_time, pause_back_on, is_opportunity,
    parent_behavior_id, sub_behavior_sort_order, inherit_parent_schedule, alongside
FROM behaviors;

DROP TABLE behaviors;
ALTER TABLE behaviors_v32 RENAME TO behaviors;

CREATE TRIGGER behaviors_data_revision_insert AFTER INSERT ON behaviors BEGIN UPDATE local_data_revision SET revision=revision+1 WHERE user_id=NEW.user_id; END;
CREATE TRIGGER behaviors_data_revision_update AFTER UPDATE ON behaviors WHEN OLD.active IS NOT NEW.active OR OLD.archived_at IS NOT NEW.archived_at OR OLD.browser_reminder_enabled IS NOT NEW.browser_reminder_enabled OR OLD.category_id IS NOT NEW.category_id OR OLD.created_at IS NOT NEW.created_at OR OLD.current_configuration_event_id IS NOT NEW.current_configuration_event_id OR OLD.description IS NOT NEW.description OR OLD.email_reminder_enabled IS NOT NEW.email_reminder_enabled OR OLD.id IS NOT NEW.id OR OLD.recurrence_rule IS NOT NEW.recurrence_rule OR OLD.reminder_offset_minutes IS NOT NEW.reminder_offset_minutes OR OLD.scheduled_time IS NOT NEW.scheduled_time OR OLD.timezone IS NOT NEW.timezone OR OLD.title IS NOT NEW.title OR OLD.updated_at IS NOT NEW.updated_at OR OLD.user_id IS NOT NEW.user_id OR OLD.is_opportunity IS NOT NEW.is_opportunity OR OLD.routine_schedule IS NOT NEW.routine_schedule BEGIN UPDATE local_data_revision SET revision=revision+1 WHERE user_id=NEW.user_id; END;
CREATE TRIGGER behaviors_data_revision_delete AFTER DELETE ON behaviors BEGIN UPDATE local_data_revision SET revision=revision+1 WHERE user_id=OLD.user_id; END;
CREATE TRIGGER behaviors_where_place_text_insert BEFORE INSERT ON behaviors
WHEN (NEW.where_kind IS 'place') <> (NEW.location_text IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Behavior Where and place text disagree.'); END;
CREATE TRIGGER behaviors_where_place_text_update BEFORE UPDATE OF where_kind, location_text ON behaviors
WHEN (NEW.where_kind IS 'place') <> (NEW.location_text IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'Behavior Where and place text disagree.'); END;

CREATE INDEX behaviors_parent_behavior_idx ON behaviors(user_id, parent_behavior_id)
WHERE parent_behavior_id IS NOT NULL;

-- The foreign key sets the link to NULL; clear the inherit flag first so the row check holds.
CREATE TRIGGER behaviors_sub_behavior_parent_delete BEFORE DELETE ON behaviors
BEGIN
  UPDATE behaviors SET parent_behavior_id = NULL, inherit_parent_schedule = 0, sub_behavior_sort_order = 0, routine_schedule = NULL
  WHERE parent_behavior_id = OLD.id;
END;

CREATE TRIGGER behaviors_sub_behavior_depth_insert BEFORE INSERT ON behaviors
WHEN NEW.parent_behavior_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'A Behavior cannot be its own parent.')
  WHERE NEW.parent_behavior_id = NEW.id;
  SELECT RAISE(ABORT, 'An opportunity Behavior can''t be part of a routine.')
  WHERE NEW.is_opportunity = 1 OR EXISTS (
    SELECT 1 FROM behaviors parent
    WHERE parent.id = NEW.parent_behavior_id AND parent.is_opportunity = 1
  );
  SELECT RAISE(ABORT, 'A sub-behavior cannot have sub-behaviors.')
  WHERE EXISTS (
    SELECT 1 FROM behaviors parent
    WHERE parent.id = NEW.parent_behavior_id AND parent.parent_behavior_id IS NOT NULL
  );
  SELECT RAISE(ABORT, 'A sub-behavior parent belongs to another profile.')
  WHERE EXISTS (
    SELECT 1 FROM behaviors parent
    WHERE parent.id = NEW.parent_behavior_id AND parent.user_id <> NEW.user_id
  );
END;

CREATE TRIGGER behaviors_sub_behavior_depth_update BEFORE UPDATE OF parent_behavior_id, user_id ON behaviors
WHEN NEW.parent_behavior_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'A Behavior cannot be its own parent.')
  WHERE NEW.parent_behavior_id = NEW.id;
  SELECT RAISE(ABORT, 'An opportunity Behavior can''t be part of a routine.')
  WHERE NEW.is_opportunity = 1 OR EXISTS (
    SELECT 1 FROM behaviors parent
    WHERE parent.id = NEW.parent_behavior_id AND parent.is_opportunity = 1
  );
  SELECT RAISE(ABORT, 'A sub-behavior cannot have sub-behaviors.')
  WHERE EXISTS (
    SELECT 1 FROM behaviors parent
    WHERE parent.id = NEW.parent_behavior_id AND parent.parent_behavior_id IS NOT NULL
  );
  SELECT RAISE(ABORT, 'A Behavior with sub-behaviors cannot become a sub-behavior.')
  WHERE EXISTS (SELECT 1 FROM behaviors child WHERE child.parent_behavior_id = NEW.id);
  SELECT RAISE(ABORT, 'A sub-behavior parent belongs to another profile.')
  WHERE EXISTS (
    SELECT 1 FROM behaviors parent
    WHERE parent.id = NEW.parent_behavior_id AND parent.user_id <> NEW.user_id
  );
END;

-- A parent with sub-behaviors cannot gain a parent through an insert either: an insert is a
-- new id, so no row can name it yet. The update trigger covers every other path.

-- Turning a Behavior into an opportunity: it must not be in a routine, as a step or a parent.
CREATE TRIGGER behaviors_sub_behavior_opportunity_update BEFORE UPDATE OF is_opportunity ON behaviors
WHEN NEW.is_opportunity = 1
BEGIN
  SELECT RAISE(ABORT, 'An opportunity Behavior can''t be part of a routine.')
  WHERE NEW.parent_behavior_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM behaviors child WHERE child.parent_behavior_id = NEW.id);
END;

-- Keep existing parent and child schedule IDs. The initial names match the hosted
-- backfill. A later first attachment promotes its parent in the same transaction.
CREATE VIEW default_routine_schedule AS
SELECT parent.id, json_object('kind','parent','times',json((
    SELECT json_group_array(json_object('slotId', ordered.id, 'name', ordered.clock || CASE WHEN ordered.n=1 THEN '' ELSE ' (' || ordered.n || ')' END))
    FROM (SELECT slot.id, substr(slot.start_time,1,5) AS clock,
        row_number() OVER (PARTITION BY substr(slot.start_time,1,5)
          ORDER BY schedule.sort_order NULLS LAST, slot.sort_order, slot.id) AS n
      FROM behavior_schedule_slots slot
      LEFT JOIN behavior_schedules schedule ON schedule.id = slot.behavior_schedule_id
      WHERE slot.behavior_id = parent.id AND slot.user_id = parent.user_id
      ORDER BY schedule.sort_order NULLS LAST, slot.sort_order, slot.id) ordered
))) AS metadata FROM behaviors parent;

UPDATE behaviors AS parent
SET routine_schedule = (SELECT metadata FROM default_routine_schedule WHERE id = parent.id)
WHERE EXISTS (SELECT 1 FROM behaviors child WHERE child.parent_behavior_id = parent.id);

UPDATE occurrence_sync_state SET stale = 1, stale_reason = 'behavior_updated', state_version = state_version + 1
WHERE EXISTS (SELECT 1 FROM behaviors parent WHERE parent.user_id = occurrence_sync_state.user_id AND parent.routine_schedule IS NOT NULL);

CREATE TRIGGER behaviors_revision_on_promotion AFTER UPDATE OF routine_schedule ON behaviors
WHEN OLD.routine_schedule IS NULL AND json_extract(NEW.routine_schedule, '$.kind') = 'parent' BEGIN
  UPDATE behavior_revisions SET revision = revision + 1 WHERE behavior_id = NEW.id AND user_id = NEW.user_id;
END;

CREATE TRIGGER behaviors_promote_parent_insert AFTER INSERT ON behaviors WHEN NEW.parent_behavior_id IS NOT NULL BEGIN
  UPDATE behaviors SET routine_schedule = (SELECT metadata FROM default_routine_schedule WHERE id = NEW.parent_behavior_id)
  WHERE id = NEW.parent_behavior_id AND user_id = NEW.user_id AND routine_schedule IS NULL;
END;
CREATE TRIGGER behaviors_promote_parent_update AFTER UPDATE OF parent_behavior_id ON behaviors
WHEN NEW.parent_behavior_id IS NOT NULL AND OLD.parent_behavior_id IS NOT NEW.parent_behavior_id BEGIN
  UPDATE behaviors SET routine_schedule = (SELECT metadata FROM default_routine_schedule WHERE id = NEW.parent_behavior_id)
  WHERE id = NEW.parent_behavior_id AND user_id = NEW.user_id AND routine_schedule IS NULL;
END;
PRAGMA legacy_alter_table = OFF;
