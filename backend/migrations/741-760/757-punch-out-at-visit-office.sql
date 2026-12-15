-- Migration 757: HR can let an employee Punch Out at one of their Visit Offices (Punch In stays at their own punch office).
IF COL_LENGTH('dbo.EmployeeMaster', 'PunchOutAtVisit') IS NULL
  ALTER TABLE dbo.EmployeeMaster ADD PunchOutAtVisit BIT NOT NULL CONSTRAINT DF_EmployeeMaster_PunchOutAtVisit DEFAULT 0;
GO
