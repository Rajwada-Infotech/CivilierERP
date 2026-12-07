-- Migration 746: each employee's own week-off days (one or more), used by the Attendance Calendar.
-- Stored as weekday numbers, comma separated: 0 = Sunday … 6 = Saturday (e.g. '0' or '0,6'). NULL = not set → Sunday.

IF COL_LENGTH('dbo.EmployeeMaster', 'WeekOffDays') IS NULL
  ALTER TABLE dbo.EmployeeMaster ADD WeekOffDays NVARCHAR(20) NULL;
GO

PRINT '746-employee-week-off applied successfully.';
GO
