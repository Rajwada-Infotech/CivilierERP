-- 796-sa-commission-shares.sql
-- Commission follows the sales hierarchy:
--   1. dbo.SaCommissionRate  — rates for the company (TeamId and UserId empty), a team or a person. An empty rate takes
--      the one above it. The company row also holds how much the customer must have paid before a commission is payable.
--   2. dbo.SaCommissionShare — what each person earns on a booking: a line with its own status and payment. A paid line
--      never changes; a cancelled booking or a new price adds a line with the difference (negative = to recover).
--   3. dbo.SaCommission      — FollowsBooking = 1: value and shares follow the CRM booking. Rows made before this keep
--      their typed value (0). One live commission per booking.
-- Older commissions get their lines from SpAmount / TlAmount. Idempotent: every step is guarded.

IF OBJECT_ID('dbo.SaCommissionRate', 'U') IS NULL
  CREATE TABLE dbo.SaCommissionRate (
    Id              INT          IDENTITY(1,1) CONSTRAINT PK_SaCommissionRate PRIMARY KEY,
    TeamId          INT          NULL CONSTRAINT FK_SaCommissionRate_Team REFERENCES dbo.SaTeam(Id),
    UserId          INT          NULL,
    SpRate          DECIMAL(5,2) NULL CONSTRAINT CK_SaCommissionRate_Sp CHECK (SpRate BETWEEN 0 AND 100),
    TlRate          DECIMAL(5,2) NULL CONSTRAINT CK_SaCommissionRate_Tl CHECK (TlRate BETWEEN 0 AND 100),
    PayableAfterPct DECIMAL(5,2) NULL CONSTRAINT CK_SaCommissionRate_Payable CHECK (PayableAfterPct BETWEEN 0 AND 100),
    UpdatedBy       INT          NULL,
    UpdatedAt       DATETIME2(3) NOT NULL CONSTRAINT DF_SaCommissionRate_UpdatedAt DEFAULT (SYSDATETIME()),
    CONSTRAINT UQ_SaCommissionRate UNIQUE (TeamId, UserId),
    CONSTRAINT CK_SaCommissionRate_Level CHECK (TeamId IS NULL OR UserId IS NULL)
  );
GO

IF COL_LENGTH('dbo.SaCommission', 'FollowsBooking') IS NULL
  ALTER TABLE dbo.SaCommission ADD
    FollowsBooking BIT          NOT NULL CONSTRAINT DF_SaCommission_FollowsBooking DEFAULT (0),
    CancelledAt    DATETIME2(3) NULL,
    CancelledBy    INT          NULL,
    CreatedBy      INT          NULL;
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_SaCommission_Booking' AND object_id = OBJECT_ID('dbo.SaCommission'))
  CREATE UNIQUE INDEX UX_SaCommission_Booking ON dbo.SaCommission(BookingId)
    WHERE BookingId IS NOT NULL AND FollowsBooking = 1 AND CancelledAt IS NULL;
GO

IF OBJECT_ID('dbo.SaCommissionShare', 'U') IS NULL
  CREATE TABLE dbo.SaCommissionShare (
    Id           INT           IDENTITY(1,1) CONSTRAINT PK_SaCommissionShare PRIMARY KEY,
    CommissionId INT           NOT NULL CONSTRAINT FK_SaCommissionShare_Commission REFERENCES dbo.SaCommission(Id),
    Level        NVARCHAR(20)  NOT NULL CONSTRAINT CK_SaCommissionShare_Level CHECK (Level IN ('Salesperson', 'TeamLead')),
    UserId       INT           NULL,
    Rate         DECIMAL(5,2)  NULL,
    Amount       DECIMAL(18,2) NOT NULL,
    Status       NVARCHAR(20)  NOT NULL CONSTRAINT DF_SaCommissionShare_Status DEFAULT ('Pending')
                 CONSTRAINT CK_SaCommissionShare_Status CHECK (Status IN ('Pending', 'Approved', 'Paid', 'Cancelled')),
    ApprovedBy   INT           NULL,
    ApprovedAt   DATETIME2(3)  NULL,
    PaidBy       INT           NULL,
    PaidAt       DATETIME2(3)  NULL,
    CreatedAt    DATETIME2(3)  NOT NULL CONSTRAINT DF_SaCommissionShare_CreatedAt DEFAULT (SYSDATETIME()),
    UpdatedAt    DATETIME2(3)  NULL
  );
GO
-- One open line per person's level on a commission.
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_SaCommissionShare_Open' AND object_id = OBJECT_ID('dbo.SaCommissionShare'))
  CREATE UNIQUE INDEX UX_SaCommissionShare_Open ON dbo.SaCommissionShare(CommissionId, Level) WHERE Status IN ('Pending', 'Approved');
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_SaCommissionShare_Commission' AND object_id = OBJECT_ID('dbo.SaCommissionShare'))
  CREATE INDEX IX_SaCommissionShare_Commission ON dbo.SaCommissionShare(CommissionId) INCLUDE (Level, UserId, Amount, Status);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_SaCommissionShare_User' AND object_id = OBJECT_ID('dbo.SaCommissionShare'))
  CREATE INDEX IX_SaCommissionShare_User ON dbo.SaCommissionShare(UserId, Status) INCLUDE (Amount, PaidAt);
GO

INSERT INTO dbo.SaCommissionShare (CommissionId, Level, UserId, Rate, Amount, Status, ApprovedBy, ApprovedAt, PaidAt, CreatedAt)
SELECT c.Id, v.Level, v.UserId, v.Rate, v.Amount, c.Status, c.ApprovedBy, c.ApprovedAt, c.PaidAt, c.CreatedAt
FROM dbo.SaCommission c
CROSS APPLY (VALUES ('Salesperson', c.SalespersonId, c.SpRate, c.SpAmount), ('TeamLead', c.TeamLeadId, c.TlRate, c.TlAmount)) v(Level, UserId, Rate, Amount)
WHERE c.FollowsBooking = 0 AND v.Amount > 0
  AND NOT EXISTS (SELECT 1 FROM dbo.SaCommissionShare s WHERE s.CommissionId = c.Id AND s.Level = v.Level);
GO
