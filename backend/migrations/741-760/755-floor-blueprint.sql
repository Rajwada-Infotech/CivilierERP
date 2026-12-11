-- Migration 755: a blueprint (layout drawing) per floor, uploaded from Civil Work DPR > Floor Master.
--
-- Floors live in two existing tables: the ones Auto Project Setup made (dbo.CrmProjectAutoSetupFloor) and the ones
-- added in Floor Master (dbo.DprFloorMaster, migration 663). Each gets the same four columns RoomMaster already has
-- for a room's blueprint (migrations 343/344): file name, type, base64 data and upload time. No new table.
--
-- The floor's drawing is stored once. A room with no blueprint of its own shows its unit's floor drawing wherever a
-- room blueprint is read (room-master GET /:id/blueprint), so Work Allocation's preview and markup work unchanged;
-- a room's own upload in Flat Master still wins.

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('dbo.CrmProjectAutoSetupFloor') AND name = 'BlueprintFileName')
  ALTER TABLE dbo.CrmProjectAutoSetupFloor ADD
    BlueprintFileName NVARCHAR(255) NULL,
    BlueprintMimeType NVARCHAR(100) NULL,
    BlueprintFileData NVARCHAR(MAX) NULL,
    BlueprintUploadedAt DATETIME2(3) NULL;

IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('dbo.DprFloorMaster') AND name = 'BlueprintFileName')
  ALTER TABLE dbo.DprFloorMaster ADD
    BlueprintFileName NVARCHAR(255) NULL,
    BlueprintMimeType NVARCHAR(100) NULL,
    BlueprintFileData NVARCHAR(MAX) NULL,
    BlueprintUploadedAt DATETIME2(3) NULL;
