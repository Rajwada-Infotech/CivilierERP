-- Migration 766: "Snap" (the word used for a break in attendance) and a Setup master for snap types.
-- dbo.AttendanceBreakType (migration 673) holds the types; HR now adds / edits / removes them in
-- Setup > Snap Types, and marks whether a type's time counts as working time.
-- The standard type "Break" is renamed "Snap" (also on past snaps, so the word is the same everywhere).

IF EXISTS (SELECT 1 FROM dbo.AttendanceBreakType WHERE BreakType = N'Break')
   AND NOT EXISTS (SELECT 1 FROM dbo.AttendanceBreakType WHERE BreakType = N'Snap')
  UPDATE dbo.AttendanceBreakType SET BreakType = N'Snap' WHERE BreakType = N'Break';
GO
IF COL_LENGTH('dbo.EmployeeAttendanceBreak', 'BreakType') IS NOT NULL
  UPDATE dbo.EmployeeAttendanceBreak SET BreakType = N'Snap' WHERE BreakType = N'Break';
GO

IF EXISTS (SELECT 1 FROM dbo.PageDefinitions WHERE PageKey = N'snap-type-master')
  UPDATE dbo.PageDefinitions
    SET Label = N'Snap Types', Module = N'HR and Payroll', GroupName = N'HR and Payroll Masters',
        Actions = N'view,create,edit,delete,export', IsActive = 1, UpdatedAt = SYSDATETIME()
  WHERE PageKey = N'snap-type-master';
ELSE
  INSERT INTO dbo.PageDefinitions (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
  VALUES (N'snap-type-master', N'Snap Types', N'HR and Payroll', N'HR and Payroll Masters', N'view,create,edit,delete,export', 61, 1, N'migration-766', SYSDATETIME());
GO

PRINT '766-snap-type-master applied successfully.';
GO
