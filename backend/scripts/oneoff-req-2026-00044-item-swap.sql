/*
  One-off: REQ-2026-00044 was raised for "Medium Coarse Sand" but the material is "Medium Sand".
  Moves the item on the request and on every document that came from it:

    Material Request line      MaterialRequestItems.ItemId / ItemName
    Purchase Order             PurchaseOrderItems (ItemId, ItemName, ItemCode, Description),
                               PurchaseOrders.POItems JSON (itemId, itemDescription), PurchaseOrders.ItemDescription
    Vehicle In/Out             VehicleInOutItems.ItemId / ItemName
    GRN                        GoodsReceiptNotes.GRNItems JSON (itemId, itemName)
    Stock                      StockLedger rows the GRN posted (ItemID, ItemName)  -> the stock moves to Medium Sand
    GRN + invoice ledger       GeneralLedgerEntry.Narration text only (amounts, heads and dates are not touched)

  The invoice (ExpenseBooking) holds no item lines, so only its ledger narration changes.

  HOW TO RUN (SSMS, on the live database):
    1. Run as is: @Apply = 0 is a dry run. It shows the chain, the checks and every row before and after,
       then ROLLS BACK. Nothing is saved.
    2. Read the output. If it is right, set @Apply = 1 and run again; it COMMITS.
  It stops without changing anything if an item name doesn't match exactly one item, or if a PO in the chain also
  carries Medium Coarse Sand for some other request (that line must not move).
*/
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @Apply   BIT           = 0;                     -- 0 = dry run (rollback), 1 = save
DECLARE @MRDocNo NVARCHAR(50)  = N'REQ-2026-00044';
DECLARE @OldName NVARCHAR(200) = N'Medium Coarse Sand';
DECLARE @NewName NVARCHAR(200) = N'Medium Sand';

------------------------------------------------------------------------------------------------------------------
-- The two items
------------------------------------------------------------------------------------------------------------------
-- If a name matches more than one item, put the right M_Id values here instead.
DECLARE @OldId NVARCHAR(100) = NULL, @NewId NVARCHAR(100) = NULL, @NewCode NVARCHAR(100), @n INT;

IF @OldId IS NULL
BEGIN
  SELECT @n = COUNT(*) FROM dbo.Item_Master_Group WHERE LTRIM(RTRIM(M_Name)) = @OldName;
  IF @n <> 1 BEGIN RAISERROR('"%s" matches %d items (needs exactly 1; or set @OldId). Nothing changed.', 16, 1, @OldName, @n); RETURN; END;
  SELECT @OldId = CAST(M_Id AS NVARCHAR(100)) FROM dbo.Item_Master_Group WHERE LTRIM(RTRIM(M_Name)) = @OldName;
END;
IF @NewId IS NULL
BEGIN
  SELECT @n = COUNT(*) FROM dbo.Item_Master_Group WHERE LTRIM(RTRIM(M_Name)) = @NewName;
  IF @n <> 1 BEGIN RAISERROR('"%s" matches %d items (needs exactly 1; or set @NewId). Nothing changed.', 16, 1, @NewName, @n); RETURN; END;
  SELECT @NewId = CAST(M_Id AS NVARCHAR(100)) FROM dbo.Item_Master_Group WHERE LTRIM(RTRIM(M_Name)) = @NewName;
END;
SELECT @NewName = M_Name, @NewCode = M_code FROM dbo.Item_Master_Group WHERE CAST(M_Id AS NVARCHAR(100)) = @NewId;
SELECT @OldName = M_Name FROM dbo.Item_Master_Group WHERE CAST(M_Id AS NVARCHAR(100)) = @OldId;
IF @OldId = @NewId BEGIN RAISERROR('Old and new item are the same. Nothing changed.', 16, 1); RETURN; END;

-- Side by side: a different UOM, HSN, GST or GL head changes what the documents mean, not just the name.
SELECT 'ITEMS' AS [check], M_Name, M_Id, M_Type, M_UOM, M_HSN, M_IGST, M_GLHeadId, M_code, M_IsActive
FROM dbo.Item_Master_Group WHERE CAST(M_Id AS NVARCHAR(100)) IN (@OldId, @NewId);

