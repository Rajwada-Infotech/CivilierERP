const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { actorId, isSaAdmin, applyLeadScope } = require("../services/saAccess");
const { postSaCommissionToGL } = require("../services/saLedger");
const { recordGLPosting } = require("../services/approvalService");
const { bookingReceivedSql } = require("../constants/crmStatuses");
const { NO_COMMISSION_BOOKING_SQL, commissionValueSql, ratesSql, EARNERS_SQL, syncCommissions } = require("../services/saCommissionGuards");

router.use(apiRateLimit);
router.use(authMiddleware);

// What each person earns on a booking (dbo.SaCommissionShare, migration 796). Rates pass down from the company to a team
// to a person (dbo.SaCommissionRate); a commission keeps the rates it was made with. The money rules are in
// services/saCommissionGuards.js.
//
// Who sees what: SA admins, everyone. Anybody else, their own shares, and as a team lead also their salespeople's.
// A share of someone else is never sent. Only SA admins set rates, approve, pay, change or cancel.

const fail = (res, e, what, message) => {
  if (e.status) return res.status(e.status).json({ error: e.message });
  console.error(`[sa-commissions] ${what} error:`, e.message);
  res.status(500).json({ error: message });
};
const problem = (status, message) => Object.assign(new Error(message), { status });
const adminOnly = (req, res, next) => (isSaAdmin(req) ? next() : res.status(403).json({ error: "Only SA admins or Marketing Head can do this." }));

const mine = (request, req) => {
  if (isSaAdmin(req)) return "1=1";
  request.input("me", sql.Int, actorId(req) || 0);
  return "(s.UserId = @me OR (s.Level = 'Salesperson' AND c.TeamLeadId = @me))";
};
const FROM = `
  FROM dbo.SaCommissionShare s
  JOIN dbo.SaCommission c ON c.Id = s.CommissionId
  LEFT JOIN dbo.CrmBooking b ON b.Id = c.BookingId
  LEFT JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
  LEFT JOIN dbo.SaLead l ON l.Id = c.LeadId
  LEFT JOIN dbo.Users u ON u.id = s.UserId`;
const MONTH = "DATEFROMPARTS(YEAR(SYSDATETIME()), MONTH(SYSDATETIME()), 1)";
const YEAR = "DATEFROMPARTS(YEAR(SYSDATETIME()) - CASE WHEN MONTH(SYSDATETIME()) < 4 THEN 1 ELSE 0 END, 4, 1)";
// The customer has paid the share of the price that makes a commission payable (company setting; none set = at once).
const PAYABLE = `CASE WHEN s.Amount < 0 OR b.Id IS NULL OR p.Pct IS NULL OR got.Received >= ISNULL(b.GrandTotal, b.TotalValue) * p.Pct / 100 THEN 1 ELSE 0 END`;
const PAYABLE_JOIN = `
  OUTER APPLY (SELECT MAX(PayableAfterPct) AS Pct FROM dbo.SaCommissionRate WHERE TeamId IS NULL AND UserId IS NULL) p
  OUTER APPLY (SELECT ${bookingReceivedSql("b.")} AS Received) got`;
// Older commissions were booked as one voucher for the whole commission.
const IN_BOOKS = `CASE WHEN EXISTS (SELECT 1 FROM dbo.GeneralLedgerEntry g WHERE g.IsReversed = 0 AND ((g.SourceType = 'SaCommissionShare' AND g.SourceId = s.Id)
    OR (c.FollowsBooking = 0 AND g.SourceType = 'SaCommission' AND g.SourceId = c.Id))) THEN 1 ELSE 0 END`;
const VIEWS = {
  Pending: "s.Status = 'Pending'",
  Approved: "s.Status = 'Approved' AND s.Amount > 0",
  Recover: "s.Status = 'Approved' AND s.Amount < 0",
  Paid: "s.Status = 'Paid'",
  PaidMonth: `s.Status = 'Paid' AND s.PaidAt >= ${MONTH}`,
  Cancelled: "s.Status = 'Cancelled'",
};

