-- Migration 774: HR policy settings Super Admin can change (HR and Payroll → Setup → HR Policy Settings) — probation,
-- notice period, late rule, tracking / GPS rules, appointment letter eligibility. A key with no row uses the built-in
-- default (services/hrSettings.js). Who changed what and when is kept on the row.

IF OBJECT_ID('dbo.HrPolicySetting', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.HrPolicySetting (
    SettingKey  NVARCHAR(60)   NOT NULL PRIMARY KEY,
    Value       NVARCHAR(200)  NOT NULL,
    UpdatedBy   NVARCHAR(150)  NULL,
    UpdatedAt   DATETIME2(0)   NOT NULL CONSTRAINT DF_HrPolicySetting_At DEFAULT SYSUTCDATETIME()
  );
END
GO

IF EXISTS (SELECT 1 FROM dbo.PageDefinitions WHERE PageKey = N'hr-policy-settings')
  UPDATE dbo.PageDefinitions
    SET Label = N'HR Policy Settings', Module = N'HR and Payroll', GroupName = N'HR and Payroll Masters',
        Actions = N'view,edit', SortOrder = 62, IsActive = 1, UpdatedAt = SYSDATETIME()
  WHERE PageKey = N'hr-policy-settings';
ELSE
  INSERT INTO dbo.PageDefinitions (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
  VALUES (N'hr-policy-settings', N'HR Policy Settings', N'HR and Payroll', N'HR and Payroll Masters', N'view,edit', 62, 1, N'migration-774', SYSDATETIME());
GO

PRINT '774-hr-policy-settings applied successfully.';
GO
