-- Migration 752: flexible week off. EmployeeMaster.FlexibleWeekOff = 1 → the employee picks ONE week-off day per week
-- (Mon–Sun) on the Employee Portal (dbo.EmployeeWeekOffChoice). A week with no choice has no week off.
-- Any other day not worked is absent / leave as usual.

IF COL_LENGTH('dbo.EmployeeMaster', 'FlexibleWeekOff') IS NULL
  ALTER TABLE dbo.EmployeeMaster ADD FlexibleWeekOff BIT NOT NULL CONSTRAINT DF_EmployeeMaster_FlexibleWeekOff DEFAULT (0);
GO

IF OBJECT_ID('dbo.EmployeeWeekOffChoice', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.EmployeeWeekOffChoice (
    EmployeeId  INT        NOT NULL,
    WeekStart   DATE       NOT NULL, -- Monday
    OffDate     DATE       NOT NULL,
    CreatedAt   DATETIME2  NOT NULL CONSTRAINT DF_EmployeeWeekOffChoice_At DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT PK_EmployeeWeekOffChoice PRIMARY KEY (EmployeeId, WeekStart),
    CONSTRAINT FK_EmployeeWeekOffChoice_Emp FOREIGN KEY (EmployeeId) REFERENCES dbo.EmployeeMaster (EmployeeId)
  );
END
