-- Migration 767: tracking gaps (missing location periods) — configurable reasons and a restart-safe watch.
--   AttendanceGapReason          the reasons an employee can give for a trip outside / a tracking gap, each with a
--                                category: Work (added to working time) or Snap (taken off working time). HR edits it in
--                                Setup > Snap Types. A reason not on the list is never counted as work.
--   EmployeeAttendance.TrackingPlatform   android / ios, saved from the app's location sends, so the server can find a
--                                silent phone from the database after a restart (iPhones only report when moving).

IF OBJECT_ID('dbo.AttendanceGapReason', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.AttendanceGapReason (
    ReasonId   INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    Reason     NVARCHAR(80)  NOT NULL,
    Category   NVARCHAR(10)  NOT NULL,
    IsActive   BIT           NOT NULL CONSTRAINT DF_AttendanceGapReason_IsActive DEFAULT 1,
    SortOrder  INT           NOT NULL CONSTRAINT DF_AttendanceGapReason_Sort DEFAULT 0,
    UpdatedBy  INT           NULL,
    UpdatedAt  DATETIME2(0)  NULL,
    CONSTRAINT UQ_AttendanceGapReason_Reason UNIQUE (Reason),
    CONSTRAINT CK_AttendanceGapReason_Category CHECK (Category IN (N'Work', N'Snap'))
  );
  -- Reference list (the reasons the app already offered).
  INSERT INTO dbo.AttendanceGapReason (Reason, Category, SortOrder) VALUES
    (N'Site visit', N'Work', 1),
    (N'Client / vendor meeting', N'Work', 2),
    (N'Bank / government office work', N'Work', 3),
    (N'Material purchase', N'Work', 4),
    (N'Official work', N'Work', 5),
    (N'Lunch / tea outside', N'Snap', 6),
    (N'Personal work', N'Snap', 7);
END
GO

IF COL_LENGTH('dbo.EmployeeAttendance', 'TrackingPlatform') IS NULL
  ALTER TABLE dbo.EmployeeAttendance ADD TrackingPlatform NVARCHAR(10) NULL;
GO

PRINT '767-attendance-gap-reasons applied successfully.';
GO
