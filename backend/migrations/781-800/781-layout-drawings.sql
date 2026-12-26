-- Migration 781: Layout Drawings (Civil Work DPR > Setup > Layout Drawings).
--
-- One drawing (PDF, JPG or PNG) per place: a project, a block, a floor (of one block, or of every block), a unit or a
-- room. A room shows every drawing that covers it, the closest first:
--   room → unit → floor of its block → floor of all blocks → block → project.
-- Removing a closer drawing lets the next one show again; nothing is copied into the rooms.
--
-- Until now drawings were uploaded per room (Flat Master, dbo.RoomMaster.Blueprint*, migrations 343/344) and per floor
-- (Floor Master, migration 755). Both are copied here; the old columns are no longer read or written, and are left in
-- place (not cleared) so nothing is lost if this needs undoing.
--
-- Markup drawn in Work Allocation is drawn on one drawing; ActivityBlueprintAnnotation.LayoutDrawingId keeps which, so
-- adding a closer drawing later doesn't slide the markup onto a different sheet. Existing markup is pointed at the
-- drawing its room showed at the time of this migration.

IF OBJECT_ID('dbo.DprLayoutDrawing', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.DprLayoutDrawing (
    Id          INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_DprLayoutDrawing PRIMARY KEY,
    -- 'project' | 'block' | 'floor' | 'unit' | 'room'
    ScopeLevel  VARCHAR(10)   NOT NULL CONSTRAINT CK_DprLayoutDrawing_Level CHECK (ScopeLevel IN ('project', 'block', 'floor', 'unit', 'room')),
    ProjectId   INT           NOT NULL,
    BlockId     INT           NULL,     -- block; floor of one block (NULL = that floor in every block); unit; room
    FloorNo     INT           NULL,     -- floor only
    UnitId      INT           NULL,     -- unit; room
    RoomId      INT           NULL,     -- room only
    Title       NVARCHAR(150) NULL,
    FileName    NVARCHAR(255) NOT NULL,
    MimeType    NVARCHAR(100) NOT NULL,
    FileData    NVARCHAR(MAX) NOT NULL, -- base64, like the room blueprints it replaces
    FileSize    INT           NULL,
    UploadedBy  NVARCHAR(200) NULL,
    UploadedAt  DATETIME2(3)  NOT NULL CONSTRAINT DF_DprLayoutDrawing_UploadedAt DEFAULT SYSDATETIME(),
    CONSTRAINT CK_DprLayoutDrawing_Shape CHECK (
         (ScopeLevel = 'project' AND BlockId IS NULL AND FloorNo IS NULL AND UnitId IS NULL AND RoomId IS NULL)
      OR (ScopeLevel = 'block'   AND BlockId IS NOT NULL AND FloorNo IS NULL AND UnitId IS NULL AND RoomId IS NULL)
      OR (ScopeLevel = 'floor'   AND FloorNo IS NOT NULL AND UnitId IS NULL AND RoomId IS NULL)
      OR (ScopeLevel = 'unit'    AND UnitId IS NOT NULL AND FloorNo IS NULL AND RoomId IS NULL)
      OR (ScopeLevel = 'room'    AND RoomId IS NOT NULL AND UnitId IS NOT NULL AND FloorNo IS NULL)
    )
  );
  -- One drawing per place (NULLs compare equal in a unique index, which is what's wanted here).
  CREATE UNIQUE INDEX UX_DprLayoutDrawing_Scope ON dbo.DprLayoutDrawing (ProjectId, ScopeLevel, BlockId, FloorNo, UnitId, RoomId);
  CREATE INDEX IX_DprLayoutDrawing_Room ON dbo.DprLayoutDrawing (RoomId) WHERE RoomId IS NOT NULL;
  CREATE INDEX IX_DprLayoutDrawing_Unit ON dbo.DprLayoutDrawing (UnitId) WHERE UnitId IS NOT NULL;
  PRINT 'Migration 781: created DprLayoutDrawing.';
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('dbo.ActivityBlueprintAnnotation') AND name = 'LayoutDrawingId')
  ALTER TABLE dbo.ActivityBlueprintAnnotation ADD LayoutDrawingId INT NULL;
GO

-- ── Copy the drawings uploaded so far ─────────────────────────────────────────────────────────────────────────────────
-- Rooms (Flat Master).
INSERT INTO dbo.DprLayoutDrawing (ScopeLevel, ProjectId, BlockId, UnitId, RoomId, FileName, MimeType, FileData, FileSize, UploadedBy, UploadedAt)
SELECT 'room', u.ProjectId, u.BlockId, u.Id, r.Id, r.BlueprintFileName, ISNULL(r.BlueprintMimeType, 'application/octet-stream'),
       r.BlueprintFileData, (LEN(r.BlueprintFileData) * 3) / 4, N'Flat Master', ISNULL(r.BlueprintUploadedAt, SYSDATETIME())
  FROM dbo.RoomMaster r
  JOIN dbo.UnitMaster u ON u.Id = r.UnitId
 WHERE r.BlueprintFileData IS NOT NULL AND u.ProjectId IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM dbo.DprLayoutDrawing d WHERE d.ScopeLevel = 'room' AND d.RoomId = r.Id);

