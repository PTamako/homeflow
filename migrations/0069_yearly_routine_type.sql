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

-- Recreate the two dependent views around the table swap. SQLite invalidates
-- monthly_achievement_progress when its routines dependency is dropped.
-- Suppress mark-delete triggers during the parent-table rebuild. Completion
-- points are retained as-is and the original marks are restored below.
DROP TRIGGER points_routine_completed_insert;
DROP TRIGGER points_routine_completed_update;
DROP TRIGGER points_routine_reopened;
DROP TRIGGER points_routine_mark_deleted;
DROP TRIGGER monthly_achievement_task_added;
DROP TRIGGER monthly_achievement_task_removed;
DROP TRIGGER monthly_achievement_task_visibility;
DROP TRIGGER monthly_achievement_week_revoked;
DROP TRIGGER monthly_achievement_week_won;

DROP VIEW monthly_achievement_eligible;
DROP VIEW monthly_achievement_progress;

-- Child rows are backed up because dropping the old parent invokes ON DELETE
-- actions. Restore them after the replacement table takes the original name.
DROP TABLE routines;
ALTER TABLE routines_yearly_new RENAME TO routines;

CREATE INDEX idx_routines_household ON routines(household_id,enabled);
CREATE INDEX idx_routines_next_due ON routines(household_id,enabled,next_due_on);

-- Restore achievement views before routine marks are reinserted: their
-- completion triggers query monthly_achievement_eligible.
CREATE VIEW monthly_achievement_progress AS
WITH events AS (
 SELECT c.household_id AS household_id,c.earner_user_id AS user_id,
        strftime('%Y-%m',c.earned_at,'+9 hours') AS month_on,
        date(c.earned_at,'+9 hours') AS day_on,c.kind AS kind,
        CASE WHEN EXISTS (
          SELECT 1 FROM family_profiles p WHERE p.household_id=c.household_id
            AND p.type='pet' AND p.archived_at IS NULL AND
            p.id=COALESCE(t.subject_profile_id,r.subject_profile_id)
        ) THEN 1 ELSE 0 END AS pet_care
 FROM completion_points c
 LEFT JOIN tasks t ON c.kind='task' AND t.id=c.source_id AND t.household_id=c.household_id
 LEFT JOIN routines r ON c.kind='routine' AND r.id=c.source_id AND r.household_id=c.household_id
 WHERE c.visibility='household'
), stats AS (
 SELECT household_id,user_id,month_on,COUNT(*) AS task_done,
        COALESCE(SUM(kind='routine'),0) AS routine_done,
        COALESCE(SUM(pet_care),0) AS pet_care_done
 FROM events GROUP BY household_id,user_id,month_on
), days AS (
 SELECT DISTINCT household_id,user_id,month_on,day_on FROM events
), ordered_days AS (
 SELECT household_id,user_id,month_on,day_on,
        CAST(julianday(day_on) AS INTEGER) -
        ROW_NUMBER() OVER (
          PARTITION BY household_id,user_id,month_on ORDER BY day_on
        ) AS run_group
 FROM days
), streak_groups AS (
 SELECT household_id,user_id,month_on,COUNT(*) AS consecutive
 FROM ordered_days GROUP BY household_id,user_id,month_on,run_group
), streaks AS (
 SELECT household_id,user_id,month_on,MAX(consecutive) AS longest_streak
 FROM streak_groups GROUP BY household_id,user_id,month_on
), wins AS (
 SELECT household_id,user_id,strftime('%Y-%m',awarded_at,'+9 hours') AS month_on,
        COUNT(*) AS weekly_wins
 FROM weekly_challenge_awards
 GROUP BY household_id,user_id,strftime('%Y-%m',awarded_at,'+9 hours')
)
SELECT s.household_id,s.user_id,s.month_on,s.task_done,s.routine_done,
       s.pet_care_done,COALESCE(st.longest_streak,0) AS longest_streak,
       COALESCE(w.weekly_wins,0) AS weekly_wins
FROM stats s
LEFT JOIN streaks st ON st.household_id=s.household_id
 AND st.user_id=s.user_id AND st.month_on=s.month_on
LEFT JOIN wins w ON w.household_id=s.household_id
 AND w.user_id=s.user_id AND w.month_on=s.month_on;

CREATE VIEW monthly_achievement_eligible AS
WITH badge_rules(badge_id,points,metric,target) AS (
 VALUES ('first',5,'tasks',1),
        ('routines',15,'routines',5),
        ('challenge',20,'weekly',1),
        ('master',35,'tasks',30),
        ('pet',45,'pet',15),
        ('streak',60,'streak',14)
)
SELECT p.household_id,p.user_id,p.month_on,b.badge_id,b.points
FROM monthly_achievement_progress p CROSS JOIN badge_rules b
WHERE (b.metric='tasks' AND p.task_done>=b.target)
   OR (b.metric='routines' AND p.routine_done>=b.target)
   OR (b.metric='weekly' AND p.weekly_wins>=b.target)
   OR (b.metric='pet' AND p.pet_care_done>=b.target)
   OR (b.metric='streak' AND p.longest_streak>=b.target);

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

-- Restore achievement triggers after both dependent views are available.
CREATE TRIGGER monthly_achievement_task_added AFTER INSERT ON completion_points
WHEN NEW.visibility='household'
BEGIN
 INSERT OR IGNORE INTO monthly_achievement_awards
 (household_id,user_id,month_on,badge_id,points,awarded_at)
 SELECT e.household_id,e.user_id,e.month_on,e.badge_id,e.points,
        strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM monthly_achievement_eligible e
 WHERE e.household_id=NEW.household_id AND e.user_id=NEW.earner_user_id
   AND e.month_on=strftime('%Y-%m',NEW.earned_at,'+9 hours');
