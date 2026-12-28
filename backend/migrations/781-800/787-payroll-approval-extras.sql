-- Migration 787: payroll phase 2.
-- PayrollRunExtra = the approved overtime and incentive records each run pays. A record can be in one run only, so it is
-- never paid twice; deleting a run frees its records.
-- A run is now Draft > Processed > Approved > Locked. PayrollRunLog = who processed, approved, sent back and locked it.

IF OBJECT_ID('dbo.PayrollRunExtra', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.PayrollRunExtra (
    RunExtraId    INT IDENTITY(1,1) CONSTRAINT PK_PayrollRunExtra PRIMARY KEY,
    PayrollRunId  INT            NOT NULL,
    EmployeeId    INT            NOT NULL,
    Kind          NVARCHAR(20)   NOT NULL,
    SourceId      INT            NOT NULL,   -- OvertimeRecord.OvertimeId / IncentiveRecord.IncentiveId
    Hours         DECIMAL(6, 2)  NULL,
    HourlyRate    DECIMAL(18, 4) NULL,
    Multiplier    DECIMAL(4, 2)  NULL,
    Amount        DECIMAL(18, 2) NOT NULL,
    CONSTRAINT CK_PayrollRunExtra_Kind CHECK (Kind IN (N'Overtime', N'Incentive')),
    CONSTRAINT UQ_PayrollRunExtra_Source UNIQUE (Kind, SourceId),
    CONSTRAINT FK_PayrollRunExtra_Run FOREIGN KEY (PayrollRunId) REFERENCES dbo.PayrollRun (PayrollRunId) ON DELETE CASCADE,
    CONSTRAINT FK_PayrollRunExtra_Employee FOREIGN KEY (EmployeeId) REFERENCES dbo.EmployeeMaster (EmployeeId)
  );
  CREATE INDEX IX_PayrollRunExtra_RunEmp ON dbo.PayrollRunExtra (PayrollRunId, EmployeeId);
END
GO

IF OBJECT_ID('dbo.PayrollRunLog', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.PayrollRunLog (
    LogId         INT IDENTITY(1,1) CONSTRAINT PK_PayrollRunLog PRIMARY KEY,
    PayrollRunId  INT            NOT NULL,   -- no foreign key: kept when a run is deleted
    Action        NVARCHAR(20)   NOT NULL,   -- Processed | Approved | SentBack | Locked | Deleted
    Note          NVARCHAR(500)  NULL,
    ByUserId      INT            NULL,
    ByName        NVARCHAR(150)  NULL,
    At            DATETIME2(0)   NOT NULL CONSTRAINT DF_PayrollRunLog_At DEFAULT SYSUTCDATETIME()
  );
  CREATE INDEX IX_PayrollRunLog_Run ON dbo.PayrollRunLog (PayrollRunId, LogId);
END
GO

IF COL_LENGTH('dbo.PayrollRun', 'ApprovedAt') IS NULL
  ALTER TABLE dbo.PayrollRun ADD
    ApprovedBy     INT            NULL,
    ApprovedByName NVARCHAR(150)  NULL,
    ApprovedAt     DATETIME2(0)   NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_PayrollRun_Status' AND definition LIKE '%Approved%')
BEGIN
  IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_PayrollRun_Status')
    ALTER TABLE dbo.PayrollRun DROP CONSTRAINT CK_PayrollRun_Status;
  ALTER TABLE dbo.PayrollRun WITH CHECK ADD CONSTRAINT CK_PayrollRun_Status
    CHECK (Status IN (N'Draft', N'Processed', N'Approved', N'Locked'));
END
GO

-- Role Rights: Edit on "Payroll Approval" = may approve a payroll run or send it back.
IF NOT EXISTS (SELECT 1 FROM dbo.PageDefinitions WHERE PageKey = N'payroll-approval')
  INSERT INTO dbo.PageDefinitions (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
  VALUES (N'payroll-approval', N'Payroll Approval', N'HR and Payroll', N'HR and Payroll', N'view,edit', 11, 1, N'migration-787', SYSDATETIME());
GO

PRINT '787-payroll-approval-extras applied successfully.';
GO
