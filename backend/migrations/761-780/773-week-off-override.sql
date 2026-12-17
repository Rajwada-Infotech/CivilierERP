-- Migration 773: week off set by HR for a date (per employee). Wins over the employee's fixed week-off days and their
-- flexible choice for that date:
--   Kind = 'Off'      the date is a week off (e.g. moved from Sunday because they worked Sunday)
--   Kind = 'Working'  the date is a working day even though it is normally the week off
-- Who / when / why are kept for the audit.

IF OBJECT_ID('dbo.EmployeeWeekOffOverride', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.EmployeeWeekOffOverride (
    EmployeeId  INT            NOT NULL CONSTRAINT FK_WeekOffOverride_Employee REFERENCES dbo.EmployeeMaster (EmployeeId),
    OffDate     DATE           NOT NULL,
    Kind        NVARCHAR(10)   NOT NULL,
    Reason      NVARCHAR(300)  NULL,
    SetBy       NVARCHAR(150)  NULL,
    SetAt       DATETIME2(0)   NOT NULL CONSTRAINT DF_WeekOffOverride_At DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_WeekOffOverride PRIMARY KEY (EmployeeId, OffDate),
    CONSTRAINT CK_WeekOffOverride_Kind CHECK (Kind IN (N'Off', N'Working'))
  );
END
GO

PRINT '773-week-off-override applied successfully.';
GO
