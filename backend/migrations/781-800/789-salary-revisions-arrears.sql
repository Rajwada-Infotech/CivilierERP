-- Migration 789: salary revisions and arrears.
-- EmployeeSalaryRevision = each change of CTC / salary structure with the date it applies from. Payroll reads the salary of
--   a date from here, so a raise never changes earlier months, and a mid-month raise pays each part at its own rate.
-- PayrollRunArrear = the difference for months already locked when a revision was approved, paid (or recovered, when
--   negative) by a later run. Deleting the run removes it.

IF OBJECT_ID('dbo.EmployeeSalaryRevision', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.EmployeeSalaryRevision (
    RevisionId        INT IDENTITY(1,1) CONSTRAINT PK_EmployeeSalaryRevision PRIMARY KEY,
    EmployeeId        INT            NOT NULL,
    Kind              NVARCHAR(30)   NOT NULL,
    EffectiveFrom     DATE           NOT NULL,
    OldCTC            DECIMAL(18, 2) NOT NULL,
    OldFrequency      NVARCHAR(10)   NOT NULL,
    OldStructureCode  NVARCHAR(30)   NOT NULL,
    NewCTC            DECIMAL(18, 2) NOT NULL,
    NewFrequency      NVARCHAR(10)   NOT NULL,
    NewStructureCode  NVARCHAR(30)   NOT NULL,
    Reason            NVARCHAR(500)  NOT NULL,
    Status            NVARCHAR(20)   NOT NULL CONSTRAINT DF_EmployeeSalaryRevision_Status DEFAULT N'Pending',
    CreatedBy         INT            NULL,
    CreatedByName     NVARCHAR(150)  NULL,
    CreatedAt         DATETIME2      NOT NULL CONSTRAINT DF_EmployeeSalaryRevision_At DEFAULT SYSUTCDATETIME(),
    DecidedBy         INT            NULL,
    DecidedByName     NVARCHAR(150)  NULL,
    DecidedAt         DATETIME2      NULL,
    DecisionNote      NVARCHAR(500)  NULL,
    CONSTRAINT CK_EmployeeSalaryRevision_Kind CHECK (Kind IN (N'Increment', N'Promotion', N'Correction', N'Structure change', N'Decrease')),
    CONSTRAINT CK_EmployeeSalaryRevision_Status CHECK (Status IN (N'Pending', N'Approved', N'Rejected', N'Cancelled')),
    CONSTRAINT CK_EmployeeSalaryRevision_CTC CHECK (NewCTC > 0),
    CONSTRAINT CK_EmployeeSalaryRevision_Freq CHECK (OldFrequency IN (N'Monthly', N'Annual') AND NewFrequency IN (N'Monthly', N'Annual')),
    CONSTRAINT FK_EmployeeSalaryRevision_Employee FOREIGN KEY (EmployeeId) REFERENCES dbo.EmployeeMaster (EmployeeId)
  );
  CREATE INDEX IX_EmployeeSalaryRevision_Employee ON dbo.EmployeeSalaryRevision (EmployeeId, EffectiveFrom);
  CREATE UNIQUE INDEX UX_EmployeeSalaryRevision_Pending ON dbo.EmployeeSalaryRevision (EmployeeId) WHERE Status = N'Pending';
  CREATE UNIQUE INDEX UX_EmployeeSalaryRevision_Date ON dbo.EmployeeSalaryRevision (EmployeeId, EffectiveFrom) WHERE Status = N'Approved';
END
GO

IF OBJECT_ID('dbo.PayrollRunArrear', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.PayrollRunArrear (
    ArrearId      INT IDENTITY(1,1) CONSTRAINT PK_PayrollRunArrear PRIMARY KEY,
    PayrollRunId  INT            NOT NULL,
    EmployeeId    INT            NOT NULL,
    ForYear       INT            NOT NULL,
    ForMonth      INT            NOT NULL,
    Amount        DECIMAL(18, 2) NOT NULL,   -- negative = paid too much, recovered
    CONSTRAINT UQ_PayrollRunArrear UNIQUE (PayrollRunId, EmployeeId, ForYear, ForMonth),
    CONSTRAINT FK_PayrollRunArrear_Run FOREIGN KEY (PayrollRunId) REFERENCES dbo.PayrollRun (PayrollRunId) ON DELETE CASCADE,
    CONSTRAINT FK_PayrollRunArrear_Employee FOREIGN KEY (EmployeeId) REFERENCES dbo.EmployeeMaster (EmployeeId)
  );
  CREATE INDEX IX_PayrollRunArrear_Employee ON dbo.PayrollRunArrear (EmployeeId, ForYear, ForMonth);
END
GO

-- Create = propose a revision, Edit = withdraw one. Approving uses Edit on "Payroll Approval".
IF NOT EXISTS (SELECT 1 FROM dbo.PageDefinitions WHERE PageKey = N'salary-revision')
  INSERT INTO dbo.PageDefinitions (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
  VALUES (N'salary-revision', N'Salary Revisions', N'HR and Payroll', N'HR and Payroll', N'view,create,edit', 9, 1, N'migration-789', SYSDATETIME());
GO

PRINT '789-salary-revisions-arrears applied successfully.';
GO