// One page of shares with the figures of everything this person may see. `ids=1` gives the ids and amounts of every share
// in the view, for "tick all".
router.get("/", requirePageRight("sa-commissions", "view"), async (req, res) => {
  try {
    const pool = getPool();
    await syncCommissions(pool);
    const q = req.query;
    const view = Object.hasOwn(VIEWS, q.view) ? q.view : null;
    const size = Math.min(Math.max(parseInt(q.pageSize) || 25, 1), 100);
    const page = Math.max(parseInt(q.page) || 1, 1);
    const [rowsReq, countReq, sumReq] = [pool.request(), pool.request(), pool.request()];
    const where = (r) => {
      const w = [mine(r, req)];
      if (view) w.push(VIEWS[view]);
      const person = parseId(q.person);
      if (person !== null) { r.input("person", sql.Int, person); w.push("s.UserId = @person"); }
      if (q.q) {
        r.input("q", sql.NVarChar(200), `%${String(q.q).trim().slice(0, 100).replace(/[%_[]/g, "[$&]")}%`);
        w.push("(l.CustomerName LIKE @q OR a.ApplicantName LIKE @q OR l.LeadUid LIKE @q OR b.BookingNo LIKE @q OR b.UnitNo LIKE @q OR u.name LIKE @q)");
      }
      return w.join(" AND ");
    };
    if (q.ids === "1") {
      const all = await rowsReq.query(`SELECT s.Id, s.Amount, s.UserId, ${PAYABLE} AS Payable ${FROM} ${PAYABLE_JOIN} WHERE ${where(rowsReq)}`);
      return res.json({ shares: all.recordset });
    }
    const paged = q.all === "1" ? "" : `OFFSET ${(page - 1) * size} ROWS FETCH NEXT ${size} ROWS ONLY`;
    const [rows, count, sums] = await Promise.all([
      rowsReq.query(`
        SELECT s.Id, s.CommissionId, s.Level, s.UserId, u.name AS PersonName, s.Rate, s.Amount, s.Status, s.CreatedAt, s.ApprovedAt, s.PaidAt,
          ab.name AS ApprovedByName, c.BookingId, c.LeadId, c.BookingValue, c.FollowsBooking, c.CancelledAt, c.Notes, l.LeadUid,
          ISNULL(a.ApplicantName, l.CustomerName) AS CustomerName, b.BookingNo, b.BookingDate, b.ProjectName, b.BlockName, b.UnitNo, b.Status AS BookingStatus,
          p.Pct AS PayablePct, ${PAYABLE} AS Payable, CASE WHEN ISNULL(b.GrandTotal, 0) > 0 THEN got.Received * 100 / b.GrandTotal END AS PaidPct,
          CASE WHEN s.Status = 'Paid' THEN ${IN_BOOKS} END AS InBooks
        ${FROM} LEFT JOIN dbo.Users ab ON ab.id = s.ApprovedBy ${PAYABLE_JOIN}
        WHERE ${where(rowsReq)}
        ORDER BY CASE s.Status WHEN 'Pending' THEN 0 WHEN 'Approved' THEN 1 WHEN 'Paid' THEN 2 ELSE 3 END,
          CASE WHEN s.Status IN ('Pending', 'Approved') THEN s.CreatedAt END, ISNULL(s.PaidAt, s.CreatedAt) DESC, s.CommissionId, s.Level, s.Id
        ${paged}`),
      countReq.query(`SELECT COUNT(*) AS Total ${FROM} WHERE ${where(countReq)}`),
      sumReq.query(`SELECT ${Object.entries(VIEWS).map(([k, w]) => `SUM(CASE WHEN ${w} THEN 1 ELSE 0 END) AS ${k}Count, ISNULL(SUM(CASE WHEN ${w} THEN s.Amount END), 0) AS ${k}`).join(", ")},
          ISNULL(SUM(CASE WHEN s.Status = 'Paid' AND s.PaidAt >= ${YEAR} THEN s.Amount END), 0) AS PaidYear
          ${isSaAdmin(req) ? "" : ", ISNULL(SUM(CASE WHEN s.UserId = @me AND s.Status IN ('Pending', 'Approved') THEN s.Amount END), 0) AS MyDue, ISNULL(SUM(CASE WHEN s.UserId = @me AND s.Status = 'Paid' AND s.PaidAt >= " + YEAR + " THEN s.Amount END), 0) AS MyPaidYear"}
        ${FROM} WHERE ${mine(sumReq, req)}`),
    ]);
    res.json({ rows: rows.recordset, total: count.recordset[0]?.Total ?? 0, figures: sums.recordset[0] ?? {}, admin: isSaAdmin(req), me: actorId(req) });
  } catch (e) { fail(res, e, "GET", "Couldn't load the commissions."); }
});

