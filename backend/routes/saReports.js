const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requireAnyPageRight, hasAnyPageAction } = require("../middleware/requirePageRight");
const { reportRight } = require("../middleware/reportRights");
const { parseId } = require("../middleware/validateRequest");
const { projectPredicate } = require("../services/projectScope");
const { actorId, applyReportScope, isSaAdmin, isSaTeamLead, ownFiguresOnly } = require("../services/saAccess");
const { DEAD_BOOKING_SQL } = require("../constants/crmStatuses");
const { campaignFigures } = require("./saCampaigns");
const { targetsFor } = require("./saDashboard");
const { monthTargets, readLimits } = require("./saTeams");
const {
  CLOSED_LEAD_SQL, FIRST_CALL_SQL, LEAD_HOME_SQL, LEAD_PROJECT_SQL, LEAD_RESULT_SQL, LEAD_RESULTS, LEAD_SOURCE_SQL,
  LIVE_BOOKING_SQL, NOT_CALLED_SQL, STAGE_SINCE_SQL, openVisitSql,
  INDIA_TODAY_SQL, inDaysSql, indiaAtSql, indiaDaySql,
} = require("../constants/saStatuses");
router.use(authMiddleware);

// The Sales reports. REPORTS is the one list of them: the Sales Reports page and the main Reports section both draw
// themselves from it (GET /), so a report, a column or a name is changed here and nowhere else.
//
// A column: `type` text, int, money, cost or pct; `of` [a, b] is worked out as a / b, on the total row too; `sum` is added
// up on the total row; `top` stands above the table; `open` is the list that shows the records it counts. A row's `at`
// narrows that list to the row; `dates` names the list's own filters for the chosen dates.

const num = (key, label, more) => ({ key, label, type: "int", sum: true, ...more });
const amount = (key, label, more) => num(key, label, { type: "money", ...more });
const ratio = (key, label, of, type = "pct", more) => ({ key, label, type, of, ...more });
const text = (key, label, more) => ({ key, label, type: "text", ...more });
const leads = (at = {}, dates = ["from", "to"]) => ({ page: "leads", at, dates });
const visits = (at = {}) => ({ page: "visits", at, dates: ["from", "to"] });
const result = (key, label = key, more) => num(key, label, { open: leads({ result: key }), ...more });

const inDates = (col) => `(@from IS NULL OR ${col} >= @from) AND (@to IS NULL OR ${col} < DATEADD(DAY, 1, @to))`;
const count = (cond, as, value = 1) => `ISNULL(SUM(CASE WHEN ${cond} THEN ${value} ELSE 0 END), 0) AS ${as}`;
const total = (k) => `ISNULL(SUM(r.${k}), 0) AS ${k}`;
const RESULT_SUMS = `COUNT(*) AS Leads, ${[...Object.keys(LEAD_RESULTS), "BookingValue", "Received"].map(total).join(", ")}`;
/** The leads that came in the dates with how far each got, grouped by g.K. */
const resultsBy = (key, order = "COUNT(*) DESC", extra = "") => (scope) => `
  WITH r AS (${LEAD_RESULT_SQL})
  SELECT g.K, ${RESULT_SUMS}, ${count(`l.Status NOT IN ${CLOSED_LEAD_SQL}`, "StillOpen")}
  FROM r JOIN dbo.SaLead l ON l.Id = r.Id ${extra} OUTER APPLY (SELECT ${key} AS K) g
  WHERE ${inDaysSql("l.CreatedAt")} AND ${scope} GROUP BY g.K ORDER BY ${order}`;

/** Names for the ids found. `table` and `name` are this file's own words. */
const namesOf = async (pool, table, ids, name = "Name") => {
  const list = [...new Set(ids.filter((id) => id !== null && id !== undefined))];
  if (!list.length) return new Map();
  const r = await pool.request().input("ids", sql.NVarChar(sql.MAX), JSON.stringify(list))
    .query(`SELECT x.Id, ${name} AS Name FROM ${table} x WHERE x.Id IN (SELECT CAST(value AS INT) FROM OPENJSON(@ids))`);
  return new Map(r.recordset.map((x) => [x.Id, x.Name]));
};
const PERSON = "ISNULL(NULLIF(x.name, ''), x.email)";

