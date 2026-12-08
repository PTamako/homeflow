-- Allow annual recurring routines while preserving every existing routine
-- and its dependent occurrence, assignment, and pet-care history.
CREATE TABLE routine_marks_yearly_backup AS
SELECT * FROM routine_marks;

CREATE TABLE routine_occurrence_assignments_yearly_backup AS
SELECT * FROM routine_occurrence_assignments;

CREATE TABLE pet_health_routine_yearly_backup AS
SELECT id, source_routine_id
FROM pet_health_records
WHERE source_routine_id IS NOT NULL;

CREATE TABLE routines_yearly_new (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL REFERENCES users(id),
  visibility TEXT NOT NULL CHECK(visibility IN ('private','household')),
  assigned_to TEXT REFERENCES users(id),
  subject_profile_id TEXT REFERENCES family_profiles(id),
  title TEXT NOT NULL,
  repeat_type TEXT NOT NULL CHECK(repeat_type IN ('daily','weekly','monthly','yearly','interval')),
  repeat_config TEXT NOT NULL DEFAULT '{}',
  anchor_date TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  next_due_on TEXT,
  health_record_type TEXT
    CHECK(health_record_type IS NULL OR health_record_type IN
      ('deworm','vaccination','vet','medication','grooming','other')),
  remind_enabled INTEGER NOT NULL DEFAULT 1 CHECK(remind_enabled IN (0,1)),
  deleted_at TEXT,
  reminder_only INTEGER NOT NULL DEFAULT 0 CHECK(reminder_only IN (0,1))
);

INSERT INTO routines_yearly_new (
  id,household_id,created_by,visibility,assigned_to,subject_profile_id,title,
  repeat_type,repeat_config,anchor_date,enabled,created_at,updated_at,
  next_due_on,health_record_type,remind_enabled,deleted_at,reminder_only
)
SELECT
  id,household_id,created_by,visibility,assigned_to,subject_profile_id,title,
  repeat_type,repeat_config,anchor_date,enabled,created_at,updated_at,
  next_due_on,health_record_type,remind_enabled,deleted_at,reminder_only
FROM routines;

-- Child rows are backed up because dropping the old parent invokes ON DELETE
-- actions. Restore them after the replacement table takes the original name.
DROP TABLE routines;
ALTER TABLE routines_yearly_new RENAME TO routines;

CREATE INDEX idx_routines_household ON routines(household_id,enabled);
CREATE INDEX idx_routines_next_due ON routines(household_id,enabled,next_due_on);

INSERT INTO routine_marks(routine_id,occurrence_on,completed_at,completed_by,skipped_at)
SELECT routine_id,occurrence_on,completed_at,completed_by,skipped_at
FROM routine_marks_yearly_backup;

INSERT INTO routine_occurrence_assignments(
  household_id,routine_id,occurrence_on,assignee_user_id,bonus_points,
  created_at,updated_at,second_assignee_user_id
)
SELECT
  household_id,routine_id,occurrence_on,assignee_user_id,bonus_points,
  created_at,updated_at,second_assignee_user_id
FROM routine_occurrence_assignments_yearly_backup;

UPDATE pet_health_records
SET source_routine_id=(
  SELECT source_routine_id FROM pet_health_routine_yearly_backup
  WHERE pet_health_routine_yearly_backup.id=pet_health_records.id
)
WHERE id IN (SELECT id FROM pet_health_routine_yearly_backup);

DROP TABLE routine_marks_yearly_backup;
DROP TABLE routine_occurrence_assignments_yearly_backup;
DROP TABLE pet_health_routine_yearly_backup;

CREATE TRIGGER points_routine_permanent_delete
AFTER DELETE ON routines
BEGIN
  DELETE FROM completion_points WHERE household_id=OLD.household_id
    AND kind='routine' AND source_id=OLD.id;
END;

CREATE TRIGGER points_routine_visibility
AFTER UPDATE OF visibility ON routines
WHEN OLD.visibility<>NEW.visibility
BEGIN
  UPDATE completion_points SET visibility=NEW.visibility
  WHERE household_id=NEW.household_id AND kind='routine' AND source_id=NEW.id;
END;
