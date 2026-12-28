-- Migration: 794-followup-recurring-followups-transfers.sql
-- Follow-up recurring tasks (743, 784): repeated follow-ups on an occurrence, task transfers, and the Performance Report.
--
--   FollowUpRecurringFollowUp  every follow-up on an occurrence (entry): who, when, the note and the progress then.
--                              Never updated or deleted; any number per occurrence.
--   FollowUpRecurringEntry     + Progress / FollowUpCount / LastFollowUpAt / LastNote: the latest follow-up's figures,
--                              kept on the entry so the report reads them without a subquery per row.
--   FollowUpRecurringTransfer  every hand-over of a task (A -> B -> C, or back): from, to, by, when, the reason, and the
--                              first period that moved (EffectiveFrom). Kind 'Transfer' is the assignee's own (reason
--                              required); 'Reassign' is a change of assignee in the Recurring Tasks form.
--   PageDefinitions            'followup-recurring-report' is shown as "Performance Report" (key and route unchanged).
-- Idempotent.

IF OBJECT_ID(N'dbo.FollowUpRecurringFollowUp', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.FollowUpRecurringFollowUp (
    Id         INT IDENTITY(1,1) PRIMARY KEY,
    EntryId    INT            NOT NULL CONSTRAINT FK_FollowUpRecurringFollowUp_Entry REFERENCES dbo.FollowUpRecurringEntry (Id),
    TaskId     INT            NOT NULL CONSTRAINT FK_FollowUpRecurringFollowUp_Task REFERENCES dbo.FollowUpRecurringTask (Id),
    UserId     INT            NOT NULL,
    Note       NVARCHAR(2000) NOT NULL,
    Progress   TINYINT        NOT NULL CONSTRAINT CK_FollowUpRecurringFollowUp_Progress CHECK (Progress BETWEEN 0 AND 100),
    CreatedAt  DATETIME2(3)   NOT NULL CONSTRAINT DF_FollowUpRecurringFollowUp_CreatedAt DEFAULT SYSUTCDATETIME()
  );
  -- An occurrence's follow-ups, newest first (keyset pages by Id); a task's whole history likewise.
  CREATE INDEX IX_FollowUpRecurringFollowUp_Entry ON dbo.FollowUpRecurringFollowUp (EntryId, Id DESC);
  CREATE INDEX IX_FollowUpRecurringFollowUp_Task ON dbo.FollowUpRecurringFollowUp (TaskId, Id DESC);
END
GO

IF COL_LENGTH(N'dbo.FollowUpRecurringEntry', N'Progress') IS NULL
  ALTER TABLE dbo.FollowUpRecurringEntry ADD Progress TINYINT NOT NULL CONSTRAINT DF_FollowUpRecurringEntry_Progress DEFAULT 0;
GO
IF COL_LENGTH(N'dbo.FollowUpRecurringEntry', N'FollowUpCount') IS NULL
  ALTER TABLE dbo.FollowUpRecurringEntry ADD FollowUpCount INT NOT NULL CONSTRAINT DF_FollowUpRecurringEntry_FollowUpCount DEFAULT 0;
GO
IF COL_LENGTH(N'dbo.FollowUpRecurringEntry', N'LastFollowUpAt') IS NULL
  ALTER TABLE dbo.FollowUpRecurringEntry ADD LastFollowUpAt DATETIME2(3) NULL;
GO
IF COL_LENGTH(N'dbo.FollowUpRecurringEntry', N'LastNote') IS NULL
  ALTER TABLE dbo.FollowUpRecurringEntry ADD LastNote NVARCHAR(300) NULL;
GO
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_FollowUpRecurringEntry_Progress')
  ALTER TABLE dbo.FollowUpRecurringEntry ADD CONSTRAINT CK_FollowUpRecurringEntry_Progress CHECK (Progress BETWEEN 0 AND 100);
GO
-- A period already updated was completed.
UPDATE dbo.FollowUpRecurringEntry SET Progress = 100 WHERE Status = N'Updated' AND Progress <> 100;
GO

IF OBJECT_ID(N'dbo.FollowUpRecurringTransfer', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.FollowUpRecurringTransfer (
    Id             INT IDENTITY(1,1) PRIMARY KEY,
    TaskId         INT            NOT NULL CONSTRAINT FK_FollowUpRecurringTransfer_Task REFERENCES dbo.FollowUpRecurringTask (Id),
    FromUserId     INT            NOT NULL,
    ToUserId       INT            NOT NULL,
    TransferredBy  INT            NOT NULL,
    TransferredAt  DATETIME2(3)   NOT NULL CONSTRAINT DF_FollowUpRecurringTransfer_At DEFAULT SYSUTCDATETIME(),
    EffectiveFrom  DATE           NOT NULL,
    Reason         NVARCHAR(1000) NULL,
    Kind           NVARCHAR(10)   NOT NULL CONSTRAINT DF_FollowUpRecurringTransfer_Kind DEFAULT N'Transfer'
                     CONSTRAINT CK_FollowUpRecurringTransfer_Kind CHECK (Kind IN (N'Transfer', N'Reassign')),
    CONSTRAINT CK_FollowUpRecurringTransfer_NotSelf CHECK (FromUserId <> ToUserId)
  );
  CREATE INDEX IX_FollowUpRecurringTransfer_Task ON dbo.FollowUpRecurringTransfer (TaskId, TransferredAt);
  CREATE INDEX IX_FollowUpRecurringTransfer_From ON dbo.FollowUpRecurringTransfer (FromUserId, TransferredAt);
  CREATE INDEX IX_FollowUpRecurringTransfer_To ON dbo.FollowUpRecurringTransfer (ToUserId, TransferredAt);
END
GO

-- The Performance Report reads a date range of entries across every task (grouped by task and holder).
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_FollowUpRecurringEntry_Period' AND object_id = OBJECT_ID(N'dbo.FollowUpRecurringEntry'))
  CREATE INDEX IX_FollowUpRecurringEntry_Period ON dbo.FollowUpRecurringEntry (PeriodStart)
    INCLUDE (TaskId, AssigneeId, PeriodEnd, Status, Progress, FollowUpCount);
GO

UPDATE dbo.PageDefinitions SET Label = N'Performance Report'
WHERE PageKey = N'followup-recurring-report' AND Label <> N'Performance Report';
GO

PRINT 'Migration 794: recurring follow-ups, transfers, Performance Report label.';
GO
