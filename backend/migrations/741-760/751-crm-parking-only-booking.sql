-- Migration 751: Support Parking-only CRM Applications and Bookings (no Unit or Plot required).
-- Adds IsParkingOnly flag on dbo.CrmApplication and dbo.CrmBooking so standalone
-- parking sales can flow through the standard Application -> Submit -> Booking ->
-- Approval -> Payment Schedule pipeline.

IF COL_LENGTH('dbo.CrmApplication', 'IsParkingOnly') IS NULL
BEGIN
  ALTER TABLE dbo.CrmApplication
    ADD IsParkingOnly BIT NOT NULL
      CONSTRAINT DF_CrmApplication_IsParkingOnly DEFAULT (0);
END
GO

IF COL_LENGTH('dbo.CrmBooking', 'IsParkingOnly') IS NULL
BEGIN
  ALTER TABLE dbo.CrmBooking
    ADD IsParkingOnly BIT NOT NULL
      CONSTRAINT DF_CrmBooking_IsParkingOnly DEFAULT (0);
END
GO

PRINT '751-crm-parking-only-booking applied successfully.';
GO