// Who earned what since 1 April, team by team: the team lead first, then their salespeople. People in no team come last.
router.get("/people", requirePageRight("sa-commissions", "view"), async (req, res) => {
  try {
    const r = getPool().request();
    const rows = await r.query(`
      SELECT s.UserId, u.name AS PersonName, s.Level, team.Id AS TeamId, team.Name AS TeamName,
        COUNT(DISTINCT CASE WHEN s.Status <> 'Cancelled' AND s.Amount > 0 THEN s.CommissionId END) AS Bookings,
        ISNULL(SUM(CASE WHEN s.Status <> 'Cancelled' THEN s.Amount END), 0) AS Earned,
        ISNULL(SUM(CASE WHEN s.Status IN ('Pending', 'Approved') THEN s.Amount END), 0) AS Unpaid
      ${FROM}
      OUTER APPLY (SELECT TOP 1 t.Id, t.Name FROM dbo.SaTeam t WHERE t.IsActive = 1 AND t.TeamLeadUserId = c.TeamLeadId) team
      WHERE ${mine(r, req)} AND (s.CreatedAt >= ${YEAR} OR s.Status IN ('Pending', 'Approved'))
      GROUP BY s.UserId, u.name, s.Level, team.Id, team.Name
      ORDER BY CASE WHEN team.Id IS NULL THEN 1 ELSE 0 END, team.Name, CASE s.Level WHEN 'TeamLead' THEN 0 ELSE 1 END, Earned DESC`);
    res.json(rows.recordset);
  } catch (e) { fail(res, e, "people", "Couldn't load who earned what."); }
});

// Live bookings with no commission yet, with who would earn and at what rates. Those that came from a lead; with a
// search, an admin finds any booking.
router.get("/missing", requirePageRight("sa-commissions", "create"), async (req, res) => {
  try {
    const r = getPool().request();
    const text = String(req.query.q || "").trim().slice(0, 100);
    if (text) r.input("q", sql.NVarChar(200), `%${text.replace(/[%_[]/g, "[$&]")}%`);
    const size = 5;
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const scope = isSaAdmin(req) ? (text ? "1=1" : "l.Id IS NOT NULL") : applyLeadScope(r, req, "l");
    const rows = await r.query(`
      SELECT b.Id AS BookingId, b.BookingNo, b.BookingDate, b.ProjectName, b.BlockName, b.UnitNo, a.ApplicantName AS CustomerName, l.Id AS LeadId,
        ${commissionValueSql()} AS BookingValue, who.PersonId, sp.name AS PersonName, who.LeadId AS TeamLeadId, tl.name AS TeamLeadName, r.SpRate, r.TlRate, COUNT(*) OVER () AS Total
      FROM dbo.CrmBooking b JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      LEFT JOIN dbo.SaLead l ON l.Id = a.LeadId
      ${EARNERS_SQL} ${ratesSql("who.PersonId", "who.LeadId")}
      LEFT JOIN dbo.Users sp ON sp.id = who.PersonId LEFT JOIN dbo.Users tl ON tl.id = who.LeadId
      WHERE b.IsActive = 1 AND b.Status NOT IN ${NO_COMMISSION_BOOKING_SQL} AND ${scope}
        AND NOT EXISTS (SELECT 1 FROM dbo.SaCommission c WHERE c.BookingId = b.Id AND c.CancelledAt IS NULL)
        ${text ? "AND (a.ApplicantName LIKE @q OR b.BookingNo LIKE @q OR b.UnitNo LIKE @q)" : ""}
      ORDER BY b.BookingDate DESC, b.Id DESC OFFSET ${(page - 1) * size} ROWS FETCH NEXT ${size} ROWS ONLY`);
    res.json({ rows: rows.recordset.map(({ Total: _t, ...x }) => x), total: rows.recordset[0]?.Total ?? 0 });
  } catch (e) { fail(res, e, "missing", "Couldn't load the bookings without a commission."); }
});

