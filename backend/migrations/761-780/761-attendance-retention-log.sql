-- Migration 761: log of the daily attendance data clean-up (3 years records, 1 year requests, 90 days GPS / face) (services/attendanceRetention.js): when it ran, how long it
-- took, how many rows it deleted from each table, and any failure. Counts only — no personal data.
IF OBJECT_ID('dbo.AttendanceRetentionLog', 'U') IS NULL
  CREATE TABLE dbo.AttendanceRetentionLog (
    RunId      INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_AttendanceRetentionLog PRIMARY KEY,
    StartedAt  DATETIME2(0) NOT NULL,   -- UTC
    FinishedAt DATETIME2(0) NULL,       -- UTC
    DurationMs INT NULL,
    Ok         BIT NOT NULL CONSTRAINT DF_AttendanceRetentionLog_Ok DEFAULT 0,
    Deleted    NVARCHAR(MAX) NULL,      -- JSON: { table: rows deleted }
    Error      NVARCHAR(2000) NULL
  );
GO
PRINT '761-attendance-retention-log applied successfully.';
GO
