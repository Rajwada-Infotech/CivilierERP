-- Migration 747: leave rules.
--   LeaveRecord.IsHalfDay   half-day leave (From = To); two approved half days = one full day
--   LeaveRecord.TotalDays   now DECIMAL so a half day (0.5) can be stored
--   LeaveSettings           one row: monthly leave warning limit and service months before leave starts

IF COL_LENGTH('dbo.LeaveRecord', 'IsHalfDay') IS NULL
  ALTER TABLE dbo.LeaveRecord ADD IsHalfDay BIT NOT NULL CONSTRAINT DF_LeaveRecord_IsHalfDay DEFAULT 0;
GO

IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('dbo.LeaveRecord') AND name = 'TotalDays' AND system_type_id = TYPE_ID('int'))
  ALTER TABLE dbo.LeaveRecord ALTER COLUMN TotalDays DECIMAL(6, 1) NOT NULL;
GO

IF OBJECT_ID('dbo.LeaveSettings', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.LeaveSettings (
    Id                   INT           NOT NULL CONSTRAINT PK_LeaveSettings PRIMARY KEY CONSTRAINT CK_LeaveSettings_One CHECK (Id = 1),
    MonthlyLimitDays     DECIMAL(4, 1) NOT NULL CONSTRAINT DF_LeaveSettings_Monthly DEFAULT 2,
    ServiceMonthsBefore  INT           NOT NULL CONSTRAINT DF_LeaveSettings_Service DEFAULT 6,
    UpdatedBy            INT           NULL,
    UpdatedAt            DATETIME2(0)  NOT NULL CONSTRAINT DF_LeaveSettings_UpdatedAt DEFAULT SYSUTCDATETIME(),
    CONSTRAINT CK_LeaveSettings_Monthly CHECK (MonthlyLimitDays >= 0 AND MonthlyLimitDays <= 31),
    CONSTRAINT CK_LeaveSettings_Service CHECK (ServiceMonthsBefore >= 0 AND ServiceMonthsBefore <= 24)
  );
  INSERT INTO dbo.LeaveSettings (Id) VALUES (1);
END
GO

PRINT '747-leave-rules applied successfully.';
GO