// ── Rates ─────────────────────────────────────────────────────────────────────────────────────────────────────────
router.get("/rates", requirePageRight("sa-commissions", "view"), adminOnly, async (_req, res) => {
  try {
    const r = await getPool().request().query(`
      SELECT SpRate, TlRate, PayableAfterPct FROM dbo.SaCommissionRate WHERE TeamId IS NULL AND UserId IS NULL;
      SELECT t.Id, t.Name, t.TeamLeadUserId, u.name AS TeamLeadName, x.SpRate, x.TlRate
      FROM dbo.SaTeam t LEFT JOIN dbo.Users u ON u.id = t.TeamLeadUserId LEFT JOIN dbo.SaCommissionRate x ON x.TeamId = t.Id
      WHERE t.IsActive = 1 ORDER BY t.Name;
      SELECT p.TeamId, p.UserId, u.name AS Name, p.IsLead, x.SpRate, x.TlRate
      FROM (SELECT m.TeamId, m.MemberUserId AS UserId, 0 AS IsLead FROM dbo.SaSalesTeam m WHERE m.IsActive = 1
        UNION SELECT t.Id, t.TeamLeadUserId, 1 FROM dbo.SaTeam t WHERE t.IsActive = 1) p
      JOIN dbo.Users u ON u.id = p.UserId LEFT JOIN dbo.SaCommissionRate x ON x.UserId = p.UserId
      ORDER BY p.IsLead DESC, u.name`);
    const [company, teams, people] = r.recordsets;
    res.json({ company: company[0] ?? { SpRate: null, TlRate: null, PayableAfterPct: null }, teams, people });
  } catch (e) { fail(res, e, "rates", "Couldn't load the commission rates."); }
});

const percent = (v, what) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100) throw problem(400, `${what} must be between 0 and 100.`);
  return Math.round(n * 100) / 100;
};

// Sets the rates of the company, a team (TeamId) or a person (UserId). An empty rate takes the one above it.
router.put("/rates", requirePageRight("sa-commissions", "edit"), adminOnly, async (req, res) => {
  try {
    const b = req.body || {};
    const [team, user] = [b.TeamId, b.UserId].map((v) => (v === null || v === undefined || v === "" ? null : parseId(v) ?? undefined));
    if (team === undefined || user === undefined || (team && user)) throw problem(400, "Choose the company, one team or one person.");
    const sp = percent(b.SpRate, "The salesperson's rate");
    const tl = percent(b.TlRate, "The team lead's rate");
    const pct = team || user ? null : percent(b.PayableAfterPct, "The share the customer must have paid");
    await getPool().request().input("team", sql.Int, team).input("user", sql.Int, user).input("sp", sql.Decimal(5, 2), sp).input("tl", sql.Decimal(5, 2), tl)
      .input("pct", sql.Decimal(5, 2), pct).input("by", sql.Int, actorId(req)).query(`
        MERGE dbo.SaCommissionRate WITH (HOLDLOCK) AS x
        USING (SELECT @team AS TeamId, @user AS UserId) k ON ISNULL(x.TeamId, 0) = ISNULL(k.TeamId, 0) AND ISNULL(x.UserId, 0) = ISNULL(k.UserId, 0)
        WHEN MATCHED THEN UPDATE SET SpRate = @sp, TlRate = @tl, PayableAfterPct = @pct, UpdatedBy = @by, UpdatedAt = SYSDATETIME()
        WHEN NOT MATCHED THEN INSERT (TeamId, UserId, SpRate, TlRate, PayableAfterPct, UpdatedBy) VALUES (@team, @user, @sp, @tl, @pct, @by);`);
    res.json({ success: true });
  } catch (e) { fail(res, e, "PUT rates", "Couldn't save the rates."); }
});

