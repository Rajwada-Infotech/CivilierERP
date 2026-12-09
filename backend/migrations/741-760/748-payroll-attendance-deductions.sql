-- Migration 748: employee-wise attendance & leave deductions in Payroll Run, chosen by HR.
--   PayrollRun.PerDayBasis / WorkHoursPerDay   how a day's (and a minute's) salary is worked out for this run
--   PayrollRunEmployee.StructureNetSalary / StructureDeduction   net pay and deductions from the salary structure alone
--   PayrollRunEmployee.AttendanceDeduction     sum of the deductions HR selected
--   PayrollRunDeduction                        one row per deduction reason per employee (detected or added by HR)
--   PayrollRunDeductionAudit                   every selection, override, addition and removal

IF COL_LENGTH('dbo.PayrollRun', 'PerDayBasis') IS NULL
  ALTER TABLE dbo.PayrollRun ADD
    PerDayBasis     NVARCHAR(12)  NOT NULL CONSTRAINT DF_PayrollRun_PerDayBasis DEFAULT N'MonthDays'
                    CONSTRAINT CK_PayrollRun_PerDayBasis CHECK (PerDayBasis IN (N'MonthDays', N'30', N'26')),
    WorkHoursPerDay DECIMAL(4, 1) NOT NULL CONSTRAINT DF_PayrollRun_WorkHours DEFAULT 8
                    CONSTRAINT CK_PayrollRun_WorkHours CHECK (WorkHoursPerDay > 0 AND WorkHoursPerDay <= 24);
GO

IF COL_LENGTH('dbo.PayrollRunEmployee', 'StructureNetSalary') IS NULL
  ALTER TABLE dbo.PayrollRunEmployee ADD
    StructureNetSalary  DECIMAL(18, 2) NULL,
    StructureDeduction  DECIMAL(18, 2) NULL,
    AttendanceDeduction DECIMAL(18, 2) NOT NULL CONSTRAINT DF_PayrollRunEmployee_AttDed DEFAULT 0;
GO

IF OBJECT_ID('dbo.PayrollRunDeduction', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.PayrollRunDeduction (
    DeductionId     INT IDENTITY(1,1) CONSTRAINT PK_PayrollRunDeduction PRIMARY KEY,
    PayrollRunId    INT            NOT NULL,
    EmployeeId      INT            NOT NULL,
    Category        NVARCHAR(20)   NOT NULL,   -- UnpaidLeave | Absent | HalfDay | Sandwich | ExcessBreak | Other
    ItemKey         NVARCHAR(60)   NOT NULL,   -- stable per run + employee, so HR's choices survive re-processing
    Days            DECIMAL(6, 2)  NOT NULL CONSTRAINT DF_PayrollRunDeduction_Days DEFAULT 0,
    Minutes         INT            NOT NULL CONSTRAINT DF_PayrollRunDeduction_Min DEFAULT 0,
    Amount          DECIMAL(18, 2) NOT NULL CONSTRAINT DF_PayrollRunDeduction_Amount DEFAULT 0,  -- calculated
    OverrideAmount  DECIMAL(18, 2) NULL,
    OverrideReason  NVARCHAR(500)  NULL,
    Selected        BIT            NOT NULL CONSTRAINT DF_PayrollRunDeduction_Selected DEFAULT 0,
    Title           NVARCHAR(200)  NOT NULL,
    Detail          NVARCHAR(MAX)  NULL,       -- JSON: dates and explanations
    Remarks         NVARCHAR(500)  NULL,
    UpdatedBy       INT            NULL,
    UpdatedAt       DATETIME2(0)   NOT NULL CONSTRAINT DF_PayrollRunDeduction_UpdatedAt DEFAULT SYSUTCDATETIME(),
    CONSTRAINT UQ_PayrollRunDeduction UNIQUE (PayrollRunId, EmployeeId, ItemKey),
    CONSTRAINT CK_PayrollRunDeduction_Category CHECK (Category IN (N'UnpaidLeave', N'Absent', N'HalfDay', N'Sandwich', N'ExcessBreak', N'Other')),
    CONSTRAINT CK_PayrollRunDeduction_Amounts CHECK (Amount >= 0 AND (OverrideAmount IS NULL OR OverrideAmount >= 0)),
    CONSTRAINT FK_PayrollRunDeduction_Run FOREIGN KEY (PayrollRunId) REFERENCES dbo.PayrollRun (PayrollRunId) ON DELETE CASCADE,
    CONSTRAINT FK_PayrollRunDeduction_Employee FOREIGN KEY (EmployeeId) REFERENCES dbo.EmployeeMaster (EmployeeId)
  );
  CREATE INDEX IX_PayrollRunDeduction_RunEmp ON dbo.PayrollRunDeduction (PayrollRunId, EmployeeId);
END
GO

IF OBJECT_ID('dbo.PayrollRunDeductionAudit', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.PayrollRunDeductionAudit (
    AuditId       BIGINT IDENTITY(1,1) CONSTRAINT PK_PayrollRunDeductionAudit PRIMARY KEY,
    PayrollRunId  INT            NOT NULL,
    EmployeeId    INT            NOT NULL,
    DeductionId   INT            NULL,
    Category      NVARCHAR(20)   NULL,
    Action        NVARCHAR(30)   NOT NULL,   -- Selected | Unselected | Override | OverrideCleared | OtherAdded | OtherRemoved | BasisChanged | Removed
    OldValue      NVARCHAR(400)  NULL,
    NewValue      NVARCHAR(400)  NULL,
    Reason        NVARCHAR(500)  NULL,
    ChangedBy     INT            NULL,
    ChangedByName NVARCHAR(150)  NULL,
    ChangedAt     DATETIME2(0)   NOT NULL CONSTRAINT DF_PayrollRunDeductionAudit_At DEFAULT SYSUTCDATETIME()
  );
  CREATE INDEX IX_PayrollRunDeductionAudit_RunEmp ON dbo.PayrollRunDeductionAudit (PayrollRunId, EmployeeId, ChangedAt);
END
GO

PRINT '748-payroll-attendance-deductions applied successfully.';
GO
