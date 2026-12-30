-- Migration: 795-engineering-checks.sql
-- Engineering checks: quality checks done on an approved BOQ's activity lines (piling first, any activity later).
--
--   EngCheckType           a check that can be done (Depth Boring, Cage Length, Cover Block ...): the readings it asks
--                          for (FieldsJson) and the files it needs (FilesJson). Kept in Check Master.
--   EngActivityCheckSetup  per Engineering activity: what one checked unit is called ("Pile", "Footing"). NULL UnitName =
--                          the whole BOQ line is checked once.
--   EngActivityCheck       which checks an activity needs, in order. A check opens only once the one before is approved.
--   EngCheckUnit           the units of one BOQ activity line (P-1 ... P-120), created from the line quantity.
--   EngCheck               one check of one unit: its readings, date, remarks and approval status (Draft / Pending /
--                          Approved / Rejected; Outcome says whether a Rejected one was failed or sent for revision).
--   EngCheckFile           the images and documents of a check.
--   EngCheckMaterial       material used per unit — a reference only (stock moves through Material Issue).
--   PageDefinitions        engineering-checking ("Checking") and engineering-check-master ("Check Master").
-- Idempotent.

IF OBJECT_ID(N'dbo.EngCheckType', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.EngCheckType (
    Id          INT IDENTITY(1,1) PRIMARY KEY,
    Name        NVARCHAR(120)  NOT NULL,
    Description NVARCHAR(500)  NULL,
    -- [{ key, label, kind: number|text|date|choice|passfail, unit?, options?: string[], required }]
    FieldsJson  NVARCHAR(MAX)  NOT NULL CONSTRAINT DF_EngCheckType_Fields DEFAULT N'[]',
    -- [{ key, label, accept: image|any, required }]
    FilesJson   NVARCHAR(MAX)  NOT NULL CONSTRAINT DF_EngCheckType_Files DEFAULT N'[]',
    IsActive    BIT            NOT NULL CONSTRAINT DF_EngCheckType_IsActive DEFAULT 1,
    CreatedBy   NVARCHAR(200)  NULL,
    CreatedAt   DATETIME2(3)   NOT NULL CONSTRAINT DF_EngCheckType_CreatedAt DEFAULT SYSDATETIME(),
    UpdatedAt   DATETIME2(3)   NULL,
    CONSTRAINT UQ_EngCheckType_Name UNIQUE (Name)
  );
END
GO

IF OBJECT_ID(N'dbo.EngActivityCheckSetup', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.EngActivityCheckSetup (
    ActivityId INT           NOT NULL PRIMARY KEY,   -- dbo.EngineeringActivityMaster.id
    UnitName   NVARCHAR(40)  NULL,
    UpdatedBy  NVARCHAR(200) NULL,
    UpdatedAt  DATETIME2(3)  NOT NULL CONSTRAINT DF_EngActivityCheckSetup_UpdatedAt DEFAULT SYSDATETIME()
  );
END
GO

IF OBJECT_ID(N'dbo.EngActivityCheck', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.EngActivityCheck (
    Id          INT IDENTITY(1,1) PRIMARY KEY,
    ActivityId  INT NOT NULL,                        -- dbo.EngineeringActivityMaster.id
    CheckTypeId INT NOT NULL CONSTRAINT FK_EngActivityCheck_Type REFERENCES dbo.EngCheckType (Id),
    SortOrder   INT NOT NULL CONSTRAINT DF_EngActivityCheck_Sort DEFAULT 0,
    CreatedBy   NVARCHAR(200) NULL,
    CreatedAt   DATETIME2(3) NOT NULL CONSTRAINT DF_EngActivityCheck_CreatedAt DEFAULT SYSDATETIME(),
    CONSTRAINT UQ_EngActivityCheck UNIQUE (ActivityId, CheckTypeId)
  );
END
GO

IF OBJECT_ID(N'dbo.EngCheckUnit', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.EngCheckUnit (
    Id         INT IDENTITY(1,1) PRIMARY KEY,
    BoqID      INT          NOT NULL CONSTRAINT FK_EngCheckUnit_Boq REFERENCES dbo.BOQ (BoqID),
    ActivityId INT          NOT NULL,
    UnitNo     INT          NOT NULL,                -- 0 = the whole line
    UnitLabel  NVARCHAR(60) NOT NULL,
    CreatedAt  DATETIME2(3) NOT NULL CONSTRAINT DF_EngCheckUnit_CreatedAt DEFAULT SYSDATETIME(),
    CONSTRAINT UQ_EngCheckUnit UNIQUE (BoqID, ActivityId, UnitNo)
  );
END
GO

IF OBJECT_ID(N'dbo.EngCheck', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.EngCheck (
    Id          INT IDENTITY(1,1) PRIMARY KEY,
    UnitId      INT            NOT NULL CONSTRAINT FK_EngCheck_Unit REFERENCES dbo.EngCheckUnit (Id),
    CheckTypeId INT            NOT NULL CONSTRAINT FK_EngCheck_Type REFERENCES dbo.EngCheckType (Id),
    ValuesJson  NVARCHAR(MAX)  NOT NULL CONSTRAINT DF_EngCheck_Values DEFAULT N'{}',
    CheckDate   DATE           NOT NULL,
    Remarks     NVARCHAR(1000) NULL,
    Status      NVARCHAR(20)   NOT NULL CONSTRAINT DF_EngCheck_Status DEFAULT N'Draft',
    Outcome     NVARCHAR(20)   NULL CONSTRAINT CK_EngCheck_Outcome CHECK (Outcome IN (N'Rejected', N'Revision')),
    CreatedBy   NVARCHAR(200)  NULL,
    CreatedAt   DATETIME2(3)   NOT NULL CONSTRAINT DF_EngCheck_CreatedAt DEFAULT SYSDATETIME(),
    UpdatedBy   NVARCHAR(200)  NULL,
    UpdatedAt   DATETIME2(3)   NULL,
    CONSTRAINT UQ_EngCheck UNIQUE (UnitId, CheckTypeId)
  );
  CREATE INDEX IX_EngCheck_Status ON dbo.EngCheck (Status);
END
GO

IF OBJECT_ID(N'dbo.EngCheckFile', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.EngCheckFile (
    Id         INT IDENTITY(1,1) PRIMARY KEY,
    CheckId    INT            NOT NULL CONSTRAINT FK_EngCheckFile_Check REFERENCES dbo.EngCheck (Id) ON DELETE CASCADE,
    SlotKey    NVARCHAR(40)   NOT NULL,
    FileName   NVARCHAR(255)  NOT NULL,
    MimeType   NVARCHAR(100)  NOT NULL,
    SizeBytes  INT            NOT NULL,
    FileData   VARBINARY(MAX) NOT NULL,
    UploadedBy NVARCHAR(200)  NULL,
    UploadedAt DATETIME2(3)   NOT NULL CONSTRAINT DF_EngCheckFile_UploadedAt DEFAULT SYSDATETIME()
  );
  CREATE INDEX IX_EngCheckFile_Check ON dbo.EngCheckFile (CheckId);
END
GO

IF OBJECT_ID(N'dbo.EngCheckMaterial', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.EngCheckMaterial (
    Id          INT IDENTITY(1,1) PRIMARY KEY,
    UnitId      INT            NOT NULL CONSTRAINT FK_EngCheckMaterial_Unit REFERENCES dbo.EngCheckUnit (Id),
    ItemId      NVARCHAR(100)  NOT NULL,
    ItemName    NVARCHAR(255)  NOT NULL,
    Uom         NVARCHAR(50)   NULL,
    Quantity    DECIMAL(18,4)  NOT NULL CONSTRAINT CK_EngCheckMaterial_Qty CHECK (Quantity > 0),
    IssueItemId INT            NULL,                 -- dbo.MaterialIssueItems.IssueItemId (the stock reference)
    Remarks     NVARCHAR(500)  NULL,
    CreatedBy   NVARCHAR(200)  NULL,
    CreatedAt   DATETIME2(3)   NOT NULL CONSTRAINT DF_EngCheckMaterial_CreatedAt DEFAULT SYSDATETIME()
  );
  CREATE INDEX IX_EngCheckMaterial_Unit ON dbo.EngCheckMaterial (UnitId);
END
GO

-- ── The piling checks, ready to attach to a piling activity ───────────────────────────────────────────────────────────
IF NOT EXISTS (SELECT 1 FROM dbo.EngCheckType)
BEGIN
  INSERT INTO dbo.EngCheckType (Name, Description, FieldsJson, FilesJson, CreatedBy) VALUES
  (N'Pile Details', N'Pile type, size and status before boring',
   N'[{"key":"pileType","label":"Pile type","kind":"choice","options":["Bored cast-in-situ","Driven precast","Under-reamed","Micro pile"],"required":true},{"key":"diameter","label":"Diameter","kind":"number","unit":"mm","required":true},{"key":"designDepth","label":"Design depth","kind":"number","unit":"m","required":true},{"key":"pileStatus","label":"Pile status","kind":"choice","options":["Marked","Boring","Bored","Concreted","Completed"],"required":true}]',
   N'[]', N'migration-795'),
  (N'Depth Boring', N'Boring depth reached and verified on site',
   N'[{"key":"boringDepth","label":"Boring depth","kind":"number","unit":"m","required":true},{"key":"soilStrata","label":"Soil strata at founding level","kind":"text","required":false},{"key":"siteVerified","label":"Site verification","kind":"passfail","required":true}]',
   N'[{"key":"site","label":"Site images","accept":"image","required":true}]', N'migration-795'),
  (N'Measurement', N'Measured size of the bored pile',
   N'[{"key":"measuredDepth","label":"Measured depth","kind":"number","unit":"m","required":true},{"key":"measuredDiameter","label":"Measured diameter","kind":"number","unit":"mm","required":true},{"key":"verticality","label":"Verticality","kind":"passfail","required":true}]',
   N'[{"key":"site","label":"Site images","accept":"image","required":true}]', N'migration-795'),
  (N'Bar Making', N'Reinforcement bars cut and bent for the cage',
   N'[{"key":"mainDia","label":"Main bar dia","kind":"number","unit":"mm","required":true},{"key":"mainCount","label":"Main bars","kind":"number","unit":"nos","required":true},{"key":"helicalDia","label":"Helical bar dia","kind":"number","unit":"mm","required":true},{"key":"helicalPitch","label":"Helical pitch","kind":"number","unit":"mm","required":true},{"key":"stirrupDia","label":"Stirrup bar dia","kind":"number","unit":"mm","required":false},{"key":"stirrupCount","label":"Stirrups","kind":"number","unit":"nos","required":false}]',
   N'[{"key":"site","label":"Bar images","accept":"image","required":false}]', N'migration-795'),
  (N'Cage Length', N'Reinforcement cage length before lowering',
   N'[{"key":"cageLength","label":"Cage length","kind":"number","unit":"m","required":true},{"key":"lapLength","label":"Lap length","kind":"number","unit":"mm","required":false}]',
   N'[{"key":"support","label":"Supporting images","accept":"image","required":true}]', N'migration-795'),
  (N'Cover Block', N'Cover block size and test',
   N'[{"key":"coverSize","label":"Cover block size","kind":"number","unit":"mm","required":true},{"key":"coverCount","label":"Cover blocks fixed","kind":"number","unit":"nos","required":false},{"key":"testResult","label":"Test result","kind":"passfail","required":true}]',
   N'[{"key":"report","label":"Testing report","accept":"any","required":true}]', N'migration-795'),
  (N'Test Report', N'Cube and integrity tests after concreting',
   N'[{"key":"cubeResult","label":"Cube test","kind":"passfail","required":true},{"key":"cubeStrength","label":"Cube strength","kind":"number","unit":"N/mm²","required":false},{"key":"integrityResult","label":"Integrity test","kind":"passfail","required":true}]',
   N'[{"key":"cube","label":"Cube testing report","accept":"any","required":true},{"key":"integrity","label":"Integrity report","accept":"any","required":true}]', N'migration-795');
  PRINT 'Seeded the piling check types';
END
GO

-- ── The pages and their rights ────────────────────────────────────────────────────────────────────────────────────────
IF NOT EXISTS (SELECT 1 FROM dbo.PageDefinitions WHERE PageKey = 'engineering-checking' AND IsActive = 1)
  INSERT INTO dbo.PageDefinitions (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
  VALUES ('engineering-checking', 'Checking', 'Engineering', 'Engineering', 'view,create,edit,delete', 35, 1, 'migration-795', SYSDATETIME());
GO
IF NOT EXISTS (SELECT 1 FROM dbo.PageDefinitions WHERE PageKey = 'engineering-check-master' AND IsActive = 1)
  INSERT INTO dbo.PageDefinitions (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
  VALUES ('engineering-check-master', 'Check Master', 'Engineering', 'Engineering Masters', 'view,create,edit,delete', 162, 1, 'migration-795', SYSDATETIME());
GO

-- Roles with BOQ rights get the same on Checking; roles with Engineering Activity Master rights get Check Master.
INSERT INTO dbo.RoleRights (RoleId, Module, SubModule, CanView, CanAdd, CanEdit, CanDelete, CanPrint, CanExport, CanPostApproval)
SELECT rr.RoleId, N'Engineering', N'engineering-checking',
       MAX(CAST(rr.CanView AS INT)), MAX(CAST(rr.CanAdd AS INT)), MAX(CAST(rr.CanEdit AS INT)), MAX(CAST(rr.CanDelete AS INT)), 0, 0, 0
  FROM dbo.RoleRights rr
 WHERE rr.SubModule = N'boq'
   AND NOT EXISTS (SELECT 1 FROM dbo.RoleRights x WHERE x.RoleId = rr.RoleId AND x.SubModule = N'engineering-checking')
 GROUP BY rr.RoleId;
GO
INSERT INTO dbo.RoleRights (RoleId, Module, SubModule, CanView, CanAdd, CanEdit, CanDelete, CanPrint, CanExport, CanPostApproval)
SELECT rr.RoleId, N'Engineering', N'engineering-check-master',
       MAX(CAST(rr.CanView AS INT)), MAX(CAST(rr.CanAdd AS INT)), MAX(CAST(rr.CanEdit AS INT)), MAX(CAST(rr.CanDelete AS INT)), 0, 0, 0
  FROM dbo.RoleRights rr
 WHERE rr.SubModule = N'engineering-activity-master'
   AND NOT EXISTS (SELECT 1 FROM dbo.RoleRights x WHERE x.RoleId = rr.RoleId AND x.SubModule = N'engineering-check-master')
 GROUP BY rr.RoleId;
GO

PRINT 'Migration 795: Engineering checks.';
