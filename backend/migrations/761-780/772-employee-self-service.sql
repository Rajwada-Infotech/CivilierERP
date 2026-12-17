-- Migration 772: Employee Portal self-service requests that HR decides.
--   EmployeeProfileChangeRequest  phone / address / emergency contact / bank / nominee changes asked by the employee;
--                                 HR approves → copied to Employee Master (old → new kept here as the audit).
--   EmployeeExpenseClaim          expense claims with a photo of the bill; HR approves (full or part) / rejects, then
--                                 marks it paid with a reference.
--   EmployeeResignation           resignation with the last working day asked; HR accepts (sets the last day) / rejects;
--                                 the employee can withdraw while it waits.

IF OBJECT_ID('dbo.EmployeeProfileChangeRequest', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.EmployeeProfileChangeRequest (
    RequestId      INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    EmployeeId     INT            NOT NULL CONSTRAINT FK_ProfileChange_Employee REFERENCES dbo.EmployeeMaster (EmployeeId),
    Changes        NVARCHAR(MAX)  NOT NULL,           -- JSON [{ field, label, old, new }]
    Reason         NVARCHAR(500)  NULL,
    Proof          NVARCHAR(MAX)  NULL,               -- optional photo (data URL), e.g. a cancelled cheque for a bank change
    Status         NVARCHAR(20)   NOT NULL CONSTRAINT DF_ProfileChange_Status DEFAULT N'Pending',
    RequestedAt    DATETIME2(0)   NOT NULL CONSTRAINT DF_ProfileChange_At DEFAULT SYSUTCDATETIME(),
    DecidedAt      DATETIME2(0)   NULL,
    DecidedBy      INT            NULL,
    DecidedByName  NVARCHAR(150)  NULL,
    DecisionNote   NVARCHAR(500)  NULL,
    CONSTRAINT CK_ProfileChange_Status CHECK (Status IN (N'Pending', N'Approved', N'Rejected'))
  );
  CREATE UNIQUE INDEX UX_ProfileChange_OnePending ON dbo.EmployeeProfileChangeRequest (EmployeeId) WHERE Status = N'Pending';
END
GO

IF OBJECT_ID('dbo.EmployeeExpenseClaim', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.EmployeeExpenseClaim (
    ClaimId        INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    ClaimNo        NVARCHAR(30)   NOT NULL CONSTRAINT UQ_ExpenseClaim_No UNIQUE,
    EmployeeId     INT            NOT NULL CONSTRAINT FK_ExpenseClaim_Employee REFERENCES dbo.EmployeeMaster (EmployeeId),
    ExpenseDate    DATE           NOT NULL,
    Category       NVARCHAR(40)   NOT NULL,
    Amount         DECIMAL(12,2)  NOT NULL,
    Description    NVARCHAR(500)  NOT NULL,
    Receipt        NVARCHAR(MAX)  NULL,               -- photo of the bill (data URL)
    Status         NVARCHAR(20)   NOT NULL CONSTRAINT DF_ExpenseClaim_Status DEFAULT N'Pending',
    ApprovedAmount DECIMAL(12,2)  NULL,
    RequestedAt    DATETIME2(0)   NOT NULL CONSTRAINT DF_ExpenseClaim_At DEFAULT SYSUTCDATETIME(),
    DecidedAt      DATETIME2(0)   NULL,
    DecidedBy      INT            NULL,
    DecidedByName  NVARCHAR(150)  NULL,
    DecisionNote   NVARCHAR(500)  NULL,
    PaidAt         DATETIME2(0)   NULL,
    PaidByName     NVARCHAR(150)  NULL,
    PaidRef        NVARCHAR(100)  NULL,
    CONSTRAINT CK_ExpenseClaim_Amount CHECK (Amount > 0 AND (ApprovedAmount IS NULL OR (ApprovedAmount >= 0 AND ApprovedAmount <= Amount))),
    CONSTRAINT CK_ExpenseClaim_Status CHECK (Status IN (N'Pending', N'Approved', N'Rejected', N'Paid', N'Withdrawn'))
  );
  CREATE INDEX IX_ExpenseClaim_Employee ON dbo.EmployeeExpenseClaim (EmployeeId, RequestedAt);
  CREATE INDEX IX_ExpenseClaim_Status ON dbo.EmployeeExpenseClaim (Status, RequestedAt);
END
GO

IF OBJECT_ID('dbo.EmployeeResignation', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.EmployeeResignation (
    ResignationId    INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    EmployeeId       INT            NOT NULL CONSTRAINT FK_Resignation_Employee REFERENCES dbo.EmployeeMaster (EmployeeId),
    Reason           NVARCHAR(1000) NOT NULL,
    RequestedLastDay DATE           NOT NULL,
    Status           NVARCHAR(20)   NOT NULL CONSTRAINT DF_Resignation_Status DEFAULT N'Pending',
    SubmittedAt      DATETIME2(0)   NOT NULL CONSTRAINT DF_Resignation_At DEFAULT SYSUTCDATETIME(),
    AcceptedLastDay  DATE           NULL,
    DecidedAt        DATETIME2(0)   NULL,
    DecidedBy        INT            NULL,
    DecidedByName    NVARCHAR(150)  NULL,
    DecisionNote     NVARCHAR(500)  NULL,
    CONSTRAINT CK_Resignation_Status CHECK (Status IN (N'Pending', N'Accepted', N'Rejected', N'Withdrawn'))
  );
  CREATE UNIQUE INDEX UX_Resignation_OneOpen ON dbo.EmployeeResignation (EmployeeId) WHERE Status IN (N'Pending', N'Accepted');
END
GO

-- HR page: HR and Payroll → HR → Employee Requests.
IF EXISTS (SELECT 1 FROM dbo.PageDefinitions WHERE PageKey = N'employee-requests')
  UPDATE dbo.PageDefinitions
    SET Label = N'Employee Requests', Module = N'HR and Payroll', GroupName = N'HR and Payroll',
        Actions = N'view,edit,export', SortOrder = 22, IsActive = 1, UpdatedAt = SYSDATETIME()
  WHERE PageKey = N'employee-requests';
ELSE
  INSERT INTO dbo.PageDefinitions (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
  VALUES (N'employee-requests', N'Employee Requests', N'HR and Payroll', N'HR and Payroll', N'view,edit,export', 22, 1, N'migration-772', SYSDATETIME());
GO

PRINT '772-employee-self-service applied successfully.';
GO
