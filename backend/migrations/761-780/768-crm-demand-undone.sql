-- Migration 768: a demand undone by hand stays undone. DemandUndoneAt is set by Undo (Demands, Payment Milestones,
-- Booking) and cleared when the demand is raised again; the hourly due-date run (services/crmDemandScheduler.js) skips
-- milestones that have it.
IF COL_LENGTH('dbo.CrmPaymentMilestone', 'DemandUndoneAt') IS NULL
  ALTER TABLE dbo.CrmPaymentMilestone ADD DemandUndoneAt DATETIME2 NULL;
GO