------------------------------------------------------------------------------------------------------------------
-- The chain
------------------------------------------------------------------------------------------------------------------
DECLARE @MRId INT = (SELECT MRId FROM dbo.MaterialRequests WHERE DocNo = @MRDocNo);
IF @MRId IS NULL BEGIN RAISERROR('%s not found. Nothing changed.', 16, 1, @MRDocNo); RETURN; END;

DECLARE @MRItems TABLE (MRItemId INT PRIMARY KEY);
INSERT @MRItems SELECT MRItemId FROM dbo.MaterialRequestItems WHERE MRId = @MRId AND ItemId = @OldId;
IF NOT EXISTS (SELECT 1 FROM @MRItems) BEGIN RAISERROR('%s has no "%s" line. Nothing changed.', 16, 1, @MRDocNo, @OldName); RETURN; END;

DECLARE @POs TABLE (POID INT PRIMARY KEY);
INSERT @POs
SELECT DISTINCT p FROM (
  SELECT PurchaseOrderID AS p FROM dbo.PurchaseOrders WHERE SourceMRId = @MRId
  UNION SELECT PurchaseOrderID FROM dbo.PurchaseOrderItems WHERE MRItemId IN (SELECT MRItemId FROM @MRItems)
  UNION SELECT poi.PurchaseOrderID FROM dbo.PurchaseOrderItemMRLinks l
        JOIN dbo.PurchaseOrderItems poi ON poi.Id = l.PurchaseOrderItemId
        WHERE l.MRItemId IN (SELECT MRItemId FROM @MRItems)
) x;

DECLARE @VEHs TABLE (VID INT PRIMARY KEY);
INSERT @VEHs SELECT VehicleInOutID FROM dbo.VehicleInOut WHERE POID IN (SELECT POID FROM @POs);

DECLARE @GRNs TABLE (GRNID INT PRIMARY KEY);
INSERT @GRNs SELECT GRNID FROM dbo.GoodsReceiptNotes
WHERE (POID IN (SELECT POID FROM @POs) OR VehicleInOutID IN (SELECT VID FROM @VEHs))
  AND EXISTS (SELECT 1 FROM OPENJSON(GRNItems) j WHERE JSON_VALUE(j.value, '$.itemId') = @OldId);

DECLARE @INVs TABLE (EId INT PRIMARY KEY);
INSERT @INVs SELECT EId FROM dbo.ExpenseBooking eb
WHERE (eb.ESourceType = 'GRN' AND eb.ESourceId IN (SELECT GRNID FROM @GRNs))
   OR (eb.ELinkedGrnIds IS NOT NULL AND EXISTS (
         SELECT 1 FROM OPENJSON(eb.ELinkedGrnIds) WHERE TRY_CAST(value AS INT) IN (SELECT GRNID FROM @GRNs)));

SELECT 'CHAIN' AS [check], 'Request' AS doc, DocNo FROM dbo.MaterialRequests WHERE MRId = @MRId
UNION ALL SELECT 'CHAIN', 'Purchase Order', DocNo FROM dbo.PurchaseOrders WHERE PurchaseOrderID IN (SELECT POID FROM @POs)
UNION ALL SELECT 'CHAIN', 'Vehicle In/Out', DocNo FROM dbo.VehicleInOut WHERE VehicleInOutID IN (SELECT VID FROM @VEHs)
UNION ALL SELECT 'CHAIN', 'GRN', DocNo FROM dbo.GoodsReceiptNotes WHERE GRNID IN (SELECT GRNID FROM @GRNs)
UNION ALL SELECT 'CHAIN', 'Invoice', EDocNo FROM dbo.ExpenseBooking WHERE EId IN (SELECT EId FROM @INVs);

-- Guard: a PO line for Medium Coarse Sand that belongs to another request must stay as it is.
IF EXISTS (SELECT 1 FROM dbo.PurchaseOrderItems
           WHERE PurchaseOrderID IN (SELECT POID FROM @POs) AND ItemId = @OldId
             AND (MRItemId IS NULL OR MRItemId NOT IN (SELECT MRItemId FROM @MRItems)))