// ── Making, changing, cancelling ──────────────────────────────────────────────────────────────────────────────────
// A commission for a booking. The people and rates come from the lead and the rates above; an admin may give others.
router.post("/", requirePageRight("sa-commissions", "create"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body || {};
    const booking = parseId(b.BookingId);
    if (booking === null) throw problem(400, "Choose the booking.");
    const admin = isSaAdmin(req);
    const find = pool.request().input("bid", sql.Int, booking);
    const scope = admin ? "1=1" : applyLeadScope(find, req, "l");
    const from = (await find.query(`
      SELECT a.LeadId, who.PersonId, who.LeadId AS TeamLeadId, r.SpRate, r.TlRate, ${commissionValueSql()} AS Value
      FROM dbo.CrmBooking b JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId LEFT JOIN dbo.SaLead l ON l.Id = a.LeadId
      ${EARNERS_SQL} ${ratesSql("who.PersonId", "who.LeadId")}
      WHERE b.Id = @bid AND b.IsActive = 1 AND b.Status NOT IN ${NO_COMMISSION_BOOKING_SQL} AND ${scope}`)).recordset[0];
    if (!from) throw problem(404, "That booking isn't live, or isn't yours.");
    const given = (k, own) => (admin && b[k] !== undefined ? (b[k] === null || b[k] === "" ? null : parseId(b[k])) : own);
    const person = given("SalespersonId", from.PersonId);
    const lead = given("TeamLeadId", from.TeamLeadId);
    const sp = admin && b.SpRate !== undefined ? percent(b.SpRate, "The salesperson's rate") : from.SpRate;
    const tl = admin && b.TlRate !== undefined ? percent(b.TlRate, "The team lead's rate") : from.TlRate;
    if (!((person && sp > 0) || (lead && tl > 0))) throw problem(400, admin ? "Give at least one person and their rate." : "No commission rate is set yet. Ask an admin to set it.");
    const made = await pool.request().input("lid", sql.Int, from.LeadId).input("bid", sql.Int, booking).input("sp", sql.Int, person).input("tl", sql.Int, lead)
      .input("v", sql.Decimal(18, 2), from.Value).input("spr", sql.Decimal(5, 2), sp).input("tlr", sql.Decimal(5, 2), tl)
      .input("n", sql.NVarChar(sql.MAX), b.Notes || null).input("by", sql.Int, actorId(req)).query(`
        -- The table has triggers, so the new Id comes back through a table variable.
        DECLARE @new TABLE (Id INT);
        INSERT INTO dbo.SaCommission (LeadId, BookingId, SalespersonId, TeamLeadId, BookingValue, SpRate, TlRate, Notes, FollowsBooking, CreatedBy)
        OUTPUT INSERTED.Id INTO @new
        SELECT @lid, @bid, @sp, @tl, @v, @spr, @tlr, @n, 1, @by
        WHERE NOT EXISTS (SELECT 1 FROM dbo.SaCommission WITH (UPDLOCK, HOLDLOCK) WHERE BookingId = @bid AND CancelledAt IS NULL);
        SELECT Id FROM @new;`);
    if (!made.recordset[0]) throw problem(409, "This booking already has a commission.");
    await syncCommissions(pool, made.recordset[0].Id);
    res.status(201).json({ success: true, id: made.recordset[0].Id });
  } catch (e) {
    fail(res, e.number === 2601 || e.number === 2627 ? problem(409, "This booking already has a commission.") : e, "POST", "Couldn't add the commission.");
  }
});

