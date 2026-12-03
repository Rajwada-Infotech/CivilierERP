-- 737-supplier-items.sql
-- Many-to-many mapping between Suppliers/Vendors (dbo.AccountHeadMaster.LHeadId)
-- and Items (dbo.Item_Master_Group.M_Id) so admins can tag which items each
-- supplier supplies directly from Supplier Master.

IF OBJECT_ID('dbo.SupplierItems', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.SupplierItems (
        SupplierItemId  INT IDENTITY(1,1) PRIMARY KEY,
        SupplierLHeadId INT              NOT NULL,
        ItemId          UNIQUEIDENTIFIER NOT NULL,
        CreatedBy       NVARCHAR(100)    NULL,
        CreatedAt       DATETIME2        NOT NULL DEFAULT SYSDATETIME(),
        CONSTRAINT UQ_SupplierItems UNIQUE (SupplierLHeadId, ItemId)
    );

    CREATE INDEX IX_SupplierItems_SupplierLHeadId ON dbo.SupplierItems(SupplierLHeadId);
    CREATE INDEX IX_SupplierItems_ItemId          ON dbo.SupplierItems(ItemId);

    PRINT 'Created dbo.SupplierItems.';
END
ELSE
    PRINT 'dbo.SupplierItems already exists.';
GO
