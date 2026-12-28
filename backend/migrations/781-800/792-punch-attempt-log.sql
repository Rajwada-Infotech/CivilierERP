-- Migration 792: punch attempt log for HR.
-- EmployeeFaceVerification already keeps the outcome of every punch check (accepted or refused, distance, accuracy). This
-- adds where the phone said it was, the office it was measured against, the phone, and HR's review. Rows made before stay
-- as they are. Kept 90 days, like the other GPS data (services/attendanceRetention.js).

IF COL_LENGTH('dbo.EmployeeFaceVerification', 'Code') IS NULL
  ALTER TABLE dbo.EmployeeFaceVerification ADD
    Code            NVARCHAR(20)  NULL,   -- OK | WEAK_GPS | UNSURE | OUTSIDE | NO_OFFICE | STALE | GPS_OFF | PERMISSION | PRECISE_OFF | TIMEOUT | FACE | EXPIRED | RULE
    Latitude        DECIMAL(9, 6) NULL,
    Longitude       DECIMAL(9, 6) NULL,
    OfficeLatitude  DECIMAL(9, 6) NULL,   -- as it was then: a pin moved later doesn't change the log
    OfficeLongitude DECIMAL(9, 6) NULL,
    OfficeRadiusM   INT           NULL,
    LocationAt      DATETIME2(0)  NULL,   -- when the phone took the reading (its own clock)
    Readings        TINYINT       NULL,   -- how many GPS readings it took
    Platform        NVARCHAR(40)  NULL,
    AppVersion      NVARCHAR(40)  NULL,
    ReviewedAt      DATETIME2(0)  NULL,
    ReviewedByName  NVARCHAR(150) NULL,
    ReviewNote      NVARCHAR(500) NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_EmployeeFaceVerification_CreatedAt' AND object_id = OBJECT_ID('dbo.EmployeeFaceVerification'))
  CREATE INDEX IX_EmployeeFaceVerification_CreatedAt ON dbo.EmployeeFaceVerification (CreatedAt DESC) INCLUDE (EmployeeId, Purpose, Result);
GO

PRINT '792-punch-attempt-log applied successfully.';
GO
