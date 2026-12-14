-- Migration 758: tracking interruptions (location off / tracking stopped) are not confirmed breaks. Until HR reviews
-- one it is "Unverified" (neither break nor paid work); HR decides Work or Break with a reason (audited).
-- Cause: what is known about the interruption (e.g. Network unavailable, Permission denied), when reliably known.
IF COL_LENGTH('dbo.EmployeeAttendanceMovement', 'ReviewDecision') IS NULL
  ALTER TABLE dbo.EmployeeAttendanceMovement ADD
    Cause          NVARCHAR(40)  NULL,
    ReviewDecision NVARCHAR(10)  NULL CONSTRAINT CK_EmployeeAttendanceMovement_Review CHECK (ReviewDecision IN (N'Work', N'Break')),
    ReviewReason   NVARCHAR(500) NULL,
    ReviewedBy     NVARCHAR(200) NULL,
    ReviewedAt     DATETIME2(0)  NULL;   -- UTC
GO
PRINT '758-tracking-interruption-review applied successfully.';
GO