// Ticked shares: approve them, or mark them paid (a negative one: recovered). Those that can't be are left out and
// counted, with the reason. `early` pays before the customer has paid the set share.
router.post("/shares/status", requirePageRight("sa-commissions", "edit"), adminOnly, async (req, res) => {
  try {
    const pool = getPool();
    const { to, early } = req.body || {};
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(parseId).filter((x) => x !== null))];
    if (!["Approved", "Paid"].includes(to) || !ids.length) throw problem(400, "Tick at least one commission.");
    if (ids.length > 500) throw problem(400, "Tick up to 500 at a time.");
    await syncCommissions(pool);
    const me = actorId(req);
    const r = pool.request().input("ids", sql.NVarChar(sql.MAX), JSON.stringify(ids)).input("by", sql.Int, me);
    const done = (await r.query(to === "Approved" ? `
      DECLARE @ok TABLE (Id INT);
      UPDATE s SET Status = 'Approved', ApprovedBy = @by, ApprovedAt = SYSDATETIME(), UpdatedAt = SYSDATETIME() OUTPUT INSERTED.Id INTO @ok
      FROM dbo.SaCommissionShare s WHERE s.Id IN (SELECT CAST(value AS INT) FROM OPENJSON(@ids)) AND s.Status = 'Pending' AND ISNULL(s.UserId, 0) <> @by;
      SELECT Id FROM @ok;` : `
      DECLARE @ok TABLE (Id INT);
      UPDATE s SET Status = 'Paid', PaidBy = @by, PaidAt = SYSDATETIME(), UpdatedAt = SYSDATETIME() OUTPUT INSERTED.Id INTO @ok
      FROM dbo.SaCommissionShare s JOIN dbo.SaCommission c ON c.Id = s.CommissionId LEFT JOIN dbo.CrmBooking b ON b.Id = c.BookingId ${PAYABLE_JOIN}
      WHERE s.Id IN (SELECT CAST(value AS INT) FROM OPENJSON(@ids)) AND s.Status = 'Approved' ${early === true ? "" : `AND ${PAYABLE} = 1`};
      SELECT Id FROM @ok;`)).recordset.map((x) => x.Id);
    let unbooked = 0;
    if (to === "Paid") for (const id of done) if (!(await book(pool, id, req))) unbooked++;
    const left = ids.filter((id) => !done.includes(id));
    let why = "";
    if (left.length) {
      const own = to === "Approved" ? (await pool.request().input("ids", sql.NVarChar(sql.MAX), JSON.stringify(left)).input("by", sql.Int, me)
        .query("SELECT COUNT(*) AS N FROM dbo.SaCommissionShare WHERE Id IN (SELECT CAST(value AS INT) FROM OPENJSON(@ids)) AND UserId = @by AND Status = 'Pending'")).recordset[0]?.N : 0;
      why = own ? "Your own commission needs someone else to approve it." : to === "Paid" ? "The customer has not paid enough yet, or it changed meanwhile." : "It changed meanwhile.";
    }
    if (!done.length) throw problem(409, why);
    res.json({ done: done.length, left: left.length, why, unbooked });
  } catch (e) { fail(res, e, "status", "Couldn't save that."); }
});

// A paid share goes into the books. A failure is recorded and shown on the page, never undoing the payment.
async function book(pool, id, req) {
  const by = req.user?.name || req.user?.email || "system";
  let outcome;
  try { outcome = await postSaCommissionToGL(pool, id, by); } catch (e) {
    console.error("[sa-commissions] GL posting failed:", e.message);
    outcome = { failed: true, reason: e.message };
  }
  await recordGLPosting("sa-commission", id, outcome, by);
  return !!(outcome.posted || outcome.none);
}
router.post("/shares/:id/book", requirePageRight("sa-commissions", "edit"), adminOnly, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (id === null) throw problem(400, "Invalid id");
    const pool = getPool();
    const row = (await pool.request().input("id", sql.Int, id).query("SELECT Status FROM dbo.SaCommissionShare WHERE Id = @id")).recordset[0];
    if (row?.Status !== "Paid") throw problem(409, "Only a paid commission goes into the books.");
    if (!(await book(pool, id, req))) throw problem(409, "It still couldn't be put in the books. Ask Finance to check the accounts.");
    res.json({ success: true });
  } catch (e) { fail(res, e, "book", "Couldn't put it in the books."); }
});

