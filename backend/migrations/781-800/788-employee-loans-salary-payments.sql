-- Migration 788: payroll phase 3, part 1.
-- EmployeeLoan / EmployeeLoanRecovery = loans and salary advances, recovered through the payroll run or paid back directly.
--   A recovery with a PayrollRunId is only planned until that run is locked; deleting the run removes it.
-- SalaryPayment = money paid to an employee against a locked payroll run. A failed or wrong payment is reversed, never deleted.

IF OBJECT_ID('dbo.EmployeeLoan', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.EmployeeLoan (
    LoanId         INT IDENTITY(1,1) CONSTRAINT PK_EmployeeLoan PRIMARY KEY,
    EmployeeId     INT            NOT NULL,
    LoanType       NVARCHAR(20)   NOT NULL,
    Amount         DECIMAL(18, 2) NOT NULL,
    GivenOn        DATE           NOT NULL,
    RecoverFrom    DATE           NOT NULL,   -- first day of the first month to deduct
    Installment    DECIMAL(18, 2) NOT NULL,
    Status         NVARCHAR(20)   NOT NULL CONSTRAINT DF_EmployeeLoan_Status DEFAULT N'Pending',
    IsPaused       BIT            NOT NULL CONSTRAINT DF_EmployeeLoan_Paused DEFAULT 0,
    Remarks        NVARCHAR(500)  NULL,
    DecidedBy      INT            NULL,
    DecidedByName  NVARCHAR(150)  NULL,
    DecidedAt      DATETIME2(0)   NULL,
    CreatedBy      INT            NULL,
    CreatedAt      DATETIME2(0)   NOT NULL CONSTRAINT DF_EmployeeLoan_CreatedAt DEFAULT SYSUTCDATETIME(),
    CONSTRAINT CK_EmployeeLoan_Type CHECK (LoanType IN (N'Loan', N'Advance')),
    CONSTRAINT CK_EmployeeLoan_Status CHECK (Status IN (N'Pending', N'Approved', N'Rejected')),
    CONSTRAINT CK_EmployeeLoan_Amounts CHECK (Amount > 0 AND Installment > 0 AND Installment <= Amount),
    CONSTRAINT CK_EmployeeLoan_From CHECK (DAY(RecoverFrom) = 1),
    CONSTRAINT FK_EmployeeLoan_Employee FOREIGN KEY (EmployeeId) REFERENCES dbo.EmployeeMaster (EmployeeId)
  );
  CREATE INDEX IX_EmployeeLoan_Employee ON dbo.EmployeeLoan (EmployeeId);
END
GO

IF OBJECT_ID('dbo.EmployeeLoanRecovery', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.EmployeeLoanRecovery (
    RecoveryId    INT IDENTITY(1,1) CONSTRAINT PK_EmployeeLoanRecovery PRIMARY KEY,
    LoanId        INT            NOT NULL,
    PayrollRunId  INT            NULL,       -- NULL = paid back directly
    Amount        DECIMAL(18, 2) NOT NULL,
    OnDate        DATE           NOT NULL,
    Note          NVARCHAR(500)  NULL,
    CreatedBy     INT            NULL,
    CreatedByName NVARCHAR(150)  NULL,
    CreatedAt     DATETIME2(0)   NOT NULL CONSTRAINT DF_EmployeeLoanRecovery_At DEFAULT SYSUTCDATETIME(),
    CONSTRAINT CK_EmployeeLoanRecovery_Amount CHECK (Amount > 0),
    CONSTRAINT FK_EmployeeLoanRecovery_Loan FOREIGN KEY (LoanId) REFERENCES dbo.EmployeeLoan (LoanId),
    CONSTRAINT FK_EmployeeLoanRecovery_Run FOREIGN KEY (PayrollRunId) REFERENCES dbo.PayrollRun (PayrollRunId) ON DELETE CASCADE
  );
  CREATE INDEX IX_EmployeeLoanRecovery_Loan ON dbo.EmployeeLoanRecovery (LoanId);
  CREATE UNIQUE INDEX UX_EmployeeLoanRecovery_Run ON dbo.EmployeeLoanRecovery (PayrollRunId, LoanId) WHERE PayrollRunId IS NOT NULL;
END
GO

IF OBJECT_ID('dbo.EmployeeLoanLog', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.EmployeeLoanLog (
    LogId    INT IDENTITY(1,1) CONSTRAINT PK_EmployeeLoanLog PRIMARY KEY,
    LoanId   INT            NOT NULL,
    Action   NVARCHAR(30)   NOT NULL,
    Note     NVARCHAR(500)  NULL,
    ByUserId INT            NULL,
    ByName   NVARCHAR(150)  NULL,
    At       DATETIME2(0)   NOT NULL CONSTRAINT DF_EmployeeLoanLog_At DEFAULT SYSUTCDATETIME()
  );
  CREATE INDEX IX_EmployeeLoanLog_Loan ON dbo.EmployeeLoanLog (LoanId, LogId);
END
GO

IF OBJECT_ID('dbo.SalaryPayment', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.SalaryPayment (
    PaymentId      INT IDENTITY(1,1) CONSTRAINT PK_SalaryPayment PRIMARY KEY,
    PayrollRunId   INT            NOT NULL,   -- a locked run can't be deleted, so no cascade
    EmployeeId     INT            NOT NULL,
    Amount         DECIMAL(18, 2) NOT NULL,
    PaidOn         DATE           NOT NULL,
    Method         NVARCHAR(20)   NOT NULL,
    Reference      NVARCHAR(100)  NULL,
    Remarks        NVARCHAR(500)  NULL,
    CreatedBy      INT            NULL,
    CreatedByName  NVARCHAR(150)  NULL,
    CreatedAt      DATETIME2(0)   NOT NULL CONSTRAINT DF_SalaryPayment_At DEFAULT SYSUTCDATETIME(),
    ReversedAt     DATETIME2(0)   NULL,
    ReversedBy     INT            NULL,
    ReversedByName NVARCHAR(150)  NULL,
    ReverseReason  NVARCHAR(500)  NULL,
    CONSTRAINT CK_SalaryPayment_Amount CHECK (Amount > 0),
    CONSTRAINT CK_SalaryPayment_Method CHECK (Method IN (N'Bank transfer', N'NEFT', N'RTGS', N'IMPS', N'UPI', N'Cheque', N'Cash')),
    CONSTRAINT CK_SalaryPayment_Reversed CHECK (ReversedAt IS NULL OR ReverseReason IS NOT NULL),
    CONSTRAINT FK_SalaryPayment_Run FOREIGN KEY (PayrollRunId) REFERENCES dbo.PayrollRun (PayrollRunId),
    CONSTRAINT FK_SalaryPayment_Employee FOREIGN KEY (EmployeeId) REFERENCES dbo.EmployeeMaster (EmployeeId)
  );
  CREATE INDEX IX_SalaryPayment_Run ON dbo.SalaryPayment (PayrollRunId, EmployeeId);
END
GO

IF NOT EXISTS (SELECT 1 FROM dbo.PageDefinitions WHERE PageKey = N'employee-loan')
  INSERT INTO dbo.PageDefinitions (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
  VALUES (N'employee-loan', N'Loans & Advances', N'HR and Payroll', N'HR and Payroll', N'view,create,edit,delete', 12, 1, N'migration-788', SYSDATETIME());
GO
-- Create = record a payment, Edit = reverse one, Export = the bank sheet (full account numbers).
IF NOT EXISTS (SELECT 1 FROM dbo.PageDefinitions WHERE PageKey = N'salary-payment')
  INSERT INTO dbo.PageDefinitions (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
  VALUES (N'salary-payment', N'Salary Payments', N'HR and Payroll', N'HR and Payroll', N'view,create,edit,export', 13, 1, N'migration-788', SYSDATETIME());
GO

PRINT '788-employee-loans-salary-payments applied successfully.';
GO
