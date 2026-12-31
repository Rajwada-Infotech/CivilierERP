const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const { LEAD_RESULT_SQL, limitSql } = require("../constants/saStatuses");
const { CrmStatus } = require("../constants/crmStatuses");
const apiRateLimit = require("../middleware/apiRateLimit");
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight, hasAnyPageAction } = require("../middleware/requirePageRight");
const { actorId, applyReportScope, isSaAdmin, ownFiguresOnly } = require("../services/saAccess");
const { projectPredicate } = require("../services/projectScope");
const { getNextDocNumber } = require("../services/docNumber");
const { ensureBrokerForChannelPartner } = require("../services/channelPartnerBrokerBridge");

router.use(apiRateLimit);
router.use(authMiddleware);

// GET / — the active partners' names, to choose from on a lead.
router.get("/", requirePageRight("sa-channel-partners", "view"), async (req, res) => {
  try {
    const result = await getPool().request().query("SELECT Id, PartnerCode, Name FROM dbo.SaChannelPartner WHERE IsActive = 1 ORDER BY Name");
    res.json(result.recordset);
  } catch (e) {
    console.error("[sa-channel-partners] GET error:", e.message);
    res.status(500).json({ error: "Couldn't load the channel partners." });
  }
});

// What a partner's broker account has earned: approved in CRM Brokerage and released, after TDS. Paid: what it was paid of it.
const NET = "COALESCE(br.NetPayable, br.ComputedAmount, 0)";
const BROKERAGE_SQL = (scope) => `
  SELECT br.BrokerId, SUM(${NET}) AS Earned,
    SUM(CASE WHEN br.Status = '${CrmStatus.PAID}' THEN ${NET} ELSE ISNULL(paid.Amount, 0) END) AS Paid
  FROM dbo.CrmBrokerageMaster br
  JOIN dbo.CrmBooking b ON b.Id = br.BookingId
  OUTER APPLY (SELECT SUM(p.Amount) AS Amount FROM dbo.CrmBrokerPayment p WHERE p.BrokerageId = br.Id) paid
  WHERE br.Status IN ('${CrmStatus.APPROVED}', '${CrmStatus.PAID}') AND ISNULL(br.IsLocked, 0) = 0${scope}
  GROUP BY br.BrokerId`;

// GET /results?from=&to= — every partner with what they brought: the leads that came in the dates, and how far those got.
// A salesperson or team lead gets the counts of their own leads, and no money. Brokerage (all time) is for those who may
// see it in CRM, bank details for those who may edit partners.
router.get("/results", requirePageRight("sa-channel-partners", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v ?? "") && !Number.isNaN(Date.parse(v)) ? v : null);
    const money = !ownFiguresOnly(req);
    const [seesBrokerage, canEdit, seesLeads] = await Promise.all([
      money && hasAnyPageAction(req, "crm-brokerage", ["view"]), hasAnyPageAction(req, "sa-channel-partners", ["edit"]), hasAnyPageAction(req, "sa-leads", ["view"]),
    ]);
    const request = pool.request().input("from", sql.Date, day(req.query.from)).input("to", sql.Date, day(req.query.to));
    const scope = applyReportScope(request, req);
    const [rows, brokerage] = await Promise.all([
      request.query(`
        WITH r AS (${LEAD_RESULT_SQL} AND l.ChannelPartnerId IS NOT NULL AND ${scope}
          AND (@from IS NULL OR l.CreatedAt >= @from) AND (@to IS NULL OR l.CreatedAt < DATEADD(DAY, 1, @to))),
        won AS (SELECT ChannelPartnerId, COUNT(*) AS Leads, SUM(Visited) AS Visited, SUM(Booked) AS Booked, SUM(BookingValue) AS BookingValue FROM r GROUP BY ChannelPartnerId),
        latest AS (SELECT ChannelPartnerId, MAX(CreatedAt) AS LastLeadAt FROM dbo.SaLead WHERE IsActive = 1 AND ChannelPartnerId IS NOT NULL GROUP BY ChannelPartnerId)
        SELECT cp.Id, cp.PartnerCode, cp.Name, cp.Mobile, cp.Email, cp.FirmName, cp.Region, cp.CommissionRate, cp.BankDetails, cp.Notes, cp.IsActive,
          cp.CrmBrokerLHeadId AS BrokerId, br.LHeadName AS BrokerName,
          ISNULL(won.Leads, 0) AS Leads, ISNULL(won.Visited, 0) AS Visited, ISNULL(won.Booked, 0) AS Booked, ISNULL(won.BookingValue, 0) AS BookingValue, latest.LastLeadAt,
          CAST(CASE WHEN cp.IsActive = 1 AND ISNULL(latest.LastLeadAt, cp.CreatedAt) < DATEADD(DAY, -${limitSql("partnerDays")}, SYSDATETIME()) THEN 1 ELSE 0 END AS BIT) AS Quiet
        FROM dbo.SaChannelPartner cp
        LEFT JOIN dbo.AccountHeadMaster br ON br.LHeadId = cp.CrmBrokerLHeadId
        LEFT JOIN won ON won.ChannelPartnerId = cp.Id
        LEFT JOIN latest ON latest.ChannelPartnerId = cp.Id
        ORDER BY cp.Name, cp.Id`),
      seesBrokerage ? pool.request().query(BROKERAGE_SQL(projectPredicate(req.projectScope, "b.ProjectId"))) : null,
    ]);
    const owed = new Map((brokerage?.recordset ?? []).map((b) => [b.BrokerId, b]));
    res.json({
      money, brokerage: seesBrokerage,
      // The lead list shows only their own to anyone but the people who run sales, so a company figure opens nothing for the rest.
      opensLeads: seesLeads && (isSaAdmin(req) || !money),
      rows: rows.recordset.map(({ BookingValue, BankDetails, ...p }) => {
        const { Earned = 0, Paid = 0 } = owed.get(p.BrokerId) ?? {};
        return { ...p, ...(money && { BookingValue }), ...(canEdit && { BankDetails }), ...(seesBrokerage && { Earned, Paid, Due: Math.max(0, Earned - Paid) }) };
      }),
    });
  } catch (e) {
    console.error("[sa-channel-partners] GET /results error:", e.message);
    res.status(500).json({ error: "Couldn't load the channel partners." });
  }
});

