-- 747-crm-reminder-recipients-and-channels.sql
-- Enables multi-channel delivery (Bell, Email, SMS, WhatsApp) for staff/role/user recipients
-- and dynamic record-connected contacts (BookingOwner, LegalExecutive, TicketAssignee, TeamLead, ChannelPartner).

IF OBJECT_ID('dbo.CrmReminderRule', 'U') IS NOT NULL
BEGIN
  IF COL_LENGTH('dbo.CrmReminderRule', 'ConnectedRolesJson') IS NULL
    ALTER TABLE dbo.CrmReminderRule ADD ConnectedRolesJson NVARCHAR(MAX) NULL;
END
GO

IF OBJECT_ID('dbo.CrmReminderRule', 'U') IS NOT NULL
BEGIN
  UPDATE dbo.CrmReminderRule
  SET ConnectedRolesJson = CASE WHEN NotifyBookingOwner = 1 THEN N'["BookingOwner"]' ELSE N'[]' END
  WHERE ConnectedRolesJson IS NULL;
END
GO

IF OBJECT_ID('dbo.CrmReminderConfig', 'U') IS NOT NULL
BEGIN
  MERGE dbo.CrmReminderConfig AS target
  USING (VALUES
    (
      N'channels',
      N'{"Staff":["Bell","Email","SMS","WhatsApp"],"Customer":["App","Portal","SMS","WhatsApp","Email"]}'
    ),
    (
      N'connectedContacts',
      N'[{"key":"BookingOwner","label":"Assigned Salesperson","description":"Salesperson assigned on the booking"},{"key":"LegalExecutive","label":"Legal Executive","description":"Legal executive assigned on the agreement or sale deed"},{"key":"TicketAssignee","label":"Service Ticket Assignee","description":"User assigned to handle the customer service ticket"},{"key":"TeamLead","label":"Sales Team Lead","description":"Team lead linked from the originating lead"},{"key":"ChannelPartner","label":"Channel Partner","description":"Channel partner or broker linked to the booking application"}]'
    )
  ) AS src (ConfigKey, ConfigJson)
  ON target.ConfigKey = src.ConfigKey
  WHEN MATCHED THEN UPDATE SET ConfigJson = src.ConfigJson, UpdatedAt = SYSDATETIME()
  WHEN NOT MATCHED THEN INSERT (ConfigKey, ConfigJson) VALUES (src.ConfigKey, src.ConfigJson);
END
GO
