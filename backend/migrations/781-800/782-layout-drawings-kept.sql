-- Migration 782: Layout Drawings — a replaced or removed drawing is kept, and a PDF has a picture for the phone app.
--
-- Until now Replace wrote the new file over the old one (same Id) and Remove deleted the row, so neither could be undone
-- and markup drawn on the old sheet sat on the new one. Now the old row stays with RemovedAt set: it can be opened and
-- put back, and markup keeps pointing at the sheet it was drawn on. Only rows with RemovedAt NULL cover rooms.
--
-- PreviewImage is a PDF's first page as a PNG, made by the server the first time a phone asks for it.
IF COL_LENGTH('dbo.DprLayoutDrawing', 'RemovedAt') IS NULL
  ALTER TABLE dbo.DprLayoutDrawing ADD RemovedAt DATETIME2(3) NULL, RemovedBy NVARCHAR(200) NULL;
GO
IF COL_LENGTH('dbo.DprLayoutDrawing', 'PreviewImage') IS NULL
  ALTER TABLE dbo.DprLayoutDrawing ADD PreviewImage VARBINARY(MAX) NULL;
GO

-- One drawing in use per place; any number of kept ones.
IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_DprLayoutDrawing_Scope' AND object_id = OBJECT_ID('dbo.DprLayoutDrawing') AND has_filter = 0)
  DROP INDEX UX_DprLayoutDrawing_Scope ON dbo.DprLayoutDrawing;
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_DprLayoutDrawing_Scope' AND object_id = OBJECT_ID('dbo.DprLayoutDrawing'))
  CREATE UNIQUE INDEX UX_DprLayoutDrawing_Scope ON dbo.DprLayoutDrawing (ProjectId, ScopeLevel, BlockId, FloorNo, UnitId, RoomId)
    WHERE RemovedAt IS NULL;
GO

PRINT 'Migration 782: replaced and removed layout drawings are kept.';