// What the leads can be put together by. `spent`: what the marketing bills of a row are known by.
const LEAD_GROUPS = {
  source: { label: "Source", key: LEAD_SOURCE_SQL, none: "Not noted", spent: (c) => c.PlatformName ?? "" },
  campaign: { label: "Campaign", key: "l.CampaignId", none: "No campaign", names: (pool, ids) => namesOf(pool, "dbo.SaCampaign", ids), spent: (c) => c.Id },
  ad: { label: "Ad", key: "l.AdId", none: "No ad", names: (pool, ids) => namesOf(pool, "dbo.SaAd", ids) },
  partner: { label: "Channel partner", key: "l.ChannelPartnerId", none: "No channel partner", names: (pool, ids) => namesOf(pool, "dbo.SaChannelPartner", ids) },
  home: { label: "Home wanted", key: LEAD_HOME_SQL, none: "Not noted" },
};
// A visit is of the project it is to, and of whoever shows it.
const VISIT_WORK = { given: "v.ExecutiveId", project: "v.ProjectName = (SELECT pe.name FROM dbo.enterprise pe WHERE pe.id = @project)" };
const VISIT_GROUPS = {
  project: { label: "Project", key: "ISNULL(v.ProjectName, '')", none: "No project" },
  whose: { label: "Shown by", key: "ISNULL(v.ExecutiveId, l.AssignedSalespersonId)", none: "Nobody yet", names: (pool, ids) => namesOf(pool, "dbo.Users", ids, PERSON) },
};

