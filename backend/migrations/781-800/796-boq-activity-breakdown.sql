-- Migration: 796-boq-activity-breakdown.sql
-- A BOQ activity line can be broken down by type: "Pile 600 mm dia" × 17, "Pile 450 mm dia" × 12. The line keeps its
-- own area, rate and amount; the breakdown only says what it is made of. Checking makes one unit per number in it,
-- grouped by type.
--
--   BoqActivities.Breakdown   [{ type, count }] as JSON, NULL = no breakdown.
--   EngCheckUnit.UnitType     the breakdown type a unit belongs to (NULL = made from the line quantity).
--   EngCheckUnit.TypeNo       its number within that type (1 … count).
--   EngCheckUnit.UnitLabel    widened to fit "<type> · <unit> <n>".
-- Idempotent.

IF COL_LENGTH(N'dbo.BoqActivities', N'Breakdown') IS NULL
  ALTER TABLE dbo.BoqActivities ADD Breakdown NVARCHAR(MAX) NULL;
GO

IF COL_LENGTH(N'dbo.EngCheckUnit', N'UnitType') IS NULL
  ALTER TABLE dbo.EngCheckUnit ADD UnitType NVARCHAR(120) NULL;
GO

IF COL_LENGTH(N'dbo.EngCheckUnit', N'TypeNo') IS NULL
  ALTER TABLE dbo.EngCheckUnit ADD TypeNo INT NULL;
GO

IF COL_LENGTH(N'dbo.EngCheckUnit', N'UnitLabel') < 400
  ALTER TABLE dbo.EngCheckUnit ALTER COLUMN UnitLabel NVARCHAR(200) NOT NULL;
GO

-- ── Work Types: the types an activity's BOQ line can be broken down into ──────────────────────────────────────────────
--   EngWorkType   per Engineering activity: "Pile 600 mm dia, 17 m", "Pile 450 mm dia, 12 m". A BOQ breakdown keeps
--                 the type's name, so renaming or removing one here leaves saved BOQs as they are.
IF OBJECT_ID(N'dbo.EngWorkType', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.EngWorkType (
    Id          INT IDENTITY(1,1) PRIMARY KEY,
    ActivityId  INT           NOT NULL,                -- dbo.EngineeringActivityMaster.id
    Name        NVARCHAR(120) NOT NULL,
    Description NVARCHAR(300) NULL,
    IsActive    BIT           NOT NULL CONSTRAINT DF_EngWorkType_IsActive DEFAULT 1,
    CreatedBy   NVARCHAR(200) NULL,
    CreatedAt   DATETIME2(3)  NOT NULL CONSTRAINT DF_EngWorkType_CreatedAt DEFAULT SYSDATETIME(),
    UpdatedAt   DATETIME2(3)  NULL,
    CONSTRAINT UQ_EngWorkType UNIQUE (ActivityId, Name)
  );
END
GO

IF NOT EXISTS (SELECT 1 FROM dbo.PageDefinitions WHERE PageKey = 'engineering-work-types' AND IsActive = 1)
  INSERT INTO dbo.PageDefinitions (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
  VALUES ('engineering-work-types', 'Work Types', 'Engineering', 'Engineering Masters', 'view,create,edit,delete', 163, 1, 'migration-796', SYSDATETIME());
GO

-- Roles with Engineering Activity Master rights get the same on Work Types.
INSERT INTO dbo.RoleRights (RoleId, Module, SubModule, CanView, CanAdd, CanEdit, CanDelete, CanPrint, CanExport, CanPostApproval)
SELECT rr.RoleId, N'Engineering', N'engineering-work-types',
       MAX(CAST(rr.CanView AS INT)), MAX(CAST(rr.CanAdd AS INT)), MAX(CAST(rr.CanEdit AS INT)), MAX(CAST(rr.CanDelete AS INT)), 0, 0, 0
  FROM dbo.RoleRights rr
 WHERE rr.SubModule = N'engineering-activity-master'
   AND NOT EXISTS (SELECT 1 FROM dbo.RoleRights x WHERE x.RoleId = rr.RoleId AND x.SubModule = N'engineering-work-types')
 GROUP BY rr.RoleId;
GO

PRINT 'Migration 796: BOQ activity breakdown and Work Types.';
