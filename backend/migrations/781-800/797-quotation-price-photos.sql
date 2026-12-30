-- ============================================================
-- Migration: 797-quotation-price-photos.sql
--
-- Photos of an item as a supplier sent them (WhatsApp, mail), attached per item when staff enter that supplier's
-- prices on a quotation. Kept in the database like the other attachments here.
-- Safe to run again.
-- ============================================================

SET NOCOUNT ON;
GO

IF OBJECT_ID(N'dbo.QuotationPricePhoto', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.QuotationPricePhoto (
    Id              INT IDENTITY(1,1) PRIMARY KEY,
    QuotationId     INT            NOT NULL,
    SupplierLHeadId INT            NOT NULL,
    QuotationItemId INT            NOT NULL,
    FileName        NVARCHAR(260)  NOT NULL,
    MimeType        NVARCHAR(100)  NOT NULL,
    SizeBytes       INT            NOT NULL,
    FileData        VARBINARY(MAX) NOT NULL,
    UploadedBy      NVARCHAR(200)  NULL,
    UploadedAt      DATETIME2(3)   NOT NULL CONSTRAINT DF_QuotationPricePhoto_UploadedAt DEFAULT SYSDATETIME()
  );
  CREATE INDEX IX_QuotationPricePhoto_Quotation ON dbo.QuotationPricePhoto (QuotationId, SupplierLHeadId, QuotationItemId);
END
GO

PRINT 'Migration 797: QuotationPricePhoto.';