BEGIN
  SELECT 'BLOCKED' AS [check], PurchaseOrderID, Id, ItemName, Quantity, MRItemId FROM dbo.PurchaseOrderItems
  WHERE PurchaseOrderID IN (SELECT POID FROM @POs) AND ItemId = @OldId
    AND (MRItemId IS NULL OR MRItemId NOT IN (SELECT MRItemId FROM @MRItems));
  RAISERROR('A PO in the chain also has "%s" for another request (listed above). Nothing changed; fix by hand.', 16, 1, @OldName);
  RETURN;
END;

-- Heads-up: stock of Medium Coarse Sand already issued out of these godowns stays on Medium Coarse Sand.
SELECT 'ISSUED-OLD-ITEM' AS [check], sl.DocNo, sl.RefType, sl.Qty, sl.UOM, sl.GodownID, sl.EntryDate
FROM dbo.StockLedger sl
WHERE sl.ItemID = @OldId AND sl.Type = 'OUT'
  AND sl.GodownID IN (SELECT GodownID FROM dbo.StockLedger WHERE RefType = 'GRN' AND RefID IN (SELECT GRNID FROM @GRNs) AND ItemID = @OldId);

------------------------------------------------------------------------------------------------------------------
-- Change
------------------------------------------------------------------------------------------------------------------
DECLARE @Changes TABLE ([changed] NVARCHAR(50), id INT, [before] NVARCHAR(MAX), [after] NVARCHAR(MAX));

BEGIN TRAN;

-- Request
UPDATE dbo.MaterialRequestItems SET ItemId = @NewId, ItemName = @NewName
OUTPUT 'MR line', inserted.MRItemId, deleted.ItemName, inserted.ItemName INTO @Changes
WHERE MRItemId IN (SELECT MRItemId FROM @MRItems);

-- PO lines
UPDATE dbo.PurchaseOrderItems
SET ItemId = @NewId, ItemName = @NewName, ItemCode = ISNULL(@NewCode, ItemCode),
    Description = CASE WHEN Description = @OldName THEN @NewName ELSE Description END, UpdatedAt = SYSUTCDATETIME()
OUTPUT 'PO line', inserted.Id, deleted.ItemName, inserted.ItemName INTO @Changes
WHERE PurchaseOrderID IN (SELECT POID FROM @POs) AND ItemId = @OldId;

-- PO JSON + summary text
DECLARE @id INT, @k NVARCHAR(10);
DECLARE c CURSOR LOCAL FAST_FORWARD FOR
  SELECT po.PurchaseOrderID, j.[key] FROM dbo.PurchaseOrders po CROSS APPLY OPENJSON(po.POItems) j
  WHERE po.PurchaseOrderID IN (SELECT POID FROM @POs) AND JSON_VALUE(j.value, '$.itemId') = @OldId;
OPEN c; FETCH NEXT FROM c INTO @id, @k;
WHILE @@FETCH_STATUS = 0
BEGIN
  UPDATE dbo.PurchaseOrders
  SET POItems = JSON_MODIFY(JSON_MODIFY(POItems, '$[' + @k + '].itemId', @NewId), '$[' + @k + '].itemDescription', @NewName)
  WHERE PurchaseOrderID = @id;
  FETCH NEXT FROM c INTO @id, @k;
END;
CLOSE c; DEALLOCATE c;

UPDATE dbo.PurchaseOrders SET ItemDescription = REPLACE(ItemDescription, @OldName, @NewName)
OUTPUT 'PO summary', inserted.PurchaseOrderID, deleted.ItemDescription, inserted.ItemDescription INTO @Changes
WHERE PurchaseOrderID IN (SELECT POID FROM @POs) AND ItemDescription LIKE '%' + @OldName + '%';

-- Vehicle In/Out
UPDATE dbo.VehicleInOutItems SET ItemId = @NewId, ItemName = @NewName, UpdatedAt = SYSUTCDATETIME()
OUTPUT 'Vehicle line', inserted.VehicleInOutItemID, deleted.ItemName, inserted.ItemName INTO @Changes
WHERE VehicleInOutID IN (SELECT VID FROM @VEHs) AND ItemId = @OldId;

