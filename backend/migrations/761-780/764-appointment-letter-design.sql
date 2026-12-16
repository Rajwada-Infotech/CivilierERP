-- Migration 764: Appointment Letter design settings (letterhead style, colour, font, signatory, footer) as JSON.
IF COL_LENGTH('dbo.AppointmentLetterTemplate', 'Design') IS NULL
  ALTER TABLE dbo.AppointmentLetterTemplate ADD Design NVARCHAR(MAX) NULL;
GO
PRINT '764-appointment-letter-design applied successfully.';
GO
