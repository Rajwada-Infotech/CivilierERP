-- Migration 749: punch-out requests. A day punched In but never punched Out is "Incomplete" (not counted as
-- attendance). The employee asks HR / Admin / Super Admin to record the Out time; once approved the day counts.

IF OBJECT_ID('dbo.AttendancePunchOutRequest', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.AttendancePunchOutRequest (
    RequestId        INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_AttendancePunchOutRequest PRIMARY KEY,
    AttendanceId     INT            NOT NULL,          -- dbo.EmployeeAttendance row (the punch)
    EmployeeId       INT            NOT NULL,
    AttendanceDate   DATE           NOT NULL,
    RequestedOutTime DATETIME2(0)   NOT NULL,          -- UTC, like EmployeeAttendance.OutTime
    Reason           NVARCHAR(500)  NOT NULL,
    Status           NVARCHAR(20)   NOT NULL CONSTRAINT DF_AttendancePunchOutRequest_Status DEFAULT N'Pending',
    RequestedAt      DATETIME2(0)   NOT NULL CONSTRAINT DF_AttendancePunchOutRequest_RequestedAt DEFAULT SYSUTCDATETIME(),
    RequestedBy      NVARCHAR(150)  NULL,
    DecidedAt        DATETIME2(0)   NULL,
    DecidedBy        INT            NULL,
    DecidedByName    NVARCHAR(150)  NULL,
    DecisionNote     NVARCHAR(500)  NULL,
    CONSTRAINT CK_AttendancePunchOutRequest_Status CHECK (Status IN (N'Pending', N'Approved', N'Rejected'))
  );
  CREATE INDEX IX_AttendancePunchOutRequest_Status ON dbo.AttendancePunchOutRequest (Status, RequestedAt DESC);
  CREATE INDEX IX_AttendancePunchOutRequest_Employee ON dbo.AttendancePunchOutRequest (EmployeeId, AttendanceDate);
  -- One open request per punch.
  CREATE UNIQUE INDEX UX_AttendancePunchOutRequest_OnePending ON dbo.AttendancePunchOutRequest (AttendanceId) WHERE Status = N'Pending';
END
GO

-- Attendance Records may now hold "Incomplete" (punched In, never Out).
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_AttendanceRecord_Status')
  ALTER TABLE dbo.AttendanceRecord DROP CONSTRAINT CK_AttendanceRecord_Status;
GO
ALTER TABLE dbo.AttendanceRecord WITH CHECK ADD CONSTRAINT CK_AttendanceRecord_Status
  CHECK (Status IN (N'Present', N'Absent', N'Half Day', N'On Leave', N'Holiday', N'Week Off', N'Incomplete'));
GO

PRINT '749-attendance-punch-out-requests applied successfully.';
GO
