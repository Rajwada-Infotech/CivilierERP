-- 779-sa-ad-sets.sql (renumbered from 778 — 778 is post-approval-every-document)
-- Ad Sets for Sales Automation: Campaign -> Ad Set -> Ad. Each ad set has its own secret webhook
-- address (POST /api/public/ad-set-leads/:token) so leads from that Meta ad set arrive on the right
-- record, and every lead keeps the Meta campaign id / ad set id / ad id it came with.
-- Idempotent: every step is guarded.

IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'SaAdSet' AND schema_id = SCHEMA_ID('dbo'))
BEGIN
  CREATE TABLE dbo.SaAdSet (
    Id                 INT            IDENTITY(1,1) PRIMARY KEY,
    CampaignId         INT            NOT NULL,
    Name               NVARCHAR(200)  NOT NULL,
    ExternalCampaignId NVARCHAR(100)  NULL,   -- the Meta campaign id
    ExternalAdSetId    NVARCHAR(100)  NULL,   -- the Meta ad set id
    Budget             DECIMAL(18,2)  NOT NULL CONSTRAINT DF_SaAdSet_Budget DEFAULT (0),
    Status             NVARCHAR(20)   NOT NULL CONSTRAINT DF_SaAdSet_Status DEFAULT ('Active'),
    WebhookToken       NVARCHAR(64)   NOT NULL,
    LastLeadAt         DATETIME2(3)   NULL,
    IsActive           BIT            NOT NULL CONSTRAINT DF_SaAdSet_IsActive DEFAULT (1),
    CreatedBy          INT            NULL,
    CreatedAt          DATETIME2(3)   NOT NULL CONSTRAINT DF_SaAdSet_CreatedAt DEFAULT (SYSDATETIME()),
    UpdatedBy          INT            NULL,
    UpdatedAt          DATETIME2(3)   NULL,
    CONSTRAINT FK_SaAdSet_Campaign FOREIGN KEY (CampaignId) REFERENCES dbo.SaCampaign(Id),
    CONSTRAINT UQ_SaAdSet_Token UNIQUE (WebhookToken)
  );
  CREATE INDEX IX_SaAdSet_Campaign ON dbo.SaAdSet(CampaignId) INCLUDE (Name, Status, IsActive);
END
GO

-- One live ad set per Meta ad set id: it is how a lead arriving without our link is matched.
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_SaAdSet_ExternalAdSetId')
  CREATE UNIQUE INDEX UX_SaAdSet_ExternalAdSetId ON dbo.SaAdSet(ExternalAdSetId)
    WHERE ExternalAdSetId IS NOT NULL AND IsActive = 1;
GO

IF COL_LENGTH('dbo.SaAd', 'AdSetId') IS NULL
  ALTER TABLE dbo.SaAd ADD AdSetId INT NULL CONSTRAINT FK_SaAd_AdSet FOREIGN KEY REFERENCES dbo.SaAdSet(Id);
GO
IF COL_LENGTH('dbo.SaLead', 'AdSetId') IS NULL
  ALTER TABLE dbo.SaLead ADD AdSetId INT NULL CONSTRAINT FK_SaLead_AdSet FOREIGN KEY REFERENCES dbo.SaAdSet(Id);
IF COL_LENGTH('dbo.SaLead', 'ExternalCampaignId') IS NULL
  ALTER TABLE dbo.SaLead ADD ExternalCampaignId NVARCHAR(100) NULL;
IF COL_LENGTH('dbo.SaLead', 'ExternalAdSetId') IS NULL
  ALTER TABLE dbo.SaLead ADD ExternalAdSetId NVARCHAR(100) NULL;
IF COL_LENGTH('dbo.SaLead', 'ExternalAdId') IS NULL
  ALTER TABLE dbo.SaLead ADD ExternalAdId NVARCHAR(100) NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_SaLead_AdSet')
  CREATE INDEX IX_SaLead_AdSet ON dbo.SaLead(AdSetId) INCLUDE (Status, DateGenerated);
GO

-- Ads that already carry a Meta ad set id get an ad set made for them (per campaign), so nothing is orphaned.
INSERT INTO dbo.SaAdSet (CampaignId, Name, ExternalAdSetId, WebhookToken)
SELECT x.CampaignId, x.ExternalAdSetId, x.ExternalAdSetId,
       LOWER(REPLACE(CONVERT(VARCHAR(36), NEWID()), '-', '') + REPLACE(CONVERT(VARCHAR(36), NEWID()), '-', ''))
FROM (
  SELECT MIN(a.CampaignId) AS CampaignId, LTRIM(RTRIM(a.ExternalAdSetId)) AS ExternalAdSetId
  FROM dbo.SaAd a
  WHERE a.ExternalAdSetId IS NOT NULL AND LTRIM(RTRIM(a.ExternalAdSetId)) <> ''
  GROUP BY LTRIM(RTRIM(a.ExternalAdSetId))
) x
WHERE NOT EXISTS (SELECT 1 FROM dbo.SaAdSet s WHERE s.ExternalAdSetId = x.ExternalAdSetId AND s.IsActive = 1);

UPDATE a SET AdSetId = s.Id
FROM dbo.SaAd a
JOIN dbo.SaAdSet s ON s.ExternalAdSetId = LTRIM(RTRIM(a.ExternalAdSetId)) AND s.IsActive = 1
WHERE a.AdSetId IS NULL AND a.ExternalAdSetId IS NOT NULL AND LTRIM(RTRIM(a.ExternalAdSetId)) <> '';
GO
