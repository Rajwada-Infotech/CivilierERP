-- ============================================================
-- Migration: 743-followup-recurring-tasks.sql
--
-- Follow-up: recurring tasks (the "Follow-up Module Workflow – Recurring Tasks" spec). A task is given to one person
-- with a frequency (Daily / Weekly / Monthly); every period gets one entry, Pending while the period is open, Updated
-- once the assignee posts an update with a live photo inside the period, Missing when the period ends without one.
-- Periods are calendar periods in India time: a day, a Monday-to-Sunday week, a calendar month.
--
--   FollowUpRecurringTask   the task: title, description, frequency, assignee, start / end, active
--   FollowUpRecurringEntry  one row per task per period; the update (text + live photo), the reminders sent, the time
--                           it was marked Missing, and an authorised correction (a Missing entry is never deleted)
--
-- Bell reminders go to dbo.SaNotification (RefType 'followup_entry') and to the phone through push; the entry records
-- when each reminder went out so none is sent twice.
-- Safe to run again.
-- ============================================================

SET NOCOUNT ON;
GO

IF OBJECT_ID(N'dbo.FollowUpRecurringTask', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.FollowUpRecurringTask (
    Id           INT IDENTITY(1,1) PRIMARY KEY,
    Title        NVARCHAR(200)  NOT NULL,
    Description  NVARCHAR(2000) NULL,
    Frequency    NVARCHAR(10)   NOT NULL CONSTRAINT CK_FollowUpRecurringTask_Frequency CHECK (Frequency IN (N'Daily', N'Weekly', N'Monthly')),
    AssigneeId   INT            NOT NULL,
    StartDate    DATE           NOT NULL,
    EndDate      DATE           NULL,
    IsActive     BIT            NOT NULL CONSTRAINT DF_FollowUpRecurringTask_IsActive DEFAULT 1,
    CreatedBy    INT            NULL,
    CreatedAt    DATETIME2(3)   NOT NULL CONSTRAINT DF_FollowUpRecurringTask_CreatedAt DEFAULT SYSUTCDATETIME(),
    UpdatedBy    INT            NULL,
    UpdatedAt    DATETIME2(3)   NULL,
    CONSTRAINT CK_FollowUpRecurringTask_Dates CHECK (EndDate IS NULL OR EndDate >= StartDate)
  );
  CREATE INDEX IX_FollowUpRecurringTask_Assignee ON dbo.FollowUpRecurringTask (AssigneeId, IsActive);
END
GO

IF OBJECT_ID(N'dbo.FollowUpRecurringEntry', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.FollowUpRecurringEntry (
    Id               INT IDENTITY(1,1) PRIMARY KEY,
    TaskId           INT           NOT NULL CONSTRAINT FK_FollowUpRecurringEntry_Task REFERENCES dbo.FollowUpRecurringTask (Id),
    AssigneeId       INT           NOT NULL,          -- who owed this period's update (the task's assignee at the time)
    PeriodStart      DATE          NOT NULL,
    PeriodEnd        DATE          NOT NULL,
    Status           NVARCHAR(10)  NOT NULL CONSTRAINT DF_FollowUpRecurringEntry_Status DEFAULT N'Pending'
                       CONSTRAINT CK_FollowUpRecurringEntry_Status CHECK (Status IN (N'Pending', N'Updated', N'Missing')),
    UpdateRemarks       NVARCHAR(2000) NULL,
    Photo            NVARCHAR(MAX) NULL,               -- data:image/jpeg;base64,… taken with the camera at the update
    SubmittedAt      DATETIME2(3)  NULL,
    SubmittedBy      INT           NULL,
    MissedMarkedAt   DATETIME2(3)  NULL,
    OpenReminderAt   DATETIME2(3)  NULL,               -- "period open" reminder sent
    DueReminderAt    DATETIME2(3)  NULL,               -- "ends soon, still pending" reminder sent
    MissedNoticeAt   DATETIME2(3)  NULL,               -- "logged as Missing" note sent
    CorrectedBy      INT           NULL,               -- an authorised correction of a Missing entry
    CorrectedAt      DATETIME2(3)  NULL,
    CorrectionNote   NVARCHAR(500) NULL,
    CreatedAt        DATETIME2(3)  NOT NULL CONSTRAINT DF_FollowUpRecurringEntry_CreatedAt DEFAULT SYSUTCDATETIME(),
    CONSTRAINT UQ_FollowUpRecurringEntry_Period UNIQUE (TaskId, PeriodStart)
  );
  CREATE INDEX IX_FollowUpRecurringEntry_Assignee ON dbo.FollowUpRecurringEntry (AssigneeId, Status, PeriodEnd);
  CREATE INDEX IX_FollowUpRecurringEntry_Status ON dbo.FollowUpRecurringEntry (Status, PeriodEnd);
END
GO

-- The managers' page (set up tasks, see every task's history and the missed log, correct a Missing entry). An
-- assignee posts their own updates without it.
MERGE dbo.PageDefinitions AS tgt
USING (VALUES
  ('followup-recurring-tasks', 'Recurring Tasks', 'Follow-Up', 'Follow-Up', 'view,create,edit', 6, 1, 'migration-743')
) AS src (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy)
ON tgt.PageKey = src.PageKey
WHEN NOT MATCHED THEN
  INSERT (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
  VALUES (src.PageKey, src.Label, src.Module, src.GroupName, src.Actions, src.SortOrder, src.IsActive, src.CreatedBy, SYSDATETIME());
GO
