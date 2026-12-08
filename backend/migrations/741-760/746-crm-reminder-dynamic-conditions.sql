-- 746-crm-reminder-dynamic-conditions.sql
-- Moves trigger conditions, default message templates, sample facts, channel metadata,
-- status metadata, and validation limits into database configuration so nothing is hardcoded
-- to 3 static code-only situations.

IF OBJECT_ID('dbo.CrmReminderSituation', 'U') IS NOT NULL
BEGIN
  IF COL_LENGTH('dbo.CrmReminderSituation', 'Category') IS NULL
    ALTER TABLE dbo.CrmReminderSituation ADD Category NVARCHAR(80) NOT NULL CONSTRAINT DF_CrmReminderSituation_Category DEFAULT N'General';
  IF COL_LENGTH('dbo.CrmReminderSituation', 'ConditionConfigJson') IS NULL
    ALTER TABLE dbo.CrmReminderSituation ADD ConditionConfigJson NVARCHAR(MAX) NULL;
  IF COL_LENGTH('dbo.CrmReminderSituation', 'DefaultTemplatesJson') IS NULL
    ALTER TABLE dbo.CrmReminderSituation ADD DefaultTemplatesJson NVARCHAR(MAX) NULL;
  IF COL_LENGTH('dbo.CrmReminderSituation', 'SampleFactsJson') IS NULL
    ALTER TABLE dbo.CrmReminderSituation ADD SampleFactsJson NVARCHAR(MAX) NULL;
  IF COL_LENGTH('dbo.CrmReminderSituation', 'IsSystem') IS NULL
    ALTER TABLE dbo.CrmReminderSituation ADD IsSystem BIT NOT NULL CONSTRAINT DF_CrmReminderSituation_IsSystem DEFAULT 0;
END
GO

