-- Migration 791: supplementary payroll and manual adjustments.
-- A supplementary run is an extra run for a month whose payroll is locked. PayrollRunEmployee.IsTopUp = 1 marks a row that
--   only adds to a salary already paid that month, so it never counts as the month's salary.
-- PayrollRunAdjustment = earnings and deductions HR adds by hand, with a reason; Kind Salary = pay this missed employee
--   the month's salary in a supplementary run.

IF COL_LENGTH('dbo.PayrollRun', 'RunType') IS NULL
  ALTER TABLE dbo.PayrollRun ADD
    RunType     NVARCHAR(20) NOT NULL CONSTRAINT DF_PayrollRun_RunType DEFAULT N'Regular',
    ParentRunId INT          NULL;
GO
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_PayrollRun_RunType')
  ALTER TABLE dbo.PayrollRun ADD CONSTRAINT CK_PayrollRun_RunType
    CHECK ((RunType = N'Regular' AND ParentRunId IS NULL) OR (RunType = N'Supplementary' AND ParentRunId IS NOT NULL));
GO
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = 'FK_PayrollRun_Parent')
  ALTER TABLE dbo.PayrollRun ADD CONSTRAINT FK_PayrollRun_Parent FOREIGN KEY (ParentRunId) REFERENCES dbo.PayrollRun (PayrollRunId);
GO

-- One regular run per company and month (as before), and one open supplementary run at a time for each.
IF EXISTS (SELECT 1 FROM sys.key_constraints WHERE name = 'UQ_PayrollRun_Period')
  ALTER TABLE dbo.PayrollRun DROP CONSTRAINT UQ_PayrollRun_Period;
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_PayrollRun_Regular' AND object_id = OBJECT_ID('dbo.PayrollRun'))
  CREATE UNIQUE INDEX UX_PayrollRun_Regular ON dbo.PayrollRun (CompanyId, PeriodMonth, PeriodYear) WHERE RunType = N'Regular';
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_PayrollRun_OpenExtra' AND object_id = OBJECT_ID('dbo.PayrollRun'))
  CREATE UNIQUE INDEX UX_PayrollRun_OpenExtra ON dbo.PayrollRun (ParentRunId) WHERE RunType = N'Supplementary' AND Status <> N'Locked';
GO

IF COL_LENGTH('dbo.PayrollRunEmployee', 'IsTopUp') IS NULL
  ALTER TABLE dbo.PayrollRunEmployee ADD IsTopUp BIT NOT NULL CONSTRAINT DF_PayrollRunEmployee_IsTopUp DEFAULT 0;
GO

IF OBJECT_ID('dbo.PayrollRunAdjustment', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.PayrollRunAdjustment (
    AdjustmentId  INT IDENTITY(1,1) CONSTRAINT PK_PayrollRunAdjustment PRIMARY KEY,
    PayrollRunId  INT            NOT NULL,
    EmployeeId    INT            NOT NULL,
    Kind          NVARCHAR(20)   NOT NULL,
    Title         NVARCHAR(100)  NOT NULL,
    Amount        DECIMAL(18, 2) NULL,
    Reason        NVARCHAR(500)  NOT NULL,
    CreatedBy     INT            NULL,
    CreatedByName NVARCHAR(150)  NULL,
    CreatedAt     DATETIME2(0)   NOT NULL CONSTRAINT DF_PayrollRunAdjustment_At DEFAULT SYSUTCDATETIME(),
    CONSTRAINT CK_PayrollRunAdjustment CHECK ((Kind IN (N'Earning', N'Deduction') AND Amount > 0) OR (Kind = N'Salary' AND Amount IS NULL)),
    CONSTRAINT FK_PayrollRunAdjustment_Run FOREIGN KEY (PayrollRunId) REFERENCES dbo.PayrollRun (PayrollRunId) ON DELETE CASCADE,
    CONSTRAINT FK_PayrollRunAdjustment_Employee FOREIGN KEY (EmployeeId) REFERENCES dbo.EmployeeMaster (EmployeeId)
  );
  CREATE INDEX IX_PayrollRunAdjustment_Run ON dbo.PayrollRunAdjustment (PayrollRunId, EmployeeId);
  CREATE UNIQUE INDEX UX_PayrollRunAdjustment_Salary ON dbo.PayrollRunAdjustment (PayrollRunId, EmployeeId) WHERE Kind = N'Salary';
END
GO

PRINT '791-supplementary-payroll applied successfully.';
GO
