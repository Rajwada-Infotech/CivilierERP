-- Migration 754: automatic punch-out. A day still punched In at 11:59 PM (IST) is closed by the server
-- (services/autoPunchOut.js). The Out time is the moment GPS last saw the employee at work: when they left the office
-- (first reading outside after their last reading inside), or else their last reading at work. HR sees the day
-- highlighted and can correct it; the employee gives the reason before their next Punch In.

IF COL_LENGTH('dbo.EmployeeAttendance', 'AutoOutAt') IS NULL
  ALTER TABLE dbo.EmployeeAttendance ADD
    AutoOutAt         DATETIME2(0)  NULL,   -- UTC, when the server punched the day out (NULL = the employee punched out)
    AutoOutNote       NVARCHAR(300) NULL,   -- how the Out time was chosen (shown to HR)
    MissedOutReason   NVARCHAR(500) NULL,   -- the employee's reason, asked before the next Punch In
    MissedOutReasonAt DATETIME2(0)  NULL;   -- UTC
GO

-- The reason prompt looks up "auto punched-out days of this employee with no reason yet" on every attendance screen load.
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_EmployeeAttendance_AutoOutNoReason' AND object_id = OBJECT_ID('dbo.EmployeeAttendance'))
  CREATE INDEX IX_EmployeeAttendance_AutoOutNoReason ON dbo.EmployeeAttendance (EmployeeId, AttendanceDate)
    WHERE AutoOutAt IS NOT NULL AND MissedOutReason IS NULL;
GO

-- Payroll: auto punched-out days count as worked, so payroll offers HR an (unticked) "AutoPunchOut" deduction line.
IF OBJECT_ID('dbo.PayrollRunDeduction', 'U') IS NOT NULL
BEGIN
  IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_PayrollRunDeduction_Category')
    ALTER TABLE dbo.PayrollRunDeduction DROP CONSTRAINT CK_PayrollRunDeduction_Category;
  ALTER TABLE dbo.PayrollRunDeduction WITH CHECK ADD CONSTRAINT CK_PayrollRunDeduction_Category
    CHECK (Category IN (N'UnpaidLeave', N'Absent', N'HalfDay', N'Sandwich', N'ExcessBreak', N'AutoPunchOut', N'Other'));
END
GO

PRINT '754-attendance-auto-punch-out applied successfully.';
GO
