-- ============================================================
-- Migration: 786-quotation-prices-entered-by.sql
--
-- Quotation prices entered by staff for a supplier who replied outside the Supplier Portal (WhatsApp, phone, mail).
-- They go into the same dbo.QuotationSupplierPrices rows a portal submission writes, so the L1 chart, the award and
-- the PO prefill read them unchanged. EnteredBy names who typed them in; NULL means the supplier submitted through
-- the portal (a later portal submission clears it).
-- Safe to run again.
-- ============================================================

SET NOCOUNT ON;
GO

IF COL_LENGTH('dbo.QuotationSupplierPrices', 'EnteredBy') IS NULL
  ALTER TABLE dbo.QuotationSupplierPrices ADD EnteredBy NVARCHAR(200) NULL;
GO

PRINT 'Migration 786: QuotationSupplierPrices.EnteredBy.';