// Who earns on one commission and at what rates, to change them.
router.get("/:id", requirePageRight("sa-commissions", "edit"), adminOnly, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (id === null) throw problem(400, "Invalid id");
    const row = (await getPool().request().input("id", sql.Int, id).query("SELECT SalespersonId, TeamLeadId, SpRate, TlRate, Notes FROM dbo.SaCommission WHERE Id = @id")).recordset[0];
    if (!row) throw problem(404, "Commission not found");
    res.json({ people: row });
  } catch (e) { fail(res, e, "GET one", "Couldn't load the commission."); }
});

// Changes who earns, the rates or the note. Unpaid shares are worked out again; for a paid one the difference is added.
router.put("/:id", requirePageRight("sa-commissions", "edit"), adminOnly, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (id === null) throw problem(400, "Invalid id");
    const pool = getPool();
    const b = req.body || {};
    const cur = (await pool.request().input("id", sql.Int, id).query(`
      SELECT c.*, (SELECT COUNT(*) FROM dbo.SaCommissionShare s WHERE s.CommissionId = c.Id AND s.Level = 'Salesperson' AND s.Status = 'Paid') AS SpPaid,
        (SELECT COUNT(*) FROM dbo.SaCommissionShare s WHERE s.CommissionId = c.Id AND s.Level = 'TeamLead' AND s.Status = 'Paid') AS TlPaid
      FROM dbo.SaCommission c WHERE c.Id = @id`)).recordset[0];
    if (!cur) throw problem(404, "Commission not found");
    if (!cur.FollowsBooking || cur.CancelledAt) throw problem(409, "This commission can't be changed.");
    const who = (k) => (b[k] === undefined ? cur[k] : b[k] === null || b[k] === "" ? null : parseId(b[k]));
    const [person, lead] = [who("SalespersonId"), who("TeamLeadId")];
    if ((cur.SpPaid && person !== cur.SalespersonId) || (cur.TlPaid && lead !== cur.TeamLeadId)) throw problem(409, "That person has already been paid, so they can't be changed.");
    const sp = b.SpRate === undefined ? cur.SpRate : percent(b.SpRate, "The salesperson's rate");
    const tl = b.TlRate === undefined ? cur.TlRate : percent(b.TlRate, "The team lead's rate");
    await pool.request().input("id", sql.Int, id).input("sp", sql.Int, person).input("tl", sql.Int, lead).input("spr", sql.Decimal(5, 2), sp).input("tlr", sql.Decimal(5, 2), tl)
      .input("n", sql.NVarChar(sql.MAX), b.Notes === undefined ? cur.Notes : b.Notes || null).input("by", sql.Int, actorId(req))
      .query("UPDATE dbo.SaCommission SET SalespersonId = @sp, TeamLeadId = @tl, SpRate = @spr, TlRate = @tlr, Notes = @n, UpdatedBy = @by, UpdatedAt = SYSDATETIME() WHERE Id = @id");
    await syncCommissions(pool, id);
    res.json({ success: true });
  } catch (e) { fail(res, e, "PUT", "Couldn't save the commission."); }
});

// Cancels a commission: unpaid shares are cancelled, a paid one is to be recovered. The booking can then get a new one.
router.post("/:id/cancel", requirePageRight("sa-commissions", "edit"), adminOnly, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (id === null) throw problem(400, "Invalid id");
    const pool = getPool();
    const r = await pool.request().input("id", sql.Int, id).input("by", sql.Int, actorId(req)).query(`
      UPDATE dbo.SaCommission SET CancelledAt = SYSDATETIME(), CancelledBy = @by, UpdatedBy = @by, UpdatedAt = SYSDATETIME() WHERE Id = @id AND CancelledAt IS NULL;
      SELECT @@ROWCOUNT AS N;`);
    if (!r.recordset[0]?.N) throw problem(404, "Commission not found, or already cancelled.");
    await syncCommissions(pool, id);
    res.json({ success: true });
  } catch (e) { fail(res, e, "cancel", "Couldn't cancel the commission."); }
});

module.exports = router;