const monthLabel = (ym) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
const lastDay = (ym) => { const [y, m] = ym.split("-").map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const monthsBetween = (from, to) => {
  const out = [];
  let [y, m] = from.split("-").map(Number);
  for (let ym = from.slice(0, 7); ym <= to.slice(0, 7); ym = `${y}-${String(m).padStart(2, "0")}`) { out.push(ym); if (++m > 12) { m = 1; y++; } }
  return out;
};
const unit = (n, one) => (n === 1 ? `1 ${one.slice(0, -1)}` : `${n} ${one}`);

const REPORTS = [
  {
    key: "lead-results", label: "Lead results", right: "sa-leads", groups: LEAD_GROUPS, person: true, project: true,
    note: "Leads that came{dates}, and what became of them since.",
    columns: ({ by, spend }) => [
      text("Name", LEAD_GROUPS[by].label, by === "source" ? { words: "source" } : undefined), num("Leads", "Leads", { top: true, open: leads() }), result("Reached"), result("Visited", "Visited", { top: true }),
      result("Booked", "Booked", { top: true }), ratio("BookedPct", "Booked %", ["Booked", "Leads"]), result("Cancelled"), result("Lost"), result("Poor"),
      amount("BookingValue", "Booking value", { top: true }), amount("Received", "Received"),
      ...(spend ? [amount("Spent", "Spent", { top: true }), ratio("PerLead", "Per lead", ["Spent", "Leads"], "cost"), ratio("PerBooking", "Per booking", ["Spent", "Booked"], "cost", { top: true })] : []),
    ],
    async rows({ pool, ask, by, spend, from, to }) {
      const g = LEAD_GROUPS[by];
      const [found, campaigns] = await Promise.all([ask(resultsBy(g.key)), spend ? campaignFigures(pool, { from, to, all: true }) : []]);
      const spent = new Map();
      for (const c of campaigns) if (c.Period.Spent > 0) spent.set(g.spent(c), (spent.get(g.spent(c)) ?? 0) + Number(c.Period.Spent));
      // Money spent on something that brought no lead is still shown.
      const rows = [...found, ...[...spent.keys()].filter((k) => !found.some((x) => x.K === k)).map((K) => ({ K }))];
      const names = g.names ? await g.names(pool, rows.map((x) => x.K)) : null;
      const undated = campaigns.filter((c) => c.UndatedSpend).length;
      return {
        rows: rows.map(({ K, ...x }) => ({ ...x, Name: (names ? names.get(K) : K) || g.none, Spent: spent.get(K) ?? 0, at: { [by]: K || "none" } })),
        warning: undated ? `${unit(undated, "campaigns")} ${undated === 1 ? "has" : "have"} spend typed on the ads without a date, so it isn't counted in these dates.` : null,
      };
    },
  },
  {
    key: "month-by-month", label: "Month by month", right: "sa-leads", person: true, project: true,
    note: "Leads by the month they came: did later months do better?",
    columns: () => [
      text("Name", "Came in"), num("Leads", "Leads", { top: true, open: leads() }), result("Reached"), result("Visited", "Visited", { top: true }), result("Booked", "Booked", { top: true }),
      ratio("BookedPct", "Booked %", ["Booked", "Leads"], "pct", { top: true }), result("Lost"), num("StillOpen", "Still open", { open: leads({ figure: "OpenLeads" }) }),
    ],
    async rows({ ask, from, to }) {
      const found = await ask(resultsBy(`CONVERT(CHAR(7), ${indiaAtSql("l.CreatedAt")}, 126)`, "g.K DESC"));
      return { rows: found.map(({ K, ...x }) => ({
        ...x, Name: monthLabel(K), at: { from: from > `${K}-01` ? from : `${K}-01`, to: to && to < lastDay(K) ? to : lastDay(K) },
      })) };
    },
  },
  {
    key: "sales-team", label: "Sales team", right: "sa-leads", project: true,
    note: "Work done and bookings made in the dates.",
    columns: ({ project, dated }) => [
      text("Name", "Name"), num("NewLeads", "New leads", { open: leads() }), num("NotCalled", "Never called", { open: leads({ figure: "NotCalled" }) }), num("Calls", "Calls", { top: true }),
      num("Visits", "Visits done", { top: true, open: visits({ status: "Completed" }) }), num("NoShow", "Didn't come", { open: visits({ status: "NoShow" }) }),
      num("Booked", "Booked", { top: true, open: leads({ result: "Booked" }, ["bookedFrom", "bookedTo"]) }),
      // A target is for a whole month and every project.
      ...(project || !dated ? [] : [num("Target", "Target", { top: true })]),
      amount("BookingValue", "Booking value", { top: true }), num("Cancelled", "Cancelled"), num("Lost", "Lost", { open: leads({ stage: "Lost" }, ["lostFrom", "lostTo"]) }),
    ],
    async rows({ req, pool, ask, from, to, today }) {
      const [byLead, calls, visited, data] = await Promise.all([
        ask((scope) => `
          WITH r AS (${LEAD_RESULT_SQL})
          SELECT x.UserId, x.LeadId, SUM(x.NewLeads) AS NewLeads, SUM(x.NotCalled) AS NotCalled, SUM(x.Booked) AS Booked, SUM(x.BookingValue) AS BookingValue, SUM(x.Cancelled) AS Cancelled, SUM(x.Lost) AS Lost
          FROM (SELECT l.AssignedSalespersonId AS UserId, l.AssignedTeamLeadId AS LeadId, came.Yes AS NewLeads,
              CASE WHEN came.Yes = 1 AND ${NOT_CALLED_SQL} THEN 1 ELSE 0 END AS NotCalled,
              CASE WHEN r.Booked = 1 AND ${inDates("r.BookingDate")} THEN 1 ELSE 0 END AS Booked,
              CASE WHEN r.Booked = 1 AND ${inDates("r.BookingDate")} THEN r.BookingValue ELSE 0 END AS BookingValue,
              CASE WHEN r.Cancelled = 1 AND EXISTS (SELECT 1 FROM dbo.CrmBooking bk WHERE bk.ApplicationId = l.CrmApplicationId AND bk.Status IN ${DEAD_BOOKING_SQL} AND ${inDates("bk.BookingDate")}) THEN 1 ELSE 0 END AS Cancelled,
              CASE WHEN l.Status = 'Lost' AND ${inDaysSql("stage.Since")} THEN 1 ELSE 0 END AS Lost
            FROM r JOIN dbo.SaLead l ON l.Id = r.Id ${STAGE_SINCE_SQL}
            OUTER APPLY (SELECT CASE WHEN ${inDaysSql("l.CreatedAt")} THEN 1 ELSE 0 END AS Yes) came
            WHERE ${scope}) x
          GROUP BY x.UserId, x.LeadId`),
        // Work counts for whoever did it, also on a lead that is someone else's.
        ask((scope) => `SELECT a.CreatedBy AS UserId, COUNT(*) AS Calls FROM dbo.SaLeadActivity a JOIN dbo.SaLead l ON l.Id = a.LeadId
          WHERE l.IsActive = 1 AND a.ActivityType = 'Call' AND ${inDaysSql("a.CreatedAt")} AND ${scope} GROUP BY a.CreatedBy`, { given: "a.CreatedBy" }),
        ask((scope) => `SELECT w.UserId, ${count("v.Status = 'Completed'", "Visits")}, ${count("v.Status = 'NoShow'", "NoShow")}
          FROM dbo.SaSiteVisit v JOIN dbo.SaLead l ON l.Id = v.LeadId CROSS APPLY (SELECT ISNULL(v.ExecutiveId, l.AssignedSalespersonId) AS UserId) w
          WHERE v.IsActive = 1 AND l.IsActive = 1 AND ${inDates("v.PreferredDate")} AND ${scope} GROUP BY w.UserId`, VISIT_WORK),
        from ? monthTargets(pool, (to || today).slice(0, 7), monthsBetween(from, to || today)) : monthTargets(pool, today.slice(0, 7)),
      ]);
      const byWork = [...calls, ...visited];
      const LEAD_KEYS = ["NewLeads", "NotCalled", "Booked", "BookingValue", "Cancelled", "Lost"];
      const sums = (list, keys) => Object.fromEntries(keys.map((k) => [k, list.reduce((n, x) => n + Number(x[k] || 0), 0)]));
      const row = (Name, mine, ids, more) => ({ Name, ...sums(byLead.filter(mine), LEAD_KEYS), ...sums(byWork.filter((w) => ids.includes(w.UserId)), ["Calls", "Visits", "NoShow"]), ...more });
      const person = (p, more) => row(p.Name || p.Email, (x) => x.UserId === p.Id, [p.Id], { Target: p.Target?.Bookings ?? null, at: { leads: { salesperson: p.Id }, visits: { whose: p.Id } }, ...more });

      const seen = ownFiguresOnly(req) ? targetsFor(req, data) : { teams: data.teams, noTeam: data.noTeam };
      if (!seen.teams) { // a salesperson: their own line
        const me = [...data.teams.flatMap((t) => t.members), ...data.noTeam].find((p) => p.Id === actorId(req));
        const rows = me ? [person(me)] : [];
        return { rows, total: rows[0] ?? {} };
      }
      const rows = [];
      for (const t of seen.teams) {
        const ids = [...new Set([t.TeamLeadUserId, ...t.members.map((p) => p.Id)])];
        rows.push(row(t.Name, (x) => x.LeadId === t.TeamLeadUserId, ids, { Target: t.Target?.Bookings ?? null, group: true, at: { leads: { team: t.TeamLeadUserId } } }));
        rows.push(...t.members.map((p) => person(p, { under: true })));
      }
      rows.push(...seen.noTeam.map((p) => person(p)));
      // Whoever else did some of it: a team lead, someone who has left, someone of another role. And leads with no salesperson.
      const listed = new Set(rows.filter((x) => x.at.leads.salesperson).map((x) => x.at.leads.salesperson));
      const others = [...new Set([...byLead, ...byWork].map((x) => x.UserId))].filter((id) => id && !listed.has(id));
      const names = await namesOf(pool, "dbo.Users", others, PERSON);
      const did = (x) => [...LEAD_KEYS, "Calls", "Visits", "NoShow"].some((k) => x[k]);
      rows.push(...others.map((id) => person({ Id: id, Name: names.get(id) || "Unknown" })).filter(did));
      const nobody = row("No salesperson yet", (x) => !x.UserId, [null], { Target: null, at: null });
      if (did(nobody)) rows.push(nobody);
      const targets = [...seen.teams, ...seen.noTeam].map((x) => x.Target?.Bookings).filter((n) => n != null);
      return { rows, total: { ...sums(byLead, LEAD_KEYS), ...sums(byWork, ["Calls", "Visits", "NoShow"]), Target: targets.length ? targets.reduce((a, b) => a + b, 0) : null } };
    },
  },
  {
    key: "first-call", label: "First call", right: "sa-leads", person: true, project: true,
    note: "How long a new lead waited for its first call, and how many of each booked.",
    columns: () => [text("Name", "First called"), num("Leads", "Leads", { top: true, open: leads() }), result("Visited", "Visited", { top: true }), result("Booked", "Booked", { top: true }), ratio("BookedPct", "Booked %", ["Booked", "Leads"], "pct", { top: true })],
    async rows({ ask, limits }) {
      const found = await ask(resultsBy("called.Band", "g.K", FIRST_CALL_SQL));
      const bands = { quick: `Within ${unit(limits.callHours, "hours")}`, day: "Same day", days: `Within ${unit(limits.callDays, "days")}`, later: "Later", never: "Never called" };
      return { rows: Object.entries(bands).map(([K, Name]) => ({ Leads: 0, Visited: 0, Booked: 0, ...found.find((x) => x.K === K), Name, at: { firstCall: K } })) };
    },
  },
  {
    key: "site-visits", label: "Site visits", right: "sa-site-visits", groups: VISIT_GROUPS, person: true, project: true,
    note: "Visits planned for the dates.",
    columns: ({ by }) => [
      text("Name", VISIT_GROUPS[by].label), num("Planned", "Planned", { top: true, open: visits() }), num("Done", "Done", { top: true, open: visits({ status: "Completed" }) }),
      num("NoShow", "Didn't come", { top: true, open: visits({ status: "NoShow" }) }), num("Cancelled", "Cancelled", { open: visits({ status: "Cancelled" }) }),
      num("NotMarked", "Not marked", { top: true, open: visits({ figure: "Overdue" }) }), num("BookedAfter", "Booked after", { top: true }),
    ],
    async rows({ pool, ask, by }) {
      const g = VISIT_GROUPS[by];
      const is = (s, as) => count(`v.Status = '${s}'`, as);
      const found = await ask((scope) => `
        SELECT ${g.key} AS K, COUNT(*) AS Planned, ${is("Completed", "Done")}, ${is("NoShow", "NoShow")}, ${is("Cancelled", "Cancelled")},
          ${count(`${openVisitSql("v.")} AND v.PreferredDate < ${INDIA_TODAY_SQL}`, "NotMarked")},
          COUNT(DISTINCT CASE WHEN v.Status = 'Completed' AND bk.BookingDate >= v.PreferredDate THEN l.Id END) AS BookedAfter
        FROM dbo.SaSiteVisit v JOIN dbo.SaLead l ON l.Id = v.LeadId LEFT JOIN dbo.CrmBooking bk ON bk.Id = l.CrmBookingId AND ${LIVE_BOOKING_SQL}
        WHERE v.IsActive = 1 AND l.IsActive = 1 AND ${inDates("v.PreferredDate")} AND ${scope} GROUP BY ${g.key} ORDER BY COUNT(*) DESC`, VISIT_WORK);
      const names = g.names ? await g.names(pool, found.map((x) => x.K)) : null;
      return { rows: found.map(({ K, ...x }) => ({ ...x, Name: (names ? names.get(K) : K) || g.none, at: K ? { [by]: K } : null })) };
    },
  },
  {
    key: "lost-leads", label: "Lost leads", right: "sa-leads", person: true, project: true,
    note: "Leads lost in the dates, and why.",
    columns: () => {
      const lost = (at) => leads({ stage: "Lost", ...at }, ["lostFrom", "lostTo"]);
      return [text("Name", "Reason"), num("Lost", "Lost", { top: true, open: lost() }), ratio("Share", "Share", ["Lost", "AllLost"]), num("AfterVisit", "Lost after a visit", { top: true, open: lost({ result: "Visited" }) }), num("Again", "To contact again", { top: true })];
    },
    async rows({ ask }) {
      const found = await ask((scope) => `
        WITH r AS (${LEAD_RESULT_SQL})
        SELECT l.LostReason AS K, COUNT(*) AS Lost, ${total("Visited").replace("AS Visited", "AS AfterVisit")}, ${count("l.ContactAgainOn IS NOT NULL", "Again")}
        FROM r JOIN dbo.SaLead l ON l.Id = r.Id ${STAGE_SINCE_SQL}
        WHERE l.Status = 'Lost' AND ${inDaysSql("stage.Since")} AND ${scope} GROUP BY l.LostReason ORDER BY COUNT(*) DESC`);
      const AllLost = found.reduce((n, x) => n + x.Lost, 0);
      return { rows: found.map(({ K, ...x }) => ({ ...x, AllLost, Name: K || "No reason given", at: { reason: K || "none" } })), total: { AllLost } };
    },
  },
  {
    key: "units-shown", label: "Units shown", right: "sa-leads", person: true, project: true,
    note: "What customers thought of the units they were shown.",
    columns: () => [
      text("Name", "Unit"), text("Block", "Block"), text("Project", "Project"), num("Shown", "Shown", { top: true }), num("Liked", "Liked", { top: true }), num("NotLiked", "Not liked", { top: true }),
      amount("Lowest", "Lowest price offered", { sum: false }), amount("Highest", "Highest price offered", { sum: false }), text("Booked", "Booked"),
    ],
    async rows({ ask }) {
      return { rows: await ask((scope) => `
        SELECT u.UnitName AS Name, blk.BlockName AS Block, pr.name AS Project, COUNT(*) AS Shown, ${count("s.Reaction = 'Liked'", "Liked")}, ${count("s.Reaction = 'NotLiked'", "NotLiked")},
          MIN(s.OfferedPrice) AS Lowest, MAX(s.OfferedPrice) AS Highest, MAX(CASE WHEN bk.UnitId = u.Id THEN 'Yes' END) AS Booked
        FROM dbo.SaLeadUnit s JOIN dbo.SaLead l ON l.Id = s.LeadId AND l.IsActive = 1 JOIN dbo.UnitMaster u ON u.Id = s.UnitId
        LEFT JOIN dbo.BlockMaster blk ON blk.Id = u.BlockId LEFT JOIN dbo.enterprise pr ON pr.id = u.ProjectId
        LEFT JOIN dbo.CrmBooking bk ON bk.Id = l.CrmBookingId AND ${LIVE_BOOKING_SQL}
        WHERE s.IsActive = 1 AND ${inDates(`ISNULL(s.ShownOn, ${indiaDaySql("s.CreatedAt")})`)} AND ${scope}
        GROUP BY u.Id, u.UnitName, blk.BlockName, pr.name ORDER BY Liked DESC, Shown DESC, u.UnitName`, { project: "u.ProjectId = @project" }) };
    },
  },
];

const words = (v) => (typeof v === "string" ? v.trim() : "");
const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(words(v)) && !Number.isNaN(Date.parse(words(v))) ? words(v) : null);
const indiaToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const longDate = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const datesText = (from, to) => (from && to ? ` from ${longDate(from)} to ${longDate(to)}` : from ? ` from ${longDate(from)}` : to ? ` up to ${longDate(to)}` : "");