END;

CREATE TRIGGER monthly_achievement_task_removed AFTER DELETE ON completion_points
WHEN OLD.visibility='household'
BEGIN
 DELETE FROM monthly_achievement_awards
 WHERE household_id=OLD.household_id AND user_id=OLD.earner_user_id
   AND month_on=strftime('%Y-%m',OLD.earned_at,'+9 hours')
   AND NOT EXISTS (
     SELECT 1 FROM monthly_achievement_eligible e
     WHERE e.household_id=monthly_achievement_awards.household_id
       AND e.user_id=monthly_achievement_awards.user_id
       AND e.month_on=monthly_achievement_awards.month_on
       AND e.badge_id=monthly_achievement_awards.badge_id
   );
END;

CREATE TRIGGER monthly_achievement_task_visibility AFTER UPDATE OF visibility ON completion_points
WHEN OLD.visibility<>NEW.visibility
BEGIN
 DELETE FROM monthly_achievement_awards
 WHERE household_id=OLD.household_id AND user_id=OLD.earner_user_id
   AND month_on=strftime('%Y-%m',OLD.earned_at,'+9 hours')
   AND NOT EXISTS (
     SELECT 1 FROM monthly_achievement_eligible e
     WHERE e.household_id=monthly_achievement_awards.household_id
       AND e.user_id=monthly_achievement_awards.user_id
       AND e.month_on=monthly_achievement_awards.month_on
       AND e.badge_id=monthly_achievement_awards.badge_id
   );
 INSERT OR IGNORE INTO monthly_achievement_awards
 (household_id,user_id,month_on,badge_id,points,awarded_at)
 SELECT e.household_id,e.user_id,e.month_on,e.badge_id,e.points,
        strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM monthly_achievement_eligible e
 WHERE e.household_id=NEW.household_id AND e.user_id=NEW.earner_user_id
   AND e.month_on=strftime('%Y-%m',NEW.earned_at,'+9 hours');
END;

CREATE TRIGGER monthly_achievement_week_revoked AFTER DELETE ON weekly_challenge_awards
BEGIN
 DELETE FROM monthly_achievement_awards
 WHERE household_id=OLD.household_id AND user_id=OLD.user_id
   AND month_on=strftime('%Y-%m',OLD.awarded_at,'+9 hours')
   AND NOT EXISTS (
     SELECT 1 FROM monthly_achievement_eligible e
     WHERE e.household_id=monthly_achievement_awards.household_id
       AND e.user_id=monthly_achievement_awards.user_id
       AND e.month_on=monthly_achievement_awards.month_on
       AND e.badge_id=monthly_achievement_awards.badge_id
   );
END;

CREATE TRIGGER monthly_achievement_week_won AFTER INSERT ON weekly_challenge_awards
BEGIN
 INSERT OR IGNORE INTO monthly_achievement_awards
 (household_id,user_id,month_on,badge_id,points,awarded_at)
 SELECT e.household_id,e.user_id,e.month_on,e.badge_id,e.points,
        strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM monthly_achievement_eligible e
 WHERE e.household_id=NEW.household_id AND e.user_id=NEW.user_id
   AND e.month_on=strftime('%Y-%m',NEW.awarded_at,'+9 hours');
END;

-- Restore normal routine-mark behavior only after all historical marks return.
CREATE TRIGGER points_routine_completed_insert
AFTER INSERT ON routine_marks
WHEN NEW.completed_at IS NOT NULL AND NEW.completed_by IS NOT NULL
BEGIN
 INSERT OR IGNORE INTO completion_points
 (household_id,kind,source_id,occurrence_on,earner_user_id,visibility,points,earned_at)
 SELECT r.household_id,'routine',NEW.routine_id,NEW.occurrence_on,
 NEW.completed_by,r.visibility,10,strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM routines r WHERE r.id=NEW.routine_id AND r.deleted_at IS NULL AND r.reminder_only=0;
END;

CREATE TRIGGER points_routine_completed_update
AFTER UPDATE OF completed_at,completed_by ON routine_marks
WHEN OLD.completed_at IS NULL AND NEW.completed_at IS NOT NULL
 AND NEW.completed_by IS NOT NULL
BEGIN
 INSERT OR IGNORE INTO completion_points
 (household_id,kind,source_id,occurrence_on,earner_user_id,visibility,points,earned_at)
 SELECT r.household_id,'routine',NEW.routine_id,NEW.occurrence_on,
 NEW.completed_by,r.visibility,10,strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM routines r WHERE r.id=NEW.routine_id AND r.deleted_at IS NULL AND r.reminder_only=0;
END;

CREATE TRIGGER points_routine_mark_deleted
AFTER DELETE ON routine_marks
BEGIN
 DELETE FROM completion_points WHERE kind='routine'
   AND source_id=OLD.routine_id AND occurrence_on=OLD.occurrence_on;
END;

CREATE TRIGGER points_routine_reopened
AFTER UPDATE OF completed_at ON routine_marks
WHEN OLD.completed_at IS NOT NULL AND NEW.completed_at IS NULL
BEGIN
 DELETE FROM completion_points WHERE kind='routine'
   AND source_id=NEW.routine_id AND occurrence_on=NEW.occurrence_on;
END;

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
