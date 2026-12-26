-- ============================================================
-- Migration: 784-followup-recurring-nesting-not-updated.sql
--
-- Follow-up recurring tasks (migration 743):
--   * Nesting: a task can sit under another (FollowUpRecurringTask.ParentTaskId), so related checks are planned
--     together; Recurring Tasks lists sub-tasks under their parent.
--   * Not updated: the assignee can report a period as not done, with the reason (FollowUpRecurringEntry.Status
--     'NotUpdated', the reason in UpdateRemarks). It closes the period without a Missing mark and stops its reminders;
--     the update itself can still be posted while the period is open.
--
-- Safe to run again.
-- ============================================================

SET NOCOUNT ON;
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.FollowUpRecurringTask') AND name = N'ParentTaskId')
BEGIN
  ALTER TABLE dbo.FollowUpRecurringTask ADD ParentTaskId INT NULL
    CONSTRAINT FK_FollowUpRecurringTask_Parent REFERENCES dbo.FollowUpRecurringTask (Id);
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.FollowUpRecurringTask') AND name = N'IX_FollowUpRecurringTask_Parent')
  CREATE INDEX IX_FollowUpRecurringTask_Parent ON dbo.FollowUpRecurringTask (ParentTaskId) WHERE ParentTaskId IS NOT NULL;
GO

-- The entry states, now with NotUpdated.
IF NOT EXISTS (
  SELECT 1 FROM sys.check_constraints
   WHERE name = N'CK_FollowUpRecurringEntry_Status' AND definition LIKE N'%NotUpdated%')
BEGIN
  IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_FollowUpRecurringEntry_Status')
    ALTER TABLE dbo.FollowUpRecurringEntry DROP CONSTRAINT CK_FollowUpRecurringEntry_Status;
  ALTER TABLE dbo.FollowUpRecurringEntry ADD CONSTRAINT CK_FollowUpRecurringEntry_Status
    CHECK (Status IN (N'Pending', N'Updated', N'NotUpdated', N'Missing'));
END
GO

PRINT 'Migration 784: recurring tasks nesting and Not updated.';
