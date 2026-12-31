-- Migration 805: a lead whose application was cancelled can be used for a new one.
--
-- UQ_CrmApplication_LeadId allowed one application per lead for ever, cancelled, expired and deleted ones included, so
-- a buyer whose booking was cancelled could not be booked again from the same lead. Now: at most one live application
-- per lead; closed ones keep their lead as history. The same rule as leadApplicationSql (constants/saStatuses.js).
-- Safe to run again.
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.CrmApplication') AND name = N'UX_CrmApplication_Lead_Live')
  CREATE UNIQUE INDEX UX_CrmApplication_Lead_Live ON dbo.CrmApplication (LeadId)
    WHERE LeadId IS NOT NULL AND IsActive = 1 AND Status <> N'Cancelled' AND Status <> N'Expired';
GO
IF EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(N'dbo.CrmApplication') AND name = N'UQ_CrmApplication_LeadId')
  DROP INDEX UQ_CrmApplication_LeadId ON dbo.CrmApplication;
GO
