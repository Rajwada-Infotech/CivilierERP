-- 802: What a campaign advertises (a project and a unit type, both optional), monthly sales targets, and Sales
-- Automation's own limits. Idempotent: every step is guarded.

IF COL_LENGTH('dbo.SaCampaign', 'ProjectId') IS NULL
  ALTER TABLE dbo.SaCampaign ADD ProjectId INT NULL CONSTRAINT FK_SaCampaign_Project REFERENCES dbo.enterprise(id);
GO
IF COL_LENGTH('dbo.SaCampaign', 'UnitType') IS NULL
  ALTER TABLE dbo.SaCampaign ADD UnitType NVARCHAR(100) NULL;
GO
-- A target of a person or of a team. It applies from its month until a later row of theirs replaces it, so nobody
-- types it again every month. Both figures empty: no target from that month on.
IF OBJECT_ID('dbo.SaTarget', 'U') IS NULL
  CREATE TABLE dbo.SaTarget (
    Id        INT           IDENTITY(1,1) CONSTRAINT PK_SaTarget PRIMARY KEY,
    UserId    INT           NULL CONSTRAINT FK_SaTarget_User REFERENCES dbo.Users(id),
    TeamId    INT           NULL CONSTRAINT FK_SaTarget_Team REFERENCES dbo.SaTeam(Id),
    FromMonth DATE          NOT NULL,
    Bookings  INT           NULL,
    Value     DECIMAL(18,2) NULL,
    UpdatedBy INT           NULL,
    UpdatedAt DATETIME2(3)  NOT NULL CONSTRAINT DF_SaTarget_UpdatedAt DEFAULT (SYSDATETIME()),
    CONSTRAINT CK_SaTarget_OneOwner CHECK ((UserId IS NULL AND TeamId IS NOT NULL) OR (UserId IS NOT NULL AND TeamId IS NULL)),
    CONSTRAINT CK_SaTarget_Month CHECK (DAY(FromMonth) = 1)
  );
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_SaTarget_User' AND object_id = OBJECT_ID('dbo.SaTarget'))
  CREATE UNIQUE INDEX UX_SaTarget_User ON dbo.SaTarget(UserId, FromMonth) WHERE UserId IS NOT NULL;
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_SaTarget_Team' AND object_id = OBJECT_ID('dbo.SaTarget'))
  CREATE UNIQUE INDEX UX_SaTarget_Team ON dbo.SaTarget(TeamId, FromMonth) WHERE TeamId IS NOT NULL;
GO
-- The limits the campaign advice works with. A limit with no row uses the value in backend/constants/saStatuses.js.
IF OBJECT_ID('dbo.SaSetting', 'U') IS NULL
  CREATE TABLE dbo.SaSetting (
    SettingKey NVARCHAR(50)  NOT NULL CONSTRAINT PK_SaSetting PRIMARY KEY,
    Value      DECIMAL(18,2) NOT NULL,
    UpdatedBy  INT           NULL,
    UpdatedAt  DATETIME2(3)  NOT NULL CONSTRAINT DF_SaSetting_UpdatedAt DEFAULT (SYSDATETIME())
  );
GO
