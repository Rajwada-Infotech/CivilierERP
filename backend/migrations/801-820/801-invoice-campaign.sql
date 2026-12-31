-- 801: A Finance bill ("Other Expenses" invoice) can name the marketing campaign it is for. Campaign spend is counted
-- from these bills; the separate Marketing Invoices page is gone. dbo.SaMarketingInvoice stays as it is.
IF COL_LENGTH('dbo.ExpenseBooking', 'SaCampaignId') IS NULL
  ALTER TABLE dbo.ExpenseBooking ADD SaCampaignId INT NULL CONSTRAINT FK_ExpenseBooking_SaCampaign REFERENCES dbo.SaCampaign(Id);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_ExpenseBooking_SaCampaign' AND object_id = OBJECT_ID('dbo.ExpenseBooking'))
  CREATE INDEX IX_ExpenseBooking_SaCampaign ON dbo.ExpenseBooking(SaCampaignId) WHERE SaCampaignId IS NOT NULL;
GO
