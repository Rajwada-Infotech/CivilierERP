-- Migration 740: reactivate dbo.PageDefinitions for 'dependency-master'.
--
-- Migration 131/173 set IsActive = 0 on 'dependency-master' while Dependency Master
-- was dormant under Civil Work DPR. Migration 319 later wired it back up under
-- Engineering > Engineering Setup matching App.tsx, setupMenus.ts,
-- DependencyMasterPage.tsx, and backend/routes/dependency.js, but omitted IsActive = 1.
-- Idempotent: reactivates if present, inserts if missing.

IF EXISTS (SELECT 1 FROM dbo.PageDefinitions WHERE PageKey = N'dependency-master')
BEGIN
  UPDATE dbo.PageDefinitions
  SET Label = N'Dependency Master',
      Module = N'Engineering',
      GroupName = N'Engineering Setup',
      Actions = N'view,create,edit,delete',
      SortOrder = 20,
      IsActive = 1,
      UpdatedAt = SYSDATETIME()
  WHERE PageKey = N'dependency-master';
END
ELSE
BEGIN
  INSERT INTO dbo.PageDefinitions (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
  VALUES (N'dependency-master', N'Dependency Master', N'Engineering', N'Engineering Setup', N'view,create,edit,delete', 20, 1, N'migration-740', SYSDATETIME());
END
GO

PRINT '740-reactivate-dependency-master-page-def applied successfully.';
GO
