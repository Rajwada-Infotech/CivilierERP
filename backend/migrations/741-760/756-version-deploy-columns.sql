-- Migration 756: dbo.Version records which deploy wrote each row, so scripts/bumpVersion.js can add one row
-- per deploy (app version every time, DB version only when that deploy applied new migrations).

IF COL_LENGTH('dbo.Version', 'commit_sha') IS NULL
  ALTER TABLE dbo.Version ADD commit_sha NVARCHAR(40) NULL;

IF COL_LENGTH('dbo.Version', 'run_number') IS NULL
  ALTER TABLE dbo.Version ADD run_number INT NULL;

IF COL_LENGTH('dbo.Version', 'last_migration') IS NULL
  ALTER TABLE dbo.Version ADD last_migration NVARCHAR(255) NULL;
