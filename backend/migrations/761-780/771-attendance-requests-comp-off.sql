-- Migration 771: attendance correction requests and comp-off.
--   AttendanceCorrectionRequest   the employee asks HR to add a day they forgot to punch (MissedDay) or to correct the
--                                 In / Out time of a punched day (WrongTime). HR approves → the day is created / corrected
--                                 as an HR edit with an audit; rejects → nothing changes.
--   CompOffRequest                the employee worked on a week off or holiday and asks for comp-off (1 or 0.5 day).
--                                 HR approves → that many days of "Comp Off" leave are credited for the year.
--   LeaveRecord.LeaveType         + 'Comp Off' (spent from the approved comp-off credit).

IF OBJECT_ID('dbo.AttendanceCorrectionRequest', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.AttendanceCorrectionRequest (
    RequestId      INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    EmployeeId     INT            NOT NULL CONSTRAINT FK_AttCorrection_Employee REFERENCES dbo.EmployeeMaster (EmployeeId),
    AttendanceDate DATE           NOT NULL,
    Kind           NVARCHAR(20)   NOT NULL,          -- MissedDay | WrongTime
    AttendanceId   INT            NULL,              -- the punched day (WrongTime), or the day created on approval
    RequestedIn    DATETIME2(0)   NOT NULL,
    RequestedOut   DATETIME2(0)   NULL,
    Reason         NVARCHAR(500)  NOT NULL,
    Status         NVARCHAR(20)   NOT NULL CONSTRAINT DF_AttCorrection_Status DEFAULT N'Pending',
    RequestedAt    DATETIME2(0)   NOT NULL CONSTRAINT DF_AttCorrection_At DEFAULT SYSUTCDATETIME(),
    RequestedBy    NVARCHAR(150)  NULL,
    DecidedAt      DATETIME2(0)   NULL,
    DecidedBy      INT            NULL,
    DecidedByName  NVARCHAR(150)  NULL,
    DecisionNote   NVARCHAR(500)  NULL,
    CONSTRAINT CK_AttCorrection_Kind CHECK (Kind IN (N'MissedDay', N'WrongTime')),
    CONSTRAINT CK_AttCorrection_Status CHECK (Status IN (N'Pending', N'Approved', N'Rejected')),
    CONSTRAINT CK_AttCorrection_Times CHECK (RequestedOut IS NULL OR RequestedOut > RequestedIn)
  );
  CREATE UNIQUE INDEX UX_AttCorrection_OnePending ON dbo.AttendanceCorrectionRequest (EmployeeId, AttendanceDate) WHERE Status = N'Pending';
  CREATE INDEX IX_AttCorrection_Status ON dbo.AttendanceCorrectionRequest (Status, RequestedAt);
END
GO

IF OBJECT_ID('dbo.CompOffRequest', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.CompOffRequest (
    RequestId      INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    EmployeeId     INT            NOT NULL CONSTRAINT FK_CompOff_Employee REFERENCES dbo.EmployeeMaster (EmployeeId),
    WorkDate       DATE           NOT NULL,          -- the week off / holiday worked
    AttendanceId   INT            NULL,
    Days           DECIMAL(3,1)   NOT NULL,          -- 1 or 0.5
    Reason         NVARCHAR(500)  NOT NULL,
    Status         NVARCHAR(20)   NOT NULL CONSTRAINT DF_CompOff_Status DEFAULT N'Pending',
    RequestedAt    DATETIME2(0)   NOT NULL CONSTRAINT DF_CompOff_At DEFAULT SYSUTCDATETIME(),
    DecidedAt      DATETIME2(0)   NULL,
    DecidedBy      INT            NULL,
    DecidedByName  NVARCHAR(150)  NULL,
    DecisionNote   NVARCHAR(500)  NULL,
    CONSTRAINT CK_CompOff_Days CHECK (Days IN (0.5, 1)),
    CONSTRAINT CK_CompOff_Status CHECK (Status IN (N'Pending', N'Approved', N'Rejected'))
  );
  -- One live request per worked day (a rejected one can be asked again).
  CREATE UNIQUE INDEX UX_CompOff_Day ON dbo.CompOffRequest (EmployeeId, WorkDate) WHERE Status IN (N'Pending', N'Approved');
END
GO

IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_LeaveRecord_Type')
  ALTER TABLE dbo.LeaveRecord DROP CONSTRAINT CK_LeaveRecord_Type;
ALTER TABLE dbo.LeaveRecord WITH CHECK ADD CONSTRAINT CK_LeaveRecord_Type
  CHECK (LeaveType IN (N'Casual', N'Sick', N'Earned', N'Unpaid', N'Comp Off'));
GO

PRINT '771-attendance-requests-comp-off applied successfully.';
GO
