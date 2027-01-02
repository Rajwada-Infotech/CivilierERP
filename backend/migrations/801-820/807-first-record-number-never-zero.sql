-- Migration 807: the first record of a table is never number 0.
--
-- Numbering on some databases was reset with DBCC CHECKIDENT (..., RESEED, 0). On a table that had never held a row the
-- next record then gets 0, which the app reads as "none": the first lead and the first visit on live were both 0, so
-- "how did the visit go" never opened. 443, 468 and 469 repaired rows already at 0; empty tables were left to do it again.
--
-- 1. Every empty table that starts at 1 but whose numbering was put back below 1 starts at 1 again. Tables with rows, and
--    empty ones whose numbering has moved on, are not touched.
-- 2. The Sales rows already at 0 (a lead, its visits, activities and changes) get the next free number, and everything
--    that points at them follows.
-- Safe to run again: with nothing at 0 it changes nothing.
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @sql NVARCHAR(MAX) = N'';
SELECT @sql += N'
IF NOT EXISTS (SELECT 1 FROM ' + x.Name + N') DBCC CHECKIDENT (N''' + REPLACE(x.Name, N'''', N'''''') + N''', RESEED, 1) WITH NO_INFOMSGS;'
FROM sys.identity_columns i
JOIN sys.tables t ON t.object_id = i.object_id
CROSS APPLY (SELECT QUOTENAME(SCHEMA_NAME(t.schema_id)) + N'.' + QUOTENAME(t.name) AS Name) x
WHERE t.is_ms_shipped = 0 AND CAST(i.seed_value AS BIGINT) = 1 AND CAST(i.increment_value AS BIGINT) = 1 AND IDENT_CURRENT(x.Name) < 1;
EXEC sp_executesql @sql;
GO
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @table SYSNAME, @id INT, @zero BIT, @cols NVARCHAR(MAX), @vals NVARCHAR(MAX), @off NVARCHAR(MAX), @point NVARCHAR(MAX), @on NVARCHAR(MAX), @sql NVARCHAR(MAX);
DECLARE numbered CURSOR LOCAL FAST_FORWARD FOR
  SELECT v.T FROM (VALUES (1, N'dbo.SaLead'), (2, N'dbo.SaSiteVisit'), (3, N'dbo.SaLeadActivity'), (4, N'dbo.SaLeadAudit')) v (N, T)
  WHERE OBJECT_ID(v.T) IS NOT NULL ORDER BY v.N;
OPEN numbered;
FETCH NEXT FROM numbered INTO @table;
WHILE @@FETCH_STATUS = 0
BEGIN
  BEGIN TRAN;
  -- Locked until done, so no record is added in between.
  SET @sql = N'SELECT @zero = MAX(CASE WHEN Id = 0 THEN 1 ELSE 0 END), @id = ISNULL(MAX(Id), 0) FROM ' + @table + N' WITH (TABLOCKX, HOLDLOCK);';
  EXEC sp_executesql @sql, N'@zero BIT OUTPUT, @id INT OUTPUT', @zero OUTPUT, @id OUTPUT;
  IF @zero = 1
  BEGIN
    SET @id = CASE WHEN IDENT_CURRENT(@table) > @id THEN IDENT_CURRENT(@table) ELSE @id END + 1;
    SELECT @cols = STRING_AGG(CAST(QUOTENAME(name) AS NVARCHAR(MAX)), N', ') WITHIN GROUP (ORDER BY column_id),
           @vals = STRING_AGG(CAST(CASE WHEN is_identity = 1 THEN N'@id' ELSE QUOTENAME(name) END AS NVARCHAR(MAX)), N', ') WITHIN GROUP (ORDER BY column_id)
    FROM sys.columns WHERE object_id = OBJECT_ID(@table) AND is_computed = 0 AND system_type_id <> 189; -- 189: rowversion
    SELECT @off = N'', @point = N'', @on = N'';
    SELECT @off += N'ALTER TABLE ' + x.Child + N' NOCHECK CONSTRAINT ' + QUOTENAME(fk.name) + N'; ',
           @point += N'UPDATE ' + x.Child + N' SET ' + x.Col + N' = @id WHERE ' + x.Col + N' = 0; ',
           @on += N'ALTER TABLE ' + x.Child + N' WITH CHECK CHECK CONSTRAINT ' + QUOTENAME(fk.name) + N'; '
    FROM sys.foreign_keys fk
    JOIN sys.foreign_key_columns c ON c.constraint_object_id = fk.object_id
    CROSS APPLY (SELECT QUOTENAME(OBJECT_SCHEMA_NAME(fk.parent_object_id)) + N'.' + QUOTENAME(OBJECT_NAME(fk.parent_object_id)) AS Child,
                        QUOTENAME(COL_NAME(c.parent_object_id, c.parent_column_id)) AS Col) x
    WHERE fk.referenced_object_id = OBJECT_ID(@table);
    -- The bell keeps a lead's number without a foreign key.
    IF @table = N'dbo.SaLead' AND COL_LENGTH(N'dbo.SaNotification', N'RefId') IS NOT NULL
      SET @point += N'UPDATE dbo.SaNotification SET RefId = @id WHERE RefId = 0 AND RefType = N''lead''; ';
    -- Moved through a temporary copy: a lead's mobile and number are unique, so both rows can't exist at once.
    SET @sql = @off + N'SELECT * INTO #zero FROM ' + @table + N' WHERE Id = 0; DELETE FROM ' + @table + N' WHERE Id = 0;
      SET IDENTITY_INSERT ' + @table + N' ON; INSERT INTO ' + @table + N' (' + @cols + N') SELECT ' + @vals + N' FROM #zero; SET IDENTITY_INSERT ' + @table + N' OFF; '
      + @point + @on;
    EXEC sp_executesql @sql, N'@id INT', @id;
    PRINT @table + N': 0 is now ' + CAST(@id AS NVARCHAR(20));
  END
  COMMIT;
  FETCH NEXT FROM numbered INTO @table;
END
CLOSE numbered;
DEALLOCATE numbered;
GO
