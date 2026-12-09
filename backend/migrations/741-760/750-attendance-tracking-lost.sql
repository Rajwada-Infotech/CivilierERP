-- Migration 750: a movement of kind "TrackingLost" — the app stopped sending locations while the employee was on duty
-- (swiped away / killed by the phone). HR sees it; the employee gives a reason.

IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_EmployeeAttendanceMovement_Kind')
  ALTER TABLE dbo.EmployeeAttendanceMovement DROP CONSTRAINT CK_EmployeeAttendanceMovement_Kind;
GO
ALTER TABLE dbo.EmployeeAttendanceMovement WITH CHECK ADD CONSTRAINT CK_EmployeeAttendanceMovement_Kind
  CHECK (Kind IN (N'LocationOff', N'Visit', N'Outside', N'TrackingLost'));
GO

PRINT '750-attendance-tracking-lost applied successfully.';
GO
