-- Migration: 806-followup-recurring-followup-photo.sql
-- Progress saved on a repeating task's period can carry a live photo too (optional; completing the period still needs
-- one). Idempotent.
IF COL_LENGTH(N'dbo.FollowUpRecurringFollowUp', N'Photo') IS NULL
  ALTER TABLE dbo.FollowUpRecurringFollowUp ADD Photo NVARCHAR(MAX) NULL;
GO
PRINT 'Migration 806: saved progress can carry a live photo.';
