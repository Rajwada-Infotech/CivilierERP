-- 745-crm-reminder-friendly-notes.sql
-- Replace developer migration references in default seeded CrmReminderRule.Notes with clear, customer/CRM-friendly descriptions.
IF OBJECT_ID('dbo.CrmReminderRule', 'U') IS NOT NULL
BEGIN
  UPDATE dbo.CrmReminderRule
  SET Notes = N'Reminds the assigned salesperson daily starting 1 day after any payment milestone passes its due date.',
      UpdatedAt = SYSDATETIME()
  WHERE Situation = N'instalmentDue'
    AND (Notes LIKE N'%migration%' OR Notes LIKE N'%CRM SLA check%');

  UPDATE dbo.CrmReminderRule
  SET Notes = N'Sends a daily reminder starting 7 days after the booking date while the first booking payment remains unpaid.',
      UpdatedAt = SYSDATETIME()
  WHERE Situation = N'bookingPayment'
    AND (Notes LIKE N'%migration%' OR Notes LIKE N'Starting rule (%');
END
GO