/** What a request asks a report for. Marketing spend is for the people who run it: never a salesperson or team lead. It isn't
 *  kept by salesperson or project, and only by source or campaign, so it shows only then. */
async function askedOf(req, report) {
  const from = day(req.query.from), to = day(req.query.to);
  const by = report.groups ? (Object.prototype.hasOwnProperty.call(report.groups, words(req.query.by)) ? words(req.query.by) : Object.keys(report.groups)[0]) : null;
  const person = report.person ? parseId(req.query.person) : null;
  const project = report.project ? parseId(req.query.project) : null;
  const seesSpend = !ownFiguresOnly(req) && ((await hasAnyPageAction(req, "sa-reports", ["view"])) || (await hasAnyPageAction(req, "sa-campaigns", ["view"])));
  return { from, to, by, person, project, dated: !!from, spend: seesSpend && person === null && project === null && !!report.groups?.[by]?.spent };
}

/** Runs a report's query with its dates and only the leads (and `also`, work) this person may see, of the salesperson and
 *  project asked for. `also`: `given`, the column naming who the work was given to, and `project`, another meaning of "its project". */
const asker = (req, pool, { from, to, person, project }) => async (query, { given = null, project: ofProject = LEAD_PROJECT_SQL } = {}) => {
  const r = pool.request().input("from", sql.Date, from).input("to", sql.Date, to);
  const conds = [];
  if (person !== null) {
    r.input("person", sql.Int, person);
    conds.push(given ? `(${given} = @person OR (${given} IS NULL AND l.AssignedSalespersonId = @person))` : "l.AssignedSalespersonId = @person");
  }
  if (project !== null) { r.input("project", sql.Int, project); conds.push(ofProject); }
  conds.unshift(applyReportScope(r, req, given));
  return (await r.query(query(conds.join(" AND ")))).recordset;
};