/** What is wrong with a partner as sent, or null. */
const refusal = (b) => {
  if (!b.Name?.trim()) return "Partner name is required";
  const rate = b.CommissionRate;
  if (rate !== null && rate !== undefined && rate !== "" && !(Number(rate) >= 0 && Number(rate) <= 100)) return "Commission must be between 0 and 100%";
  return null;
};
const withPartner = (request, b, req) => request
  .input("name", sql.NVarChar(200), b.Name.trim())
  .input("mob", sql.NVarChar(20), b.Mobile?.trim() || null)
  .input("em", sql.NVarChar(200), b.Email?.trim() || null)
  .input("firm", sql.NVarChar(200), b.FirmName?.trim() || null)
  .input("reg", sql.NVarChar(200), b.Region?.trim() || null)
  .input("rate", sql.Decimal(5, 2), b.CommissionRate != null && b.CommissionRate !== "" ? Number(b.CommissionRate) : null)
  .input("bank", sql.NVarChar(sql.MAX), b.BankDetails || null)
  .input("notes", sql.NVarChar(sql.MAX), b.Notes || null)
  .input("by", sql.Int, actorId(req));
const failed = (res, e, what, words) => {
  if (e.message?.includes("UQ_SaChannelPartner_Code")) return res.status(409).json({ error: "Partner code already exists" });
  console.error(`[sa-channel-partners] ${what} error:`, e.message);
  return res.status(500).json({ error: words });
};

// POST / — add a partner. The code is given by the system when left blank.
router.post("/", requirePageRight("sa-channel-partners", "create"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body ?? {};
    const wrong = refusal(b);
    if (wrong) return res.status(400).json({ error: wrong });
    const code = b.PartnerCode?.trim() || await getNextDocNumber(pool, "CP", "CP");
    const inserted = await withPartner(pool.request().input("code", sql.NVarChar(20), code), b, req).query(`
      INSERT INTO dbo.SaChannelPartner
        (PartnerCode, Name, Mobile, Email, FirmName, Region, CommissionRate, BankDetails, Notes, IsActive, CreatedBy, CreatedAt)
      OUTPUT INSERTED.Id
      VALUES (@code, @name, @mob, @em, @firm, @reg, @rate, @bank, @notes, 1, @by, SYSDATETIME())`);
    const id = inserted.recordset[0].Id;
    const bridge = await ensureBrokerForChannelPartner(pool, id, actorId(req));
    res.status(201).json({ success: true, Id: id, brokerId: bridge?.brokerId || null });
  } catch (e) {
    failed(res, e, "POST", "Couldn't add the partner.");
  }
});

// PUT /:id — change a partner. The broker account is an accounting record, so its name and contact stay as they are.
router.put("/:id", requirePageRight("sa-channel-partners", "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body ?? {};
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const wrong = refusal(b);
    if (wrong) return res.status(400).json({ error: wrong });
    const done = await withPartner(pool.request().input("id", sql.Int, id).input("code", sql.NVarChar(20), b.PartnerCode?.trim() || null), b, req).query(`
      UPDATE dbo.SaChannelPartner SET
        PartnerCode = ISNULL(@code, PartnerCode), Name = @name, Mobile = @mob, Email = @em, FirmName = @firm, Region = @reg,
        CommissionRate = @rate, BankDetails = @bank, Notes = @notes, UpdatedBy = @by, UpdatedAt = SYSDATETIME()
      WHERE Id = @id`);
    if (!done.rowsAffected[0]) return res.status(404).json({ error: "Channel partner not found" });
    const bridge = await ensureBrokerForChannelPartner(pool, id, actorId(req));
    res.json({ success: true, brokerId: bridge?.brokerId || null });
  } catch (e) {
    failed(res, e, "PUT", "Couldn't save the partner.");
  }
});

// Stop working with a partner, or start again. Their leads, brokerage and broker account stay as they are.
const setActive = (active) => async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const done = await getPool().request().input("id", sql.Int, id).input("on", sql.Bit, active).input("by", sql.Int, actorId(req))
      .query("UPDATE dbo.SaChannelPartner SET IsActive = @on, UpdatedBy = @by, UpdatedAt = SYSDATETIME() WHERE Id = @id");
    if (!done.rowsAffected[0]) return res.status(404).json({ error: "Channel partner not found" });
    res.json({ success: true });
  } catch (e) {
    failed(res, e, active ? "restart" : "stop", "Couldn't update the partner.");
  }
};
router.delete("/:id", requirePageRight("sa-channel-partners", "delete"), setActive(false));
router.put("/:id/restart", requirePageRight("sa-channel-partners", "delete"), setActive(true));

module.exports = router;
