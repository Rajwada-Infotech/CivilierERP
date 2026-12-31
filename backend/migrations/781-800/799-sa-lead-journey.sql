-- 799-sa-lead-journey.sql
-- What a salesperson learns on the way to a sale, kept in fields of its own instead of free-text notes:
--   1. dbo.SaLeadUnit    — units shown to the customer: their reaction and the price offered. A record only: it holds
--      no unit and changes no CRM price.
--   2. dbo.SaLeadPerson  — who else decides (family), and whether they have visited.
--   3. dbo.SaLeadConcern — what is holding the customer back, and when it was settled.
--   4. dbo.SaLead.LostReason / ContactAgainOn — why a lead was lost and when to contact the customer again. Both
--      optional; read only while the lead is Lost.
-- Rows are switched off, never deleted. Idempotent: every step is guarded.

IF OBJECT_ID('dbo.SaLeadUnit', 'U') IS NULL
  CREATE TABLE dbo.SaLeadUnit (
    Id           INT            IDENTITY(1,1) CONSTRAINT PK_SaLeadUnit PRIMARY KEY,
    LeadId       INT            NOT NULL CONSTRAINT FK_SaLeadUnit_Lead REFERENCES dbo.SaLead(Id),
    UnitId       INT            NOT NULL,
    ShownOn      DATE           NULL,
    Reaction     NVARCHAR(20)   NULL,
    OfferedPrice DECIMAL(18,2)  NULL,
    Remarks      NVARCHAR(500)  NULL,
    IsActive     BIT            NOT NULL CONSTRAINT DF_SaLeadUnit_IsActive DEFAULT (1),
    CreatedBy    INT            NULL,
    CreatedAt    DATETIME2(3)   NOT NULL CONSTRAINT DF_SaLeadUnit_CreatedAt DEFAULT (SYSDATETIME()),
    UpdatedBy    INT            NULL,
    UpdatedAt    DATETIME2(3)   NULL
  );
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_SaLeadUnit_Active' AND object_id = OBJECT_ID('dbo.SaLeadUnit'))
  CREATE UNIQUE INDEX UX_SaLeadUnit_Active ON dbo.SaLeadUnit(LeadId, UnitId) WHERE IsActive = 1;
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_SaLeadUnit_Unit' AND object_id = OBJECT_ID('dbo.SaLeadUnit'))
  CREATE INDEX IX_SaLeadUnit_Unit ON dbo.SaLeadUnit(UnitId) INCLUDE (LeadId, Reaction, IsActive);
GO

IF OBJECT_ID('dbo.SaLeadPerson', 'U') IS NULL
  CREATE TABLE dbo.SaLeadPerson (
    Id        INT           IDENTITY(1,1) CONSTRAINT PK_SaLeadPerson PRIMARY KEY,
    LeadId    INT           NOT NULL CONSTRAINT FK_SaLeadPerson_Lead REFERENCES dbo.SaLead(Id),
    Name      NVARCHAR(200) NOT NULL,
    Relation  NVARCHAR(50)  NULL,
    Mobile    NVARCHAR(20)  NULL,
    VisitedOn DATE          NULL,
    IsActive  BIT           NOT NULL CONSTRAINT DF_SaLeadPerson_IsActive DEFAULT (1),
    CreatedBy INT           NULL,
    CreatedAt DATETIME2(3)  NOT NULL CONSTRAINT DF_SaLeadPerson_CreatedAt DEFAULT (SYSDATETIME()),
    UpdatedBy INT           NULL,
    UpdatedAt DATETIME2(3)  NULL
  );
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_SaLeadPerson_Lead' AND object_id = OBJECT_ID('dbo.SaLeadPerson'))
  CREATE INDEX IX_SaLeadPerson_Lead ON dbo.SaLeadPerson(LeadId);
GO

IF OBJECT_ID('dbo.SaLeadConcern', 'U') IS NULL
  CREATE TABLE dbo.SaLeadConcern (
    Id        INT           IDENTITY(1,1) CONSTRAINT PK_SaLeadConcern PRIMARY KEY,
    LeadId    INT           NOT NULL CONSTRAINT FK_SaLeadConcern_Lead REFERENCES dbo.SaLead(Id),
    Concern   NVARCHAR(300) NOT NULL,
    SettledOn DATE          NULL,
    IsActive  BIT           NOT NULL CONSTRAINT DF_SaLeadConcern_IsActive DEFAULT (1),
    CreatedBy INT           NULL,
    CreatedAt DATETIME2(3)  NOT NULL CONSTRAINT DF_SaLeadConcern_CreatedAt DEFAULT (SYSDATETIME()),
    UpdatedBy INT           NULL,
    UpdatedAt DATETIME2(3)  NULL
  );
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_SaLeadConcern_Lead' AND object_id = OBJECT_ID('dbo.SaLeadConcern'))
  CREATE INDEX IX_SaLeadConcern_Lead ON dbo.SaLeadConcern(LeadId);
GO

IF COL_LENGTH('dbo.SaLead', 'LostReason') IS NULL
  ALTER TABLE dbo.SaLead ADD LostReason NVARCHAR(50) NULL;
GO
IF COL_LENGTH('dbo.SaLead', 'ContactAgainOn') IS NULL
  ALTER TABLE dbo.SaLead ADD ContactAgainOn DATE NULL;
GO
