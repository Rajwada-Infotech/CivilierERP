-- 739-supplier-items-backfill-from-procurement.sql
-- Seed dbo.SupplierItems from existing historical procurement links:
--   1. Non-rejected/cancelled/deleted Purchase Orders (PurchaseOrders + PurchaseOrderItems)
--   2. Supplier Portal rate cards (SupplierItemRates, Rate > 0)
--   3. Quotation supplier responses (QuotationSupplierPrices + QuotationItems, Rate > 0)
-- Excludes internal inter-company project heads (PRJ-%-SUPP) and Landlords,
-- and never modifies Item_Master_Group.default_supplier_id.

IF OBJECT_ID('dbo.SupplierItems', 'U') IS NOT NULL
   AND OBJECT_ID('dbo.Item_Master_Group', 'U') IS NOT NULL
   AND OBJECT_ID('dbo.AccountHeadMaster', 'U') IS NOT NULL
BEGIN
    -- 1. Purchase Orders + PurchaseOrderItems
    IF OBJECT_ID('dbo.PurchaseOrders', 'U') IS NOT NULL
       AND OBJECT_ID('dbo.PurchaseOrderItems', 'U') IS NOT NULL
    BEGIN
        INSERT INTO dbo.SupplierItems (SupplierLHeadId, ItemId, CreatedBy)
        SELECT DISTINCT
            po.SupplierID,
            im.M_Id,
            'migration-739-po'
        FROM dbo.PurchaseOrders po
        JOIN dbo.PurchaseOrderItems poi
          ON poi.PurchaseOrderID = po.PurchaseOrderID
        JOIN dbo.AccountHeadMaster supp
          ON supp.LHeadId = po.SupplierID
        JOIN dbo.Item_Master_Group im
          ON CONVERT(NVARCHAR(50), im.M_Id) = LTRIM(RTRIM(CONVERT(NVARCHAR(100), poi.ItemId)))
        WHERE ISNULL(po.Status, '') NOT IN ('Rejected', 'Cancelled', 'Deleted')
          AND ISNULL(po.POType, '') <> 'StockTransfer'
          AND RTRIM(supp.LHeadType) IN ('S', 'V')
          AND ISNULL(supp.LHeadCode, '') NOT LIKE 'PRJ-%-SUPP'
          AND ISNULL(supp.LHeadCategory, '') <> 'Landlord'
          AND (im.Parent_Id IS NOT NULL OR im.M_IdentityCode = 1)
          AND NOT EXISTS (
              SELECT 1
              FROM dbo.SupplierItems si
              WHERE si.SupplierLHeadId = po.SupplierID
                AND si.ItemId = im.M_Id
          );
    END;

    -- 2. Supplier Portal Rate Cards (if populated)
    IF OBJECT_ID('dbo.SupplierItemRates', 'U') IS NOT NULL
    BEGIN
        INSERT INTO dbo.SupplierItems (SupplierLHeadId, ItemId, CreatedBy)
        SELECT DISTINCT
            sir.SupplierLHeadId,
            im.M_Id,
            'migration-739-rate'
        FROM dbo.SupplierItemRates sir
        JOIN dbo.AccountHeadMaster supp
          ON supp.LHeadId = sir.SupplierLHeadId
        JOIN dbo.Item_Master_Group im
          ON CONVERT(NVARCHAR(50), im.M_Id) = LTRIM(RTRIM(sir.ItemId))
        WHERE sir.Rate > 0
          AND RTRIM(supp.LHeadType) IN ('S', 'V')
          AND ISNULL(supp.LHeadCode, '') NOT LIKE 'PRJ-%-SUPP'
          AND ISNULL(supp.LHeadCategory, '') <> 'Landlord'
          AND (im.Parent_Id IS NOT NULL OR im.M_IdentityCode = 1)
          AND NOT EXISTS (
              SELECT 1
              FROM dbo.SupplierItems si
              WHERE si.SupplierLHeadId = sir.SupplierLHeadId
                AND si.ItemId = im.M_Id
          );
    END;

    -- 3. Quotation Supplier Prices (if populated)
    IF OBJECT_ID('dbo.QuotationSupplierPrices', 'U') IS NOT NULL
       AND OBJECT_ID('dbo.QuotationItems', 'U') IS NOT NULL
    BEGIN
        INSERT INTO dbo.SupplierItems (SupplierLHeadId, ItemId, CreatedBy)
        SELECT DISTINCT
            qsp.SupplierLHeadId,
            im.M_Id,
            'migration-739-qt'
        FROM dbo.QuotationSupplierPrices qsp
        JOIN dbo.QuotationItems qi
          ON qi.QuotationItemId = qsp.QuotationItemId
        JOIN dbo.AccountHeadMaster supp
          ON supp.LHeadId = qsp.SupplierLHeadId
        JOIN dbo.Item_Master_Group im
          ON CONVERT(NVARCHAR(50), im.M_Id) = LTRIM(RTRIM(qi.ItemId))
        WHERE qsp.Rate > 0
          AND RTRIM(supp.LHeadType) IN ('S', 'V')
          AND ISNULL(supp.LHeadCode, '') NOT LIKE 'PRJ-%-SUPP'
          AND ISNULL(supp.LHeadCategory, '') <> 'Landlord'
          AND (im.Parent_Id IS NOT NULL OR im.M_IdentityCode = 1)
          AND NOT EXISTS (
              SELECT 1
              FROM dbo.SupplierItems si
              WHERE si.SupplierLHeadId = qsp.SupplierLHeadId
                AND si.ItemId = im.M_Id
          );
    END;

    PRINT 'Backfilled dbo.SupplierItems from procurement history.';
END
ELSE
    PRINT 'Skipped procurement backfill (required tables missing).';
GO
