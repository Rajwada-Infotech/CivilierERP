-- Migration: 798-engineering-checking-progress-label.sql
-- The Checking page now sits on its own in the Engineering menu as "Progress"; its page right is labelled to match.
-- Idempotent.
UPDATE dbo.PageDefinitions SET Label = 'Progress' WHERE PageKey = 'engineering-checking' AND Label = 'Checking';
GO
PRINT 'Migration 798: Checking page labelled Progress.';
