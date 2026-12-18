-- Migration 775: errors from the Employee Portal App (crash / unexpected error) reported by the app after sign-in.
-- Same error from the same app version is counted on one row (Hits, LastAt). Super Admin reads them on
-- Admin → App Error Log. Kept 90 days (attendance retention job).

IF OBJECT_ID('dbo.ClientErrorLog', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.ClientErrorLog (
    ErrorId     INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    App         NVARCHAR(30)   NOT NULL,
    AppVersion  NVARCHAR(40)   NULL,
    Platform    NVARCHAR(20)   NULL,
    Fingerprint NVARCHAR(64)   NOT NULL,          -- hash of app + version + message + first stack line
    Message     NVARCHAR(500)  NOT NULL,
    Stack       NVARCHAR(4000) NULL,
    Screen      NVARCHAR(100)  NULL,
    Fatal       BIT            NOT NULL CONSTRAINT DF_ClientErrorLog_Fatal DEFAULT 0,
    UserId      INT            NULL,
    EmployeeId  INT            NULL,
    Hits        INT            NOT NULL CONSTRAINT DF_ClientErrorLog_Hits DEFAULT 1,
    FirstAt     DATETIME2(0)   NOT NULL CONSTRAINT DF_ClientErrorLog_First DEFAULT SYSUTCDATETIME(),
    LastAt      DATETIME2(0)   NOT NULL CONSTRAINT DF_ClientErrorLog_Last DEFAULT SYSUTCDATETIME(),
    CONSTRAINT UQ_ClientErrorLog_Fingerprint UNIQUE (Fingerprint)
  );
  CREATE INDEX IX_ClientErrorLog_LastAt ON dbo.ClientErrorLog (LastAt DESC);
END
GO

IF EXISTS (SELECT 1 FROM dbo.PageDefinitions WHERE PageKey = N'app-error-log')
  UPDATE dbo.PageDefinitions SET Label = N'App Error Log', Module = N'Admin', GroupName = N'Admin', Actions = N'view', SortOrder = 90, IsActive = 1, UpdatedAt = SYSDATETIME()
  WHERE PageKey = N'app-error-log';
ELSE
  INSERT INTO dbo.PageDefinitions (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
  VALUES (N'app-error-log', N'App Error Log', N'Admin', N'Admin', N'view', 90, 1, N'migration-775', SYSDATETIME());
GO

PRINT '775-client-error-log applied successfully.';
GO
