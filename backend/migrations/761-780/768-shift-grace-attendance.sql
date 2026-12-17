-- Migration 768: Shift and Grace Time connected to attendance.
--   ShiftMaster.GraceId          the grace allowed on this shift (Grace Time Master) — late In / early Out within it is fine
--   EmployeeMaster.ShiftId       the employee's shift (none = no late / early marking)
--   EmployeeAttendance.ShiftId / ShiftIn / ShiftOut / GraceMinutes
--                                the shift copied onto the day at Punch In, so changing a shift later never rewrites past days

IF COL_LENGTH('dbo.ShiftMaster', 'GraceId') IS NULL
  ALTER TABLE dbo.ShiftMaster ADD GraceId INT NULL
    CONSTRAINT FK_ShiftMaster_Grace REFERENCES dbo.GraceTimeMaster (GraceId);
GO

IF COL_LENGTH('dbo.EmployeeMaster', 'ShiftId') IS NULL
  ALTER TABLE dbo.EmployeeMaster ADD ShiftId INT NULL
    CONSTRAINT FK_EmployeeMaster_Shift REFERENCES dbo.ShiftMaster (ShiftId);
GO

IF COL_LENGTH('dbo.EmployeeAttendance', 'ShiftId') IS NULL
  ALTER TABLE dbo.EmployeeAttendance ADD
    ShiftId      INT          NULL,
    ShiftIn      NVARCHAR(5)  NULL,   -- "HH:MM" IST
    ShiftOut     NVARCHAR(5)  NULL,
    GraceMinutes INT          NULL;
GO

PRINT '768-shift-grace-attendance applied successfully.';
GO
