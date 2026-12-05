-- Migration 744: Consolidate retired standalone master keys in PageDefinitions & RoleRights
-- Merged pairs:
--   crm-brokerage-rate-tiers     -> broker-master
--   project-type-master          -> project-master
--   crm-milestone-master         -> crm-payment-plans
--   followup-parking-slot-master -> followup-parking-master

IF OBJECT_ID('dbo.RoleRights', 'U') IS NOT NULL
BEGIN
  DECLARE @Pairs TABLE (ChildKey NVARCHAR(100), ParentKey NVARCHAR(100), ParentModule NVARCHAR(100));
  INSERT INTO @Pairs (ChildKey, ParentKey, ParentModule)
  VALUES
    ('crm-brokerage-rate-tiers',     'broker-master',           'CRM'),
    ('project-type-master',          'project-master',          'Admin'),
    ('crm-milestone-master',         'crm-payment-plans',       'CRM'),
    ('followup-parking-slot-master', 'followup-parking-master', 'CRM');

  -- Insert missing parent RoleRights rows for any role that had the child key
  INSERT INTO dbo.RoleRights (RoleId, Module, SubModule, CanView, CanAdd, CanEdit, CanDelete)
  SELECT DISTINCT rr.RoleId, p.ParentModule, p.ParentKey, rr.CanView, rr.CanAdd, rr.CanEdit, rr.CanDelete
  FROM dbo.RoleRights rr
  JOIN @Pairs p ON rr.SubModule = p.ChildKey
  WHERE NOT EXISTS (
    SELECT 1 FROM dbo.RoleRights existing
    WHERE existing.RoleId = rr.RoleId AND existing.SubModule = p.ParentKey
  );

  -- Merge any higher permissions from child into existing parent RoleRights rows
  UPDATE parent
  SET
    parent.CanView   = CASE WHEN parent.CanView = 1 OR child.CanView = 1 THEN 1 ELSE 0 END,
    parent.CanAdd    = CASE WHEN parent.CanAdd = 1 OR child.CanAdd = 1 THEN 1 ELSE 0 END,
    parent.CanEdit   = CASE WHEN parent.CanEdit = 1 OR child.CanEdit = 1 THEN 1 ELSE 0 END,
    parent.CanDelete = CASE WHEN parent.CanDelete = 1 OR child.CanDelete = 1 THEN 1 ELSE 0 END
  FROM dbo.RoleRights parent
  JOIN @Pairs p ON parent.SubModule = p.ParentKey
  JOIN dbo.RoleRights child ON child.RoleId = parent.RoleId AND child.SubModule = p.ChildKey;
END;

IF OBJECT_ID('dbo.PageDefinitions', 'U') IS NOT NULL
BEGIN
  UPDATE dbo.PageDefinitions
  SET IsActive = 0,
      UpdatedBy = 'migration-744',
      UpdatedAt = SYSDATETIME()
  WHERE PageKey IN (
    'crm-brokerage-rate-tiers',
    'project-type-master',
    'crm-milestone-master',
    'followup-parking-slot-master'
  )
    AND IsActive = 1;
END;