IF OBJECT_ID('dbo.CrmReminderConfig', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.CrmReminderConfig (
    ConfigKey NVARCHAR(60) NOT NULL CONSTRAINT PK_CrmReminderConfig PRIMARY KEY,
    ConfigJson NVARCHAR(MAX) NOT NULL,
    UpdatedAt DATETIME2 NOT NULL CONSTRAINT DF_CrmReminderConfig_Updated DEFAULT SYSDATETIME()
  );
END
GO

MERGE dbo.CrmReminderConfig AS target
USING (VALUES
  (N'channels', N'{"Staff":["Bell"],"Customer":["App","Portal","SMS","WhatsApp","Email"]}'),
  (N'channelMeta', N'{"Bell":{"label":"Staff Bell & Push","audience":"Staff","supportsTitle":true},"App":{"label":"Customer App","audience":"Customer","supportsTitle":true},"Portal":{"label":"Customer Portal","audience":"Customer","supportsTitle":true},"SMS":{"label":"SMS","audience":"Customer","supportsTitle":false,"route":"/admin/communicator/sms-setup"},"WhatsApp":{"label":"WhatsApp","audience":"Customer","supportsTitle":false,"route":"/admin/communicator/whatsapp-setup"},"Email":{"label":"E-mail","audience":"Customer","supportsTitle":true,"route":"/admin/communicator/email-setup"}}'),
  (N'stages', N'["Remind","Escalate"]'),
  (N'limits', N'{"offset":3650,"repeat":365,"max":100,"escalate":3650}'),
  (N'statusMeta', N'{"Sent":{"label":"Sent","tone":"done"},"NotSent":{"label":"Not sent","tone":"draft"},"Failed":{"label":"Failed","tone":"stopped"},"Pending":{"label":"Sending","tone":"waiting"}}'),
  (N'sampleFacts', N'{"CustomerName":"Rajesh Sharma","BookingNo":"BKG-2026-0042","Project":"Sunrise Residency","Unit":"A-402","StartDate":"01 Dec 2026","DaysSinceStart":7,"ReminderNo":1,"Milestone":"Booking Amount","Amount":"₹2,50,000","DueDate":"10 Dec 2026","MilestoneCount":2,"ReferenceNo":"REF-2026-01","ItemLabel":"Scheduled Activity"}')
) AS src (ConfigKey, ConfigJson)
ON target.ConfigKey = src.ConfigKey
WHEN NOT MATCHED THEN INSERT (ConfigKey, ConfigJson) VALUES (src.ConfigKey, src.ConfigJson);
GO

-- Populate ConditionConfigJson, Category, DefaultTemplatesJson, SampleFactsJson on existing
-- and full CRM-lifecycle trigger conditions.
MERGE dbo.CrmReminderSituation AS target
USING (VALUES
  (
    N'bookingPayment',
    N'Booking payment not received',
    N'Payments & Billing',
    N'The booking''s first payment milestone still has a balance due. Stops automatically once covered or verified.',
    N'["BookingDate"]',
    N'["CustomerName","BookingNo","Project","Unit","StartDate","DaysSinceStart","ReminderNo","Milestone","Amount","DueDate"]',
    N'CustomerPayments', N'payments', N'crm_reminder_booking_payment', N'payment_milestone', 10, 1,
    N'{"entity":"paymentMilestone","matchMode":"payment_coverage","milestoneScope":"first","groupBy":"record","dateAnchors":{"BookingDate":"booking date"},"rules":[]}',
    N'{"Bell":{"title":"Booking payment pending","body":"Reminder {ReminderNo}: {CustomerName} · {BookingNo} — {Amount} not received {DaysSinceStart} days after booking."},"App":{"title":"Your booking payment is pending","body":"{Amount} for {Project} {Unit} ({BookingNo}) is still to be paid."},"Portal":{"title":"Your booking payment is pending","body":"{Amount} for {Project} {Unit} ({BookingNo}) is still to be paid."},"SMS":{"body":"Dear {CustomerName}, your booking payment of {Amount} for {Project} {Unit} ({BookingNo}) is pending. Please pay at the earliest."},"WhatsApp":{"body":"Dear {CustomerName}, your booking payment of {Amount} for {Project} {Unit} ({BookingNo}) is pending. Please pay at the earliest."},"Email":{"title":"Booking payment pending — {BookingNo}","body":"Dear {CustomerName},\n\nYour booking payment of {Amount} for {Project} {Unit} ({BookingNo}) is pending since {StartDate}.\n\nPlease complete the payment at the earliest."}}',
    N'{"Milestone":"Booking Amount","Amount":"₹2,50,000"}'
  ),
  (
    N'instalmentDue',
    N'Payment milestone due or overdue',
    N'Payments & Billing',
    N'All unpaid payment milestones grouped into one reminder per booking, counted from the oldest due date or demand date.',
    N'["DueDate","DemandDate"]',
    N'["CustomerName","BookingNo","Project","Unit","StartDate","DaysSinceStart","ReminderNo","Milestone","Amount","DueDate","MilestoneCount"]',
    N'CustomerPayments', N'payments', N'sla_payment_overdue', N'payment_milestone', 20, 1,
    N'{"entity":"paymentMilestone","matchMode":"payment_coverage","milestoneScope":"all","groupBy":"booking","dateAnchors":{"DueDate":"due date","DemandDate":"demand date"},"rules":[]}',
    N'{"Bell":{"title":"Payment Overdue","body":"Reminder {ReminderNo}: {CustomerName} · {BookingNo} — {Milestone} overdue ({Amount} pending)"},"App":{"title":"Payment milestone due","body":"Reminder {ReminderNo}: {Milestone} ({Amount}) for {Project} {Unit} ({BookingNo}) is due since {DueDate}."},"Portal":{"title":"Payment milestone due","body":"{Milestone} ({Amount}) for {Project} {Unit} ({BookingNo}) is pending payment."},"SMS":{"body":"Dear {CustomerName}, {Milestone} payment of {Amount} for {Project} {Unit} ({BookingNo}) is due. Please pay at the earliest."},"WhatsApp":{"body":"Dear {CustomerName}, {Milestone} payment of {Amount} for {Project} {Unit} ({BookingNo}) is due. Please pay at the earliest."},"Email":{"title":"Payment milestone due — {BookingNo}","body":"Dear {CustomerName},\n\n{Milestone} ({Amount}) for {Project} {Unit} ({BookingNo}) is due for payment.\n\nPlease arrange payment at the earliest."}}',
    N'{"Milestone":"Plinth Level","Amount":"₹4,75,000","MilestoneCount":2}'
  ),
  (
    N'demandOverdue',
    N'Demand payment overdue',
    N'Payments & Billing',
    N'Payment milestones where a formal demand note was raised and payment is still outstanding.',
    N'["DemandDate","DueDate"]',
    N'["CustomerName","BookingNo","Project","Unit","StartDate","DaysSinceStart","ReminderNo","Milestone","Amount","DueDate","MilestoneCount"]',
    N'CustomerPayments', N'payments', N'sla_payment_overdue', N'payment_milestone', 25, 1,
    N'{"entity":"paymentMilestone","matchMode":"payment_coverage","milestoneScope":"demand","groupBy":"booking","dateAnchors":{"DemandDate":"demand date","DueDate":"due date"},"rules":[{"field":"DemandRaisedOn","op":"isNotNull"}]}',
    N'{"Bell":{"title":"Demand overdue","body":"Reminder {ReminderNo}: {CustomerName} · {BookingNo} — demanded amount {Amount} overdue since {StartDate}."},"App":{"title":"Demand payment pending","body":"Payment of {Amount} against your raised demand for {Project} {Unit} ({BookingNo}) is pending."},"Portal":{"title":"Demand payment pending","body":"{Amount} against your demand for {Project} {Unit} ({BookingNo}) is awaiting payment."},"SMS":{"body":"Dear {CustomerName}, payment of {Amount} against demand for {Project} {Unit} ({BookingNo}) is overdue. Please remit at the earliest."},"WhatsApp":{"body":"Dear {CustomerName}, payment of {Amount} against demand for {Project} {Unit} ({BookingNo}) is overdue. Please remit at the earliest."},"Email":{"title":"Demand payment overdue — {BookingNo}","body":"Dear {CustomerName},\n\nA payment of {Amount} against your raised demand for {Project} {Unit} ({BookingNo}) is still pending.\n\nPlease complete the payment promptly."}}',
    N'{"Milestone":"Slab 3 Demand","Amount":"₹3,20,000","MilestoneCount":1}'
  ),
  (
    N'extraChargesDue',
    N'Extra charges or parking due',
    N'Payments & Billing',
    N'Extra work charges or parking allotment dues that remain unpaid on a booking.',
    N'["DueDate","DemandDate","BookingDate"]',
    N'["CustomerName","BookingNo","Project","Unit","StartDate","DaysSinceStart","ReminderNo","Milestone","Amount","DueDate","MilestoneCount"]',
    N'CustomerPayments', N'payments', N'sla_payment_overdue', N'payment_milestone', 28, 1,
    N'{"entity":"paymentMilestone","matchMode":"payment_coverage","milestoneScope":"extra","groupBy":"booking","dateAnchors":{"DueDate":"due date","DemandDate":"demand date","BookingDate":"booking date"},"rules":[]}',
    N'{"Bell":{"title":"Extra charge due","body":"Reminder {ReminderNo}: {CustomerName} · {BookingNo} — {Milestone} ({Amount}) pending."},"App":{"title":"Additional charge due","body":"{Milestone} ({Amount}) for {Project} {Unit} ({BookingNo}) is pending."},"Portal":{"title":"Additional charge due","body":"{Milestone} ({Amount}) for {Project} {Unit} ({BookingNo}) is pending payment."},"SMS":{"body":"Dear {CustomerName}, {Milestone} of {Amount} for {Project} {Unit} ({BookingNo}) is due. Please clear the same."},"Email":{"title":"Additional charge pending — {BookingNo}","body":"Dear {CustomerName},\n\n{Milestone} ({Amount}) for {Project} {Unit} ({BookingNo}) is awaiting payment."}}',
    N'{"Milestone":"Covered Car Parking","Amount":"₹3,00,000","MilestoneCount":1}'
  ),
  (
    N'bookingConfirmationPending',
    N'Booking confirmation pending',
    N'Onboarding',
    N'Bookings awaiting final approval or still in Pending stage past booking or deadline.',
    N'["BookingDate","ConfirmDeadline"]',
    N'["CustomerName","BookingNo","Project","Unit","StartDate","DaysSinceStart","ReminderNo","ItemLabel"]',
    N'CustomerDocuments', N'documents', N'crm_reminder_booking_confirmation', N'crm_booking', 32, 1,
    N'{"entity":"booking","matchMode":"matching_records","groupBy":"record","dateAnchors":{"BookingDate":"booking date","ConfirmDeadline":"confirmation deadline"},"rules":[{"field":"Status","op":"eq","value":"Pending"}]}',
    N'{"Bell":{"title":"Booking confirmation pending","body":"Reminder {ReminderNo}: {CustomerName} · {BookingNo} has been pending confirmation for {DaysSinceStart} day(s)."},"App":{"title":"Booking under review","body":"Your booking {BookingNo} for {Project} {Unit} is awaiting confirmation."}}',
    N'{"ItemLabel":"Booking Confirmation"}'
  ),
  (
    N'welcomeCallPending',
    N'Welcome call not completed',
    N'Onboarding',
    N'Approved bookings where a completed welcome call (outcome: Welcomed) has not been logged yet.',
    N'["BookingDate"]',
    N'["CustomerName","BookingNo","Project","Unit","StartDate","DaysSinceStart","ReminderNo"]',
    N'CustomerDocuments', N'documents', N'crm_reminder_welcome_call', N'crm_booking', 35, 1,
    N'{"entity":"welcomeCall","matchMode":"missing_or_match","bookingStatusIn":["Approved"],"dateAnchors":{"BookingDate":"booking date"},"completedRules":[{"field":"Outcome","op":"eq","value":"Welcomed"}],"rules":[]}',
    N'{"Bell":{"title":"Welcome call pending","body":"Reminder {ReminderNo}: {CustomerName} · {BookingNo} — welcome call has not been completed {DaysSinceStart} day(s) after booking."}}',
    N'{}'
  ),
  (
    N'welcomeCallFollowup',
    N'Welcome call follow-up due',
    N'Onboarding',
    N'Scheduled welcome follow-up calls where the customer has not yet been welcomed and the next call date has arrived.',
    N'["NextCallDate","CallDate"]',
    N'["CustomerName","BookingNo","Project","Unit","StartDate","DaysSinceStart","ReminderNo"]',
    N'CustomerDocuments', N'documents', N'sla_followup_call_due', N'crm_booking', 38, 1,
    N'{"entity":"welcomeCall","matchMode":"matching_records","latestOnly":true,"groupBy":"booking","dateAnchors":{"NextCallDate":"next follow-up date","CallDate":"last call date"},"rules":[{"field":"Outcome","op":"neq","value":"Welcomed"},{"field":"NextCallDate","op":"isNotNull"}]}',
    N'{"Bell":{"title":"Follow-up call due","body":"Reminder {ReminderNo}: {CustomerName} · {BookingNo} — scheduled welcome follow-up call from {StartDate} is overdue."}}',
    N'{}'
  ),
  (
    N'agreementPending',
    N'Agreement not signed',
    N'Legal & Agreements',
    N'The booking has no executed or registered agreement yet. Stops automatically once executed or registered.',
    N'["BookingDate"]',
    N'["CustomerName","BookingNo","Project","Unit","StartDate","DaysSinceStart","ReminderNo","ReferenceNo"]',
    N'CustomerDocuments', N'documents', N'crm_reminder_agreement', N'crm_booking', 40, 1,
    N'{"entity":"agreement","matchMode":"missing_or_match","dateAnchors":{"BookingDate":"booking date"},"completedRules":[{"field":"Status","op":"in","value":["Executed","Registered"]}],"rules":[]}',
    N'{"Bell":{"title":"Agreement pending","body":"Reminder {ReminderNo}: {CustomerName} · {BookingNo} — agreement not executed {DaysSinceStart} days after booking."},"App":{"title":"Your agreement is pending","body":"Please complete the agreement for {Project} {Unit} ({BookingNo})."},"Portal":{"title":"Your agreement is pending","body":"Please complete the agreement for {Project} {Unit} ({BookingNo})."},"SMS":{"body":"Dear {CustomerName}, your agreement for {Project} {Unit} ({BookingNo}) is pending. Please contact our team to complete it."},"WhatsApp":{"body":"Dear {CustomerName}, your agreement for {Project} {Unit} ({BookingNo}) is pending. Please contact our team to complete it."},"Email":{"title":"Agreement pending — {BookingNo}","body":"Dear {CustomerName},\n\nYour sale agreement for {Project} {Unit} ({BookingNo}) is pending execution.\n\nPlease reach out to our CRM desk to schedule signing."}}',
    N'{"ReferenceNo":"AGR-2026-014"}'
  ),
  (
    N'nocPending',
    N'Bank NOC pending',
    N'Legal & Agreements',
    N'Bank NOC applications that are not yet approved or issued.',
    N'["NocDate","BookingDate"]',
    N'["CustomerName","BookingNo","Project","Unit","StartDate","DaysSinceStart","ReminderNo","ReferenceNo","ItemLabel"]',
    N'CustomerDocuments', N'documents', N'crm_reminder_noc', N'crm_booking', 50, 1,
    N'{"entity":"noc","matchMode":"matching_records","groupBy":"booking","dateAnchors":{"NocDate":"NOC request date","BookingDate":"booking date"},"rules":[{"field":"Status","op":"notIn","value":["Approved","Issued","Closed","Cancelled"]}]}',
    N'{"Bell":{"title":"Bank NOC pending","body":"Reminder {ReminderNo}: {CustomerName} · {BookingNo} ({ReferenceNo}) — NOC with {ItemLabel} is pending since {StartDate}."},"App":{"title":"Bank NOC update","body":"Your bank NOC ({ReferenceNo}) for {Project} {Unit} ({BookingNo}) is in progress."}}',
    N'{"ReferenceNo":"NOC-2026-009","ItemLabel":"HDFC Bank"}'
  ),
  (
    N'salesDeedRegistrationPending',
    N'Sale deed registration pending',
    N'Legal & Agreements',
    N'Sale deeds not yet registered or approaching their RERA registration deadline.',
    N'["RegistrationDeadline","DeedDate","BookingDate"]',
    N'["CustomerName","BookingNo","Project","Unit","StartDate","DaysSinceStart","ReminderNo","ReferenceNo"]',
    N'CustomerDocuments', N'documents', N'sla_registration_overdue', N'crm_sales_deed', 60, 1,
    N'{"entity":"salesDeed","matchMode":"matching_records","groupBy":"booking","dateAnchors":{"RegistrationDeadline":"registration deadline","DeedDate":"deed date","BookingDate":"booking date"},"rules":[{"field":"RegistrationNo","op":"isNull"},{"field":"Status","op":"notIn","value":["Registered","Cancelled"]}]}',
    N'{"Bell":{"title":"Sale deed registration pending","body":"Reminder {ReminderNo}: {CustomerName} · {BookingNo} — deed {ReferenceNo} still awaits registration."},"App":{"title":"Sale deed registration pending","body":"Your sale deed ({ReferenceNo}) for {Project} {Unit} ({BookingNo}) is pending registration."}}',
    N'{"ReferenceNo":"DEED-2026-018"}'
  ),
  (
    N'prePossessionPending',
    N'Pre-possession readiness pending',
    N'Possession & Handover',
    N'Pre-possession inspections or readiness clearances that are still pending completion.',
    N'["ScheduledInspectionDate","BookingDate"]',
    N'["CustomerName","BookingNo","Project","Unit","StartDate","DaysSinceStart","ReminderNo","ItemLabel"]',
    N'CustomerConstruction', N'documents', N'crm_reminder_pre_possession', N'crm_booking', 70, 1,
    N'{"entity":"prePossession","matchMode":"matching_records","groupBy":"booking","dateAnchors":{"ScheduledInspectionDate":"scheduled inspection date","BookingDate":"booking date"},"rules":[{"field":"Status","op":"notIn","value":["Completed","Approved","Cleared","Closed"]}]}',
    N'{"Bell":{"title":"Pre-possession inspection pending","body":"Reminder {ReminderNo}: {CustomerName} · {BookingNo} — pre-possession checklist ({ItemLabel}) pending."},"App":{"title":"Pre-possession readiness","body":"Your pre-possession inspection for {Project} {Unit} ({BookingNo}) is scheduled around {StartDate}."}}',
    N'{"ItemLabel":"Inspection & Clearance"}'
  ),
  (
    N'possessionNoticeOverdue',
    N'Possession notice pending response',
    N'Possession & Handover',
    N'Issued possession notices awaiting customer acknowledgement past notice or response deadline.',
    N'["ResponseDeadline","NoticeDate"]',
    N'["CustomerName","BookingNo","Project","Unit","StartDate","DaysSinceStart","ReminderNo","ReferenceNo"]',
    N'CustomerConstruction', N'documents', N'crm_reminder_possession', N'crm_booking', 80, 1,
    N'{"entity":"possessionNotice","matchMode":"matching_records","groupBy":"booking","dateAnchors":{"ResponseDeadline":"response deadline","NoticeDate":"notice date"},"rules":[{"field":"SentAt","op":"isNotNull"},{"field":"AcknowledgedAt","op":"isNull"},{"field":"Status","op":"notIn","value":["Acknowledged","Completed","Closed","Cancelled"]}]}',
    N'{"Bell":{"title":"Possession notice response pending","body":"Reminder {ReminderNo}: {CustomerName} · {BookingNo} ({ReferenceNo}) — awaiting possession acknowledgement."},"App":{"title":"Respond to possession notice","body":"Please acknowledge possession notice {ReferenceNo} for {Project} {Unit} ({BookingNo})."},"Email":{"title":"Possession notice reminder — {BookingNo}","body":"Dear {CustomerName},\n\nPlease review and acknowledge possession notice {ReferenceNo} for {Project} {Unit} ({BookingNo})."}}',
    N'{"ReferenceNo":"POS-2026-005"}'
  ),
  (
    N'handoverPending',
    N'Unit handover pending',
    N'Possession & Handover',
    N'Scheduled unit handovers not yet completed or acknowledged by the customer.',
    N'["ScheduledDate","BookingDate"]',
    N'["CustomerName","BookingNo","Project","Unit","StartDate","DaysSinceStart","ReminderNo"]',
    N'CustomerConstruction', N'documents', N'crm_reminder_handover', N'crm_booking', 90, 1,
    N'{"entity":"handover","matchMode":"matching_records","groupBy":"booking","dateAnchors":{"ScheduledDate":"scheduled handover date","BookingDate":"booking date"},"rules":[{"field":"Status","op":"notIn","value":["Completed","HandedOver","Closed","Cancelled"]}]}',
    N'{"Bell":{"title":"Unit handover pending","body":"Reminder {ReminderNo}: {CustomerName} · {BookingNo} — unit handover from {StartDate} is pending completion."},"App":{"title":"Unit handover update","body":"Your handover for {Project} {Unit} ({BookingNo}) scheduled for {StartDate} is awaiting completion."}}',
    N'{}'
  ),
  (
    N'serviceTicketOverdue',
    N'Service ticket SLA overdue',
    N'Customer Service',
    N'Open customer service tickets whose SLA target date has arrived or passed.',
    N'["SlaDueDate","CreatedAt"]',
    N'["CustomerName","BookingNo","Project","Unit","StartDate","DaysSinceStart","ReminderNo","ReferenceNo","ItemLabel"]',
    N'CustomerRequests', N'documents', N'sla_ticket_overdue', N'service_ticket', 100, 1,
    N'{"entity":"serviceTicket","matchMode":"matching_records","groupBy":"record","contactOwnerField":"entity","dateAnchors":{"SlaDueDate":"SLA due date","CreatedAt":"ticket created date"},"rules":[{"field":"Status","op":"notIn","value":["Resolved","Closed","Cancelled"]},{"field":"SlaDueDate","op":"isNotNull"}]}',
    N'{"Bell":{"title":"Service ticket SLA breached","body":"Reminder {ReminderNo}: Ticket {ReferenceNo} ({ItemLabel}) for {CustomerName} · {BookingNo} is overdue."}}',
    N'{"ReferenceNo":"TKT-2026-031","ItemLabel":"Plumbing Check"}'
  ),
  (
    N'documentVerificationPending',
    N'Document verification pending',
    N'Onboarding',
    N'Uploaded booking or KYC documents still waiting for verification.',
    N'["CreatedAt","BookingDate"]',
    N'["CustomerName","BookingNo","Project","Unit","StartDate","DaysSinceStart","ReminderNo","ItemLabel"]',
    N'CustomerDocuments', N'documents', N'crm_reminder_documents', N'crm_booking', 110, 1,
    N'{"entity":"bookingDocument","matchMode":"matching_records","groupBy":"booking","dateAnchors":{"CreatedAt":"upload date","BookingDate":"booking date"},"rules":[{"field":"IsVerified","op":"isFalse"}]}',
    N'{"Bell":{"title":"Document verification pending","body":"Reminder {ReminderNo}: {CustomerName} · {BookingNo} — uploaded document ({ItemLabel}) awaits verification."}}',
    N'{"ItemLabel":"PAN & Aadhaar KYC"}'
  )
) AS source (
  Situation, Label, Category, Description, StartsJson, FieldsJson,
  CustomerScreen, PortalTarget, NotifyType, RefType, SortOrder, IsSystem,
  ConditionConfigJson, DefaultTemplatesJson, SampleFactsJson
)
ON target.Situation = source.Situation
WHEN MATCHED THEN UPDATE SET
  Category = source.Category,
  StartsJson = COALESCE(NULLIF(target.StartsJson, N''), source.StartsJson),
  FieldsJson = source.FieldsJson,
  ConditionConfigJson = COALESCE(target.ConditionConfigJson, source.ConditionConfigJson),
  DefaultTemplatesJson = COALESCE(target.DefaultTemplatesJson, source.DefaultTemplatesJson),
  SampleFactsJson = COALESCE(target.SampleFactsJson, source.SampleFactsJson),
  IsSystem = 1,
  UpdatedAt = SYSDATETIME()
WHEN NOT MATCHED THEN INSERT (
  Situation, Label, Category, Description, StartsJson, FieldsJson,
  CustomerScreen, PortalTarget, NotifyType, RefType, SortOrder, IsSystem,
  ConditionConfigJson, DefaultTemplatesJson, SampleFactsJson
) VALUES (
  source.Situation, source.Label, source.Category, source.Description, source.StartsJson, source.FieldsJson,
  source.CustomerScreen, source.PortalTarget, source.NotifyType, source.RefType, source.SortOrder, source.IsSystem,
  source.ConditionConfigJson, source.DefaultTemplatesJson, source.SampleFactsJson
);
GO
