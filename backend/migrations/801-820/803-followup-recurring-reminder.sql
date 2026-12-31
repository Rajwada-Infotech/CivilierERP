-- Migration: 803-followup-recurring-reminder.sql
-- A repeating task's own reminder: the time of day (Daily), the weekday and time (Weekly) or the day of the month
-- and time (Monthly) at which its assignee is reminded of the open update. Left empty, the standard reminders apply.
-- ReminderDay: 1 = Monday … 7 = Sunday for Weekly; 1–31 for Monthly (a short month uses its last day). Idempotent.
IF COL_LENGTH(N'dbo.FollowUpRecurringTask', N'ReminderTime') IS NULL
  ALTER TABLE dbo.FollowUpRecurringTask ADD ReminderTime TIME(0) NULL;
GO
IF COL_LENGTH(N'dbo.FollowUpRecurringTask', N'ReminderDay') IS NULL
  ALTER TABLE dbo.FollowUpRecurringTask ADD ReminderDay TINYINT NULL
    CONSTRAINT CK_FollowUpRecurringTask_ReminderDay CHECK (ReminderDay BETWEEN 1 AND 31);
GO
PRINT 'Migration 803: repeating tasks can carry their own reminder.';
