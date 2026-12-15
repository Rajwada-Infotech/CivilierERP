-- Migration 759: Appointment Letter. Employees who have completed 6 months since joining are listed; HR generates the
-- letter from an editable {{Placeholder}} template. Each generated letter is recorded (number, date, who).

IF OBJECT_ID('dbo.AppointmentLetterTemplate', 'U') IS NULL
  CREATE TABLE dbo.AppointmentLetterTemplate (
    TemplateId INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_AppointmentLetterTemplate PRIMARY KEY,
    Body       NVARCHAR(MAX) NOT NULL,
    UpdatedBy  INT NULL,
    UpdatedAt  DATETIME2(0) NULL
  );
GO

IF OBJECT_ID('dbo.EmployeeAppointmentLetter', 'U') IS NULL
  CREATE TABLE dbo.EmployeeAppointmentLetter (
    LetterId    INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_EmployeeAppointmentLetter PRIMARY KEY,
    EmployeeId  INT NOT NULL CONSTRAINT FK_EmployeeAppointmentLetter_Employee REFERENCES dbo.EmployeeMaster (EmployeeId),
    LetterNo    NVARCHAR(30) NOT NULL,
    LetterDate  DATE NOT NULL,
    GeneratedBy NVARCHAR(200) NULL,
    GeneratedAt DATETIME2(0) NOT NULL CONSTRAINT DF_EmployeeAppointmentLetter_At DEFAULT SYSUTCDATETIME(),
    CONSTRAINT UQ_EmployeeAppointmentLetter_Employee UNIQUE (EmployeeId),
    CONSTRAINT UQ_EmployeeAppointmentLetter_No UNIQUE (LetterNo)
  );
GO

IF EXISTS (SELECT 1 FROM dbo.PageDefinitions WHERE PageKey = N'appointment-letter')
  UPDATE dbo.PageDefinitions
    SET Label = N'Appointment Letters', Module = N'HR and Payroll', GroupName = N'HR and Payroll',
        Actions = N'view,create,edit,print,export', SortOrder = 21, IsActive = 1, UpdatedAt = SYSDATETIME()
  WHERE PageKey = N'appointment-letter';
ELSE
  INSERT INTO dbo.PageDefinitions (PageKey, Label, Module, GroupName, Actions, SortOrder, IsActive, CreatedBy, CreatedAt)
  VALUES (N'appointment-letter', N'Appointment Letters', N'HR and Payroll', N'HR and Payroll', N'view,create,edit,print,export', 21, 1, N'migration-759', SYSDATETIME());
GO

PRINT '759-appointment-letter applied successfully.';
GO
