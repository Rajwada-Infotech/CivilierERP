-- Migration 777: the phone settings each employee's app reports (when opened, and when they change) — battery saver,
-- "Allow all the time" location, precise location, notifications, app version, phone make. Shown to the employee
-- (app / portal) and to HR (Attendance Records → Phone health), and used to name the cause of a tracking gap.

IF OBJECT_ID('dbo.EmployeeDeviceStatus', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.EmployeeDeviceStatus (
    EmployeeId          INT            NOT NULL PRIMARY KEY CONSTRAINT FK_DeviceStatus_Employee REFERENCES dbo.EmployeeMaster (EmployeeId),
    Platform            NVARCHAR(20)   NULL,
    Manufacturer        NVARCHAR(60)   NULL,
    Model               NVARCHAR(80)   NULL,
    AppVersion          NVARCHAR(40)   NULL,
    BatteryOptimized    BIT            NULL,   -- 1 = the phone may stop the app (battery saver on for it)
    BackgroundLocation  BIT            NULL,   -- 1 = "Allow all the time"
    PreciseLocation     BIT            NULL,
    Notifications       BIT            NULL,
    LocationServices    BIT            NULL,   -- phone's Location switched on
    UpdatedAt           DATETIME2(0)   NOT NULL CONSTRAINT DF_DeviceStatus_At DEFAULT SYSUTCDATETIME()
  );
END
GO

PRINT '777-employee-device-status applied successfully.';
GO
