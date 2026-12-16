-- Migration 760: Script Console reset (decided 2026-12-15).
-- The 256-bit vault key is gone: being signed in as a super admin opens the console, and nobody else gets in
-- (routes/scriptConsole.js checks the role on every call). Saved scripts and run history were encrypted with the old
-- key and can no longer be read, so they are deleted, and the key's table is dropped. New rows are encrypted with a key
-- the server derives itself (services/scriptVault.js). Safe to run more than once.

IF OBJECT_ID('dbo.ScriptLibrary', 'U') IS NOT NULL
  DELETE FROM dbo.ScriptLibrary;

IF OBJECT_ID('dbo.ScriptRunLog', 'U') IS NOT NULL
  DELETE FROM dbo.ScriptRunLog;

IF OBJECT_ID('dbo.ScriptConsoleKey', 'U') IS NOT NULL
  DROP TABLE dbo.ScriptConsoleKey;
