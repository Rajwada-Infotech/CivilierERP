-- 748-crm-reminder-routines.sql
-- Adds per-recipient reminder routines (user-wise schedules: start after X days, repeat every Y days, up to Z days)
-- inside a single centralized Reminder Rule setup (matching the Approval Setup workflow pattern).

IF OBJECT_ID('dbo.CrmReminderRoutine', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.CrmReminderRoutine (
    Id INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_CrmReminderRoutine PRIMARY KEY,
    RuleId INT NOT NULL CONSTRAINT FK_CrmReminderRoutine_Rule FOREIGN KEY REFERENCES dbo.CrmReminderRule(Id),
    SortOrder INT NOT NULL CONSTRAINT DF_CrmReminderRoutine_Sort DEFAULT 1,
    Label NVARCHAR(120) NOT NULL,
    TargetType NVARCHAR(20) NOT NULL,
    ConnectedRolesJson NVARCHAR(MAX) NULL,
    RoleIdsJson NVARCHAR(MAX) NULL,
    UserIdsJson NVARCHAR(MAX) NULL,
    StartFrom NVARCHAR(30) NULL,
    OffsetDays INT NOT NULL CONSTRAINT DF_CrmReminderRoutine_Offset DEFAULT 0,
    RepeatEveryDays INT NULL,
    MaxTimes INT NULL,
    UpToDays INT NULL,
    ChannelsJson NVARCHAR(MAX) NOT NULL,
    IsActive BIT NOT NULL CONSTRAINT DF_CrmReminderRoutine_Active DEFAULT 1
  );
  CREATE INDEX IX_CrmReminderRoutine_Rule ON dbo.CrmReminderRoutine (RuleId, SortOrder);
END
GO
