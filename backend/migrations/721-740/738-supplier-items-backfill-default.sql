-- 738-supplier-items-backfill-default.sql
-- Seed dbo.SupplierItems from existing Item_Master_Group.default_supplier_id
-- links so Item Master and Supplier Master start fully synced on both ends.

IF OBJECT_ID('dbo.SupplierItems', 'U') IS NOT NULL
   AND COL_LENGTH('dbo.Item_Master_Group', 'default_supplier_id') IS NOT NULL
BEGIN
    INSERT INTO dbo.SupplierItems (SupplierLHeadId, ItemId, CreatedBy)
    SELECT item.default_supplier_id, item.M_Id, 'migration-738'
    FROM dbo.Item_Master_Group item
    JOIN dbo.AccountHeadMaster supp ON supp.LHeadId = item.default_supplier_id
    WHERE item.default_supplier_id IS NOT NULL
      AND (item.Parent_Id IS NOT NULL OR item.M_IdentityCode = 1)
      AND NOT EXISTS (
          SELECT 1
          FROM dbo.SupplierItems si
          WHERE si.SupplierLHeadId = item.default_supplier_id
            AND si.ItemId = item.M_Id
      );

    PRINT 'Backfilled dbo.SupplierItems from Item_Master_Group.default_supplier_id.';
END
ELSE
    PRINT 'Skipped dbo.SupplierItems backfill (table or column missing).';
GO
