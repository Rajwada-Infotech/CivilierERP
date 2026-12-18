-- Migration 776: quick sign-in on the Employee Portal App. After a normal sign-in the employee can turn on
-- "Quick sign-in": the phone gets a random secret (only its SHA-256 hash is stored here), kept in the phone's secure
-- storage and unlocked with a PIN or fingerprint on the phone. Signing in with it gives a normal session.
-- Valid 90 days; up to 3 phones per employee; revoked on sign-out, by the employee, or when the password changes.

IF OBJECT_ID('dbo.UserDeviceLogin', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.UserDeviceLogin (
    DeviceLoginId INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    UserId        INT            NOT NULL,
    EmployeeId    INT            NOT NULL,
    SecretHash    CHAR(64)       NOT NULL,
    DeviceName    NVARCHAR(100)  NULL,
    Platform      NVARCHAR(20)   NULL,
    CreatedAt     DATETIME2(0)   NOT NULL CONSTRAINT DF_UserDeviceLogin_At DEFAULT SYSUTCDATETIME(),
    LastUsedAt    DATETIME2(0)   NULL,
    ExpiresAt     DATETIME2(0)   NOT NULL,
    RevokedAt     DATETIME2(0)   NULL
  );
  CREATE INDEX IX_UserDeviceLogin_User ON dbo.UserDeviceLogin (UserId, RevokedAt);
END
GO

PRINT '776-device-login applied successfully.';
GO