-- Floors from Auto Project Setup (always one block).
INSERT INTO dbo.DprLayoutDrawing (ScopeLevel, ProjectId, BlockId, FloorNo, FileName, MimeType, FileData, FileSize, UploadedBy, UploadedAt)
SELECT 'floor', f.ProjectId, f.BlockId, f.FloorNo, f.BlueprintFileName, ISNULL(f.BlueprintMimeType, 'application/octet-stream'),
       f.BlueprintFileData, (LEN(f.BlueprintFileData) * 3) / 4, N'Floor Master', ISNULL(f.BlueprintUploadedAt, SYSDATETIME())
  FROM dbo.CrmProjectAutoSetupFloor f
 WHERE f.BlueprintFileData IS NOT NULL AND f.IsActive = 1
   AND NOT EXISTS (SELECT 1 FROM dbo.DprLayoutDrawing d WHERE d.ScopeLevel = 'floor' AND d.ProjectId = f.ProjectId
                     AND d.BlockId = f.BlockId AND d.FloorNo = f.FloorNo);

-- Floors added in Floor Master (one block, or every block). Where the same block and floor already got a drawing above,
-- the setup floor's one is kept: it was the one rooms showed.
INSERT INTO dbo.DprLayoutDrawing (ScopeLevel, ProjectId, BlockId, FloorNo, FileName, MimeType, FileData, FileSize, UploadedBy, UploadedAt)
SELECT 'floor', m.ProjectId, m.BlockId, m.FloorNo, m.BlueprintFileName, ISNULL(m.BlueprintMimeType, 'application/octet-stream'),
       m.BlueprintFileData, (LEN(m.BlueprintFileData) * 3) / 4, N'Floor Master', ISNULL(m.BlueprintUploadedAt, SYSDATETIME())
  FROM dbo.DprFloorMaster m
 WHERE m.BlueprintFileData IS NOT NULL AND m.IsActive = 1
   AND NOT EXISTS (SELECT 1 FROM dbo.DprLayoutDrawing d WHERE d.ScopeLevel = 'floor' AND d.ProjectId = m.ProjectId
                     AND ((d.BlockId IS NULL AND m.BlockId IS NULL) OR d.BlockId = m.BlockId) AND d.FloorNo = m.FloorNo);
GO

-- ── Point existing markup at the drawing its room shows now ───────────────────────────────────────────────────────────
UPDATE a SET a.LayoutDrawingId = top1.Id
  FROM dbo.ActivityBlueprintAnnotation a
  JOIN dbo.RoomMaster r ON r.Id = a.RoomId
  JOIN dbo.UnitMaster u ON u.Id = r.UnitId
 CROSS APPLY (
   SELECT TOP 1 d.Id FROM dbo.DprLayoutDrawing d
    WHERE d.ProjectId = u.ProjectId AND (
         (d.ScopeLevel = 'room' AND d.RoomId = r.Id)
      OR (d.ScopeLevel = 'unit' AND d.UnitId = u.Id)
      OR (d.ScopeLevel = 'floor' AND d.FloorNo = u.FloorNo AND (d.BlockId = u.BlockId OR d.BlockId IS NULL))
      OR (d.ScopeLevel = 'block' AND d.BlockId = u.BlockId)
      OR  d.ScopeLevel = 'project')
    ORDER BY CASE d.ScopeLevel WHEN 'room' THEN 1 WHEN 'unit' THEN 2
               WHEN 'floor' THEN CASE WHEN d.BlockId IS NULL THEN 4 ELSE 3 END WHEN 'block' THEN 5 ELSE 6 END
 ) top1
 WHERE a.LayoutDrawingId IS NULL;
GO

-- ── The page and its rights ───────────────────────────────────────────────────────────────────────────────────────────
IF NOT EXISTS (SELECT 1 FROM dbo.PageDefinitions WHERE PageKey = 'dpr-layout-drawings' AND IsActive = 1)
BEGIN
  INSERT INTO dbo.PageDefinitions (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
  VALUES ('dpr-layout-drawings', 'Layout Drawings', 'Civil Work DPR', 'Setup', 'view,create,edit,delete', 25, 1, 'migration-781', SYSDATETIME());
  PRINT 'Seeded PageDefinitions dpr-layout-drawings';
END
GO

-- Roles that could upload drawings before (Floor Master or Flat Master) get the same rights on the new page.
INSERT INTO dbo.RoleRights (RoleId, Module, SubModule, CanView, CanAdd, CanEdit, CanDelete, CanPrint, CanExport, CanPostApproval)
SELECT rr.RoleId, N'Civil Work DPR', N'dpr-layout-drawings',
       MAX(CAST(rr.CanView AS INT)), MAX(CAST(rr.CanEdit AS INT)), MAX(CAST(rr.CanEdit AS INT)), MAX(CAST(rr.CanEdit AS INT)), 0, 0, 0
  FROM dbo.RoleRights rr
 WHERE rr.SubModule IN (N'dpr-floor-master', N'civilworkdpr-room-master')
   AND NOT EXISTS (SELECT 1 FROM dbo.RoleRights x WHERE x.RoleId = rr.RoleId AND x.SubModule = N'dpr-layout-drawings')
 GROUP BY rr.RoleId;
GO

PRINT 'Migration 781: Layout Drawings.';
