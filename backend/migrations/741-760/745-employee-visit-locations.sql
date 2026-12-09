-- Migration 745: an employee's tagged offices are now of two kinds.
--   Punch  their own office(s): In / Out Time is allowed only here, and being here counts as "Inside".
--   Visit  other offices they may visit for work: time spent there is recorded as an office visit on their attendance.
-- Offices not tagged to the employee at all count as "Outside". Existing tags stay Punch, so nothing changes until HR adds Visit offices.

IF COL_LENGTH('dbo.EmployeeWorkLocation', 'AccessType') IS NULL
  ALTER TABLE dbo.EmployeeWorkLocation ADD AccessType NVARCHAR(10) NOT NULL
    CONSTRAINT DF_EmployeeWorkLocation_AccessType DEFAULT N'Punch'
    CONSTRAINT CK_EmployeeWorkLocation_AccessType CHECK (AccessType IN (N'Punch', N'Visit'));
GO

PRINT '745-employee-visit-locations applied successfully.';
GO