-- GRN JSON
DECLARE g CURSOR LOCAL FAST_FORWARD FOR
  SELECT gr.GRNID, j.[key] FROM dbo.GoodsReceiptNotes gr CROSS APPLY OPENJSON(gr.GRNItems) j
  WHERE gr.GRNID IN (SELECT GRNID FROM @GRNs) AND JSON_VALUE(j.value, '$.itemId') = @OldId;
OPEN g; FETCH NEXT FROM g INTO @id, @k;
WHILE @@FETCH_STATUS = 0
BEGIN
  UPDATE dbo.GoodsReceiptNotes
  SET GRNItems = JSON_MODIFY(JSON_MODIFY(GRNItems, '$[' + @k + '].itemId', @NewId), '$[' + @k + '].itemName', @NewName)
  WHERE GRNID = @id;
  FETCH NEXT FROM g INTO @id, @k;
END;
CLOSE g; DEALLOCATE g;

-- Stock the GRN brought in
UPDATE dbo.StockLedger SET ItemID = @NewId, ItemName = @NewName
OUTPUT 'Stock', inserted.StockID, deleted.ItemName, inserted.ItemName INTO @Changes
WHERE RefType = 'GRN' AND RefID IN (SELECT GRNID FROM @GRNs) AND ItemID = @OldId;

-- Ledger narrations (text only)
UPDATE dbo.GeneralLedgerEntry SET Narration = REPLACE(Narration, @OldName, @NewName)
OUTPUT 'GL narration', inserted.EntryId, deleted.Narration, inserted.Narration INTO @Changes
WHERE Narration LIKE '%' + @OldName + '%'
  AND (   (SourceType IN ('GRN', 'GRNPosting') AND SourceId IN (SELECT GRNID FROM @GRNs))
       OR (SourceType IN ('ExpenseBooking', 'InvoicePosting') AND SourceId IN (SELECT EId FROM @INVs)));

SELECT 'CHANGED' AS [check], * FROM @Changes;
SELECT 'PO JSON' AS [check], PurchaseOrderID, POItems FROM dbo.PurchaseOrders WHERE PurchaseOrderID IN (SELECT POID FROM @POs);
SELECT 'GRN JSON' AS [check], DocNo, GRNItems FROM dbo.GoodsReceiptNotes WHERE GRNID IN (SELECT GRNID FROM @GRNs);

-- After: nothing in the chain should still carry the old item.
SELECT 'LEFT-ON-OLD-ITEM' AS [check], 'MR' AS doc, COUNT(*) AS n FROM dbo.MaterialRequestItems WHERE MRId = @MRId AND ItemId = @OldId
UNION ALL SELECT 'LEFT-ON-OLD-ITEM', 'PO JSON', COUNT(*) FROM dbo.PurchaseOrders po CROSS APPLY OPENJSON(po.POItems) j
          WHERE po.PurchaseOrderID IN (SELECT POID FROM @POs) AND JSON_VALUE(j.value, '$.itemId') = @OldId
UNION ALL SELECT 'LEFT-ON-OLD-ITEM', 'GRN JSON', COUNT(*) FROM dbo.GoodsReceiptNotes gr CROSS APPLY OPENJSON(gr.GRNItems) j
          WHERE gr.GRNID IN (SELECT GRNID FROM @GRNs) AND JSON_VALUE(j.value, '$.itemId') = @OldId
UNION ALL SELECT 'LEFT-ON-OLD-ITEM', 'Stock', COUNT(*) FROM dbo.StockLedger
          WHERE RefType = 'GRN' AND RefID IN (SELECT GRNID FROM @GRNs) AND ItemID = @OldId;

IF @Apply = 1 BEGIN COMMIT; PRINT 'Saved.'; END
ELSE BEGIN ROLLBACK; PRINT 'Dry run: rolled back, nothing saved. Set @Apply = 1 to save.'; END;