const worked = (columns, row) => {
  for (const c of columns) if (c.of) row[c.key] = Number(row[c.of[1]]) > 0 && (c.type !== "cost" || Number(row[c.of[0]]) > 0) ? (Number(row[c.of[0]]) / Number(row[c.of[1]])) * (c.type === "pct" ? 100 : 1) : null;
  return row;
};

/** The lists this person can open from a figure, narrowed as the report is. The lists show only their own to anyone but the
 *  people who run sales, so a figure of the whole company opens nothing for them. */
async function opens(req, pool, { person, project }) {
  if (!isSaAdmin(req) && !ownFiguresOnly(req)) return {};
  const [seesLeads, seesVisits, names] = await Promise.all([
    hasAnyPageAction(req, "sa-leads", ["view"]), hasAnyPageAction(req, "sa-site-visits", ["view"]), project !== null ? namesOf(pool, "dbo.enterprise", [project]) : new Map(),
  ]);
  return {
    ...(seesLeads && { leads: { ...(person !== null && { salesperson: person }), ...(project !== null && { project }) } }),
    ...(seesVisits && { visits: { view: "all", ...(person !== null && { whose: person }), ...(project !== null && { project: names.get(project) }) } }),
  };
}

// GET / — the reports this person may open, with their columns, and what they can be narrowed by. ?for=reports: the ones
// given to them on the main Reports page (Reports Rights).
router.get("/", async (req, res) => {
  try {
    const pool = getPool();
    const onReports = req.query.for === "reports";
    const all = !onReports && (await hasAnyPageAction(req, "sa-reports", ["view"]));
    const today = indiaToday();
    const [y, m] = today.split("-").map(Number);
    const first = (by) => new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 10);
    const reports = [];
    for (const r of REPORTS) {
      if (!all && !(await hasAnyPageAction(req, onReports ? reportRight(`sa-${r.key}`) : r.right, ["view"]))) continue;
      reports.push({
        key: r.key, label: r.label, note: r.note.replace("{dates}", ""), person: !!r.person && (isSaTeamLead(req) || !ownFiguresOnly(req)), project: !!r.project,
        groups: Object.entries(r.groups ?? {}).map(([key, g]) => ({ key, label: g.label })), columns: r.columns(await askedOf({ user: req.user, marketingHead: req.marketingHead, salesKind: req.salesKind, query: { from: today } }, r)),
      });
    }
    if (!reports.length) return res.json({ reports, periods: [], people: [], projects: [] });
    const [year, projects, targets] = await Promise.all([
      pool.request().input("today", sql.Date, today).query("SELECT TOP 1 CONVERT(CHAR(10), FStartDate, 126) AS StartsOn FROM dbo.FinYear WHERE @today BETWEEN FStartDate AND FEndDate ORDER BY FStatus DESC, FStartDate DESC"),
      pool.request().query(`SELECT id AS Id, name AS Name FROM dbo.enterprise WHERE business_type = 'P' AND ISNULL(discontinue, 0) = 0${projectPredicate(req.projectScope, "id")} ORDER BY name`),
      monthTargets(pool, today.slice(0, 7)),
    ]);
    const seen = ownFiguresOnly(req) ? targetsFor(req, targets) : targets;
    res.json({
      reports, projects: projects.recordset,
      people: (seen.teams ? [...seen.teams.flatMap((t) => t.members), ...seen.noTeam] : []).map((p) => ({ Id: p.Id, Name: p.Name || p.Email })).sort((a, b) => a.Name.localeCompare(b.Name)),
      // The first one with `usual` is what a report opens with.
      periods: [
        { key: "month", label: "This month", from: first(0), to: today },
        { key: "last", label: "Last month", from: first(-1), to: lastDay(first(-1).slice(0, 7)) },
        ...year.recordset.map((f) => ({ key: "year", label: "This financial year", from: f.StartsOn, to: today, usual: true })),
        { key: "all", label: "All time", from: "", to: "" },
      ],
    });
  } catch (err) {
    console.error("[sa-reports] GET error:", err.message);
    res.status(500).json({ error: "Couldn't load the reports." });
  }
});

// GET /<report>?from=&to=&by=&person=&project= — its columns, rows and total.
for (const report of REPORTS) {
  router.get(`/${report.key}`, requireAnyPageRight(["sa-reports", report.right], "view"), async (req, res) => {
    try {
      const pool = getPool();
      const asked = await askedOf(req, report);
      const limits = await readLimits(pool);
      const columns = report.columns(asked);
      const [found, open] = await Promise.all([report.rows({ ...asked, req, pool, limits, today: indiaToday(), ask: asker(req, pool, asked) }), opens(req, pool, asked)]);
      const total = { ...Object.fromEntries(columns.filter((c) => c.sum).map((c) => [c.key, found.rows.reduce((n, x) => n + Number(x[c.key] || 0), 0)])), ...found.total };
      const shown = columns.map((c) => (c.open && !open[c.open.page] ? { ...c, open: undefined } : c));
      res.json({
        note: report.note.replace("{dates}", datesText(asked.from, asked.to)), dates: datesText(asked.from, asked.to).trim() || null, by: asked.by, warning: found.warning ?? null, open,
        columns: shown, rows: found.rows.map((x) => worked(columns, x)), total: worked(columns, total), totalPages: 1,
      });
    } catch (err) {
      console.error(`[sa-reports] GET /${report.key} error:`, err.message);
      res.status(500).json({ error: "Couldn't load the report." });
    }
  });
}

module.exports = router;
