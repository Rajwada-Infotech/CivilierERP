const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight, requireAnyPageRight } = require("../middleware/requirePageRight");
const { projectPredicate, projectAllowed } = require("../services/projectScope");
const { actorId } = require("../services/saAccess");
const { bumpCacheVersion } = require("../redis");
const { bumpFlatMasterCaches } = require("../services/unitLayout");

async function bumpPaymentPlanHierarchyCaches() {
  await Promise.all([
    ...["crm-payment-plans", "unit-master", "block-master", "project-master", "plot-master"].map((k) =>
      bumpCacheVersion(k),
    ),
    bumpFlatMasterCaches(),
  ]).catch(() => {});
}

// A project-scoped user may modify a plan only if it's a global fallback (0 tagged projects)
// or at least one of its tagged projects falls within req.projectScope.
async function planInScope(pool, planId, scope) {
  if (!scope) return true;
  const r = await pool.request().input("pid", sql.Int, planId)
    .query("SELECT ProjectId FROM dbo.CrmPaymentPlanProject WHERE PlanId = @pid AND IsActive = 1");
  if (!r.recordset.length) return true;
  return r.recordset.some((row) => projectAllowed(scope, row.ProjectId));
}

router.use(apiRateLimit);
router.use(authMiddleware);

// Shared by POST / and PUT /:id. `items[0]` is always "Booking" — a fixed ₹
// concept stored on the plan itself (BookingAmount) and never sourced from
// Milestone Master, so it's exempt from the check below. Every OTHER row
// must name a real, active row in dbo.CrmMilestoneMaster — there is no more
// "type a custom name" escape hatch, so a plan's milestone names can never
// drift from that table. Returns { error } if invalid, or
// { error: null, namesById } — the caller uses namesById (not the
// client-supplied MilestoneName) as the actual value stored, so the name
// persisted is always Milestone Master's own live name at save time, never
// whatever the client happened to send.
async function validateItems(pool, items) {
  if (!items.length) return { error: "At least one milestone item is required" };
  const percentages = items.slice(1).map((item) => Number(item.Percent));
  if (percentages.some((pct) => !Number.isFinite(pct) || pct <= 0 || pct > 100)) {
    return { error: "Each payment milestone percentage must be greater than 0 and no more than 100" };
  }
  const totalPct = percentages.reduce((sum, pct) => sum + pct, 0);
  if (Math.round(totalPct * 100) !== 10000) return { error: `Milestone percentages must sum to 100 (currently ${totalPct})` };

  // Guard against the same master milestone (e.g. "Foundation") being picked
  // more than once across rows in the same plan — the Source dropdown is
  // meant to offer each milestone at most once per plan.
  const seenMasterIds = new Set();
  const mmids = [];
  for (const it of items.slice(1)) {
    const mmid = parseInt(it.MilestoneMasterId, 10);
    if (!Number.isFinite(mmid)) return { error: "Every milestone must be selected from Milestone Master — free-typed milestone names are no longer supported." };
    if (seenMasterIds.has(mmid)) return { error: "Each milestone can only appear once per plan" };
    seenMasterIds.add(mmid);
    mmids.push(mmid);
  }

  const result = await pool.request().query("SELECT Id, Name FROM dbo.CrmMilestoneMaster WHERE IsActive = 1");
  const namesById = new Map(result.recordset.map((r) => [r.Id, r.Name]));
  for (const mmid of mmids) {
    if (!namesById.has(mmid)) {
      return { error: "One or more selected milestones no longer exist (or are inactive) in Milestone Master — refresh and reselect." };
    }
    // "Booking" is a fixed ₹ concept handled entirely outside this array
    // (see item #0) — it can never also appear as a % milestone row, even
    // if someone posts its Milestone Master Id directly.
    if (namesById.get(mmid).trim().toLowerCase() === "booking") {
      return { error: `"Booking" is a fixed amount, not a % milestone, and can't be added here.` };
    }
  }
  return { error: null, namesById };
}

// A plan can be tagged to MANY Projects (dbo.CrmPaymentPlanProject, true
// many-to-many as of migration 417 — a Project can have many Plans tagged
// to it, and a Plan can likewise be tagged to many Projects, same shape as
// Bank Master's own Project tagging in crmProjectBanks.js). Optional — an
// untagged plan just never appears in a Project/Block-filtered dropdown but
// is still offered as part of the final "all active plans" fallback
// everywhere. This is the TOP tier of the Project -> Block -> Unit cascade
// Unit Master's own tags (dbo.CrmUnitPaymentPlan) and the Block tags
// (dbo.CrmBlockPaymentPlan) sit below — see
// crmEntityCreation.js's getApplicablePaymentPlans/resolveApplicationPaymentPlan
// for the single place that walks the whole cascade.
const PLAN_SELECT = `
  SELECT p.Id, p.PlanName, p.Description, p.BookingAmount, p.IsActive, p.CreatedAt,
         (SELECT COUNT(*) FROM dbo.CrmPaymentPlanTemplateItem i WHERE i.PlanTemplateId = p.Id) AS ItemCount,
         (SELECT SUM([Percent]) FROM dbo.CrmPaymentPlanTemplateItem i WHERE i.PlanTemplateId = p.Id) AS TotalPercent,
         (SELECT ISNULL(mm.Name, i.MilestoneName) AS name, i.[Percent] AS pct
          FROM dbo.CrmPaymentPlanTemplateItem i
          LEFT JOIN dbo.CrmMilestoneMaster mm ON mm.Id = i.MilestoneMasterId
          WHERE i.PlanTemplateId = p.Id
          ORDER BY i.MilestoneNo
          FOR JSON PATH) AS MilestonesJson,
         (SELECT COUNT(*) FROM dbo.CrmBlockPaymentPlan bpp WHERE bpp.PlanId = p.Id AND bpp.IsActive = 1) AS BlockCount,
         (SELECT COUNT(*) FROM dbo.CrmUnitPaymentPlan upp WHERE upp.PlanId = p.Id AND upp.IsActive = 1) AS UnitCount,
         (SELECT COUNT(*) FROM dbo.CrmBooking bk WHERE bk.PaymentPlanId = p.Id AND bk.IsActive = 1) AS ActiveBookingCount,
         (SELECT COUNT(*) FROM dbo.CrmBooking bk WHERE bk.PaymentPlanId = p.Id) AS TotalBookingCount,
         (SELECT COUNT(*) FROM dbo.CrmApplication a WHERE a.PaymentPlanId = p.Id AND a.Status NOT IN ('Cancelled', 'Converted', 'Expired', 'Rejected')) AS OpenApplicationCount,
         proj.ProjectsJson, proj.ProjectIds,
         (
           SELECT bpp.BlockId, b.BlockName, b.ProjectId, e2.name AS ProjectName
           FROM dbo.CrmBlockPaymentPlan bpp
           JOIN dbo.BlockMaster b ON b.Id = bpp.BlockId
           LEFT JOIN dbo.enterprise e2 ON e2.id = b.ProjectId AND e2.business_type = 'P'
           WHERE bpp.PlanId = p.Id AND bpp.IsActive = 1
           ORDER BY e2.name, b.BlockName
           FOR JSON PATH
         ) AS BlocksJson
  FROM dbo.CrmPaymentPlanTemplate p
  OUTER APPLY (
    SELECT
      (
        SELECT cpp.ProjectId, e.name AS ProjectName
        FROM dbo.CrmPaymentPlanProject cpp
        JOIN dbo.enterprise e ON e.id = cpp.ProjectId AND e.business_type = 'P'
        WHERE cpp.PlanId = p.Id AND cpp.IsActive = 1
        ORDER BY e.name
        FOR JSON PATH
      ) AS ProjectsJson,
      -- Plain comma-joined id list — CrmApplication.tsx's own
      -- projectTaggedPaymentPlans filter (and any other consumer of the bare
      -- GET / list) reads this directly the same way it already reads
      -- Unit/Block PaymentPlanIds, so it needs no JSON parsing to check
      -- "is this plan tagged to my project".
      (
        SELECT STRING_AGG(CAST(cpp2.ProjectId AS NVARCHAR(20)), ',')
        FROM dbo.CrmPaymentPlanProject cpp2
        WHERE cpp2.PlanId = p.Id AND cpp2.IsActive = 1
      ) AS ProjectIds
  ) proj
`;

// Sets this plan's full set of tagged Projects (replaces whatever was
// tagged before) — deactivate-all-then-upsert-each, same pattern as
// crmProjectBanks.js's syncBankProjectTags one tier over (Bank <-> Project)
// and unitMaster.js's syncUnitPaymentPlanTags one tier below (Unit <->
// Plan). Pass an empty array to clear all tags.
// A user limited to some projects changes only the tags inside them: tags on other projects are neither removed nor
// added, whatever is sent. Before, saving a plan wiped every tag the user couldn't see, and could tag any project.
async function syncPaymentPlanProjectTags(db, planId, projectIds, scope) {
  await db.request().input("pid", sql.Int, planId)
    .query(`UPDATE dbo.CrmPaymentPlanProject SET IsActive = 0 WHERE PlanId = @pid${projectPredicate(scope, "ProjectId")}`);
  for (const projectId of projectIds) {
    if (!Number.isFinite(projectId) || !projectAllowed(scope, projectId)) continue;
    await db.request()
      .input("pid", sql.Int, planId)
      .input("proj", sql.Int, projectId)
      .query(`
        MERGE dbo.CrmPaymentPlanProject AS tgt
        USING (SELECT @pid AS PlanId, @proj AS ProjectId) AS src
        ON tgt.PlanId = src.PlanId AND tgt.ProjectId = src.ProjectId
        WHEN MATCHED THEN UPDATE SET IsActive = 1
        WHEN NOT MATCHED THEN INSERT (PlanId, ProjectId, IsActive, CreatedAt) VALUES (src.PlanId, src.ProjectId, 1, SYSDATETIME());
      `);
  }
}

// GET / — every plan. ?isActive=1 filters to active-only (used by Unit
// Master's tag picker and the Application wizard's dropdown); the plan
// management page itself omits the param so it can still see/reactivate
// inactive plans.
// Unit and Block Master tag units / blocks with plans from this list, so their users may read it too.
router.get("/", requireAnyPageRight(["crm-payment-plans", "followup-unit-master", "followup-block-master", "crm-applications", "crm-parking-booking"], "view"), async (req, res) => {
  try {
    const pool = getPool();
    const showAll = req.query.showAll === "true";
    const companyId = req.query.companyId ? parseInt(req.query.companyId, 10) : null;
    const projectId = req.query.projectId ? parseInt(req.query.projectId, 10) : null;
    const req0 = pool.request();
    const conds = [];
    if (!showAll) conds.push("p.IsActive = 1");
    // A plan can tag to many Projects (dbo.CrmPaymentPlanProject) — there is
    // no Block dimension on a plan. Project filter is a direct EXISTS (works
    // the same regardless of how many projects are tagged); Company filter
    // walks up to any tagged project's parent (enterprise.company_id). Done
    // via EXISTS rather than the PLAN_SELECT OUTER APPLY alias so the clause
    // sits at the same query level cleanly (SQL Server won't let a WHERE
    // reference a SELECT-list alias).
    if (projectId) {
      req0.input("projectId", sql.Int, projectId);
      conds.push("EXISTS (SELECT 1 FROM dbo.CrmPaymentPlanProject cpp WHERE cpp.PlanId = p.Id AND cpp.IsActive = 1 AND cpp.ProjectId = @projectId)");
    }
    if (companyId) {
      req0.input("companyId", sql.Int, companyId);
      conds.push(
        "EXISTS (SELECT 1 FROM dbo.CrmPaymentPlanProject cpp JOIN dbo.enterprise e ON e.id = cpp.ProjectId AND e.business_type = 'P' WHERE cpp.PlanId = p.Id AND cpp.IsActive = 1 AND (e.company_id = @companyId OR EXISTS (SELECT 1 FROM dbo.ProjectCompanies pc WHERE pc.ProjectId = e.id AND pc.CompanyId = @companyId)))",
      );
    }
    const where = conds.length ? "WHERE " + conds.join(" AND ") : "";

    if (!req.query.page) {
      const result = await req0.query(`${PLAN_SELECT} ${where} ORDER BY p.CreatedAt DESC`);
      return res.json(result.recordset);
    }

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize, 10) || 20));
    const offset = (page - 1) * pageSize;
    req0.input("offset", sql.Int, offset);
    req0.input("pageSize", sql.Int, pageSize);
    const [result, countResult] = await Promise.all([
      req0.query(`${PLAN_SELECT} ${where} ORDER BY p.CreatedAt DESC OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`),
      pool.request()
        .input("companyId2", sql.Int, companyId)
        .input("projectId2", sql.Int, projectId)
        .query(`
          SELECT COUNT(*) AS total
          FROM dbo.CrmPaymentPlanTemplate p
          WHERE ${showAll ? "1=1" : "p.IsActive = 1"}
            AND (@projectId2 IS NULL OR EXISTS (SELECT 1 FROM dbo.CrmPaymentPlanProject cpp WHERE cpp.PlanId = p.Id AND cpp.IsActive = 1 AND cpp.ProjectId = @projectId2))
            AND (@companyId2 IS NULL OR EXISTS (SELECT 1 FROM dbo.CrmPaymentPlanProject cpp JOIN dbo.enterprise e ON e.id = cpp.ProjectId AND e.business_type = 'P' WHERE cpp.PlanId = p.Id AND cpp.IsActive = 1 AND (e.company_id = @companyId2 OR EXISTS (SELECT 1 FROM dbo.ProjectCompanies pc WHERE pc.ProjectId = e.id AND pc.CompanyId = @companyId2))))
        `),
    ]);
    res.json({ rows: result.recordset, total: countResult.recordset[0].total, page, pageSize });
  } catch (e) {
    console.error("[crm-payment-plans] GET error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

router.get("/:id", requirePageRight("crm-payment-plans", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: "Invalid id" });
    const [planRes, itemsRes] = await Promise.all([
      pool.request().input("id", sql.Int, id).query(`${PLAN_SELECT} WHERE p.Id = @id`),
      pool.request().input("id", sql.Int, id).query(`
        SELECT i.*, mm.Name AS LiveMilestoneName
        FROM dbo.CrmPaymentPlanTemplateItem i
        LEFT JOIN dbo.CrmMilestoneMaster mm ON mm.Id = i.MilestoneMasterId
        WHERE i.PlanTemplateId = @id
        ORDER BY i.MilestoneNo
      `),
    ]);
    if (!planRes.recordset[0]) return res.status(404).json({ error: "Payment plan not found" });
    // LiveMilestoneName comes from a LEFT JOIN to CrmMilestoneMaster, so a
    // rename there is picked up here immediately; it's null for custom
    // (MilestoneMasterId-less) rows and for Booking, which keep their
    // originally-stored MilestoneName.
    const items = itemsRes.recordset.map((it) => {
      const { LiveMilestoneName, ...rest } = it;
      return { ...rest, MilestoneName: LiveMilestoneName || it.MilestoneName };
    });
    res.json({ plan: planRes.recordset[0], items });
  } catch (e) {
    console.error("[crm-payment-plans] GET /:id error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// POST / — create a plan template with its milestone breakdown; percentages
// must sum to 100. No scope to set anymore — every plan is available to be
// tagged onto any unit from Unit Master.
router.post("/", requirePageRight("crm-payment-plans", "create"), async (req, res) => {
  const pool = getPool();
  const tx = pool.transaction();
  try {
    const b = req.body;
    if (!b.PlanName?.trim()) return res.status(400).json({ error: "PlanName is required" });
    // Booking is a fixed ₹ amount decided at plan-creation time, not typed
    // fresh per booking and not a % of the plan (see CrmPaymentPlans.tsx).
    const bookingAmount = parseFloat(b.BookingAmount);
    if (!(bookingAmount >= 0)) return res.status(400).json({ error: "Booking Amount is required" });
    const items = Array.isArray(b.Items) ? b.Items : [];
    const { error: itemsError, namesById } = await validateItems(pool, items);
    if (itemsError) return res.status(400).json({ error: itemsError });

    await tx.begin();
    const planResult = await tx.request()
      .input("name", sql.NVarChar(200), b.PlanName.trim())
      .input("desc", sql.NVarChar(500), b.Description || null)
      .input("bamt", sql.Decimal(18,2), bookingAmount)
      .input("cb",   sql.Int,           actorId(req))
      .query(`
        INSERT INTO dbo.CrmPaymentPlanTemplate (PlanName, Description, BookingAmount, IsActive, CreatedBy, CreatedAt)
        OUTPUT INSERTED.Id
        VALUES (@name, @desc, @bamt, 1, @cb, SYSDATETIME())
      `);
    const planId = planResult.recordset[0].Id;

    for (let idx = 0; idx < items.length; idx++) {
      const isBooking = idx === 0;
      const mmid = isBooking ? null : parseInt(items[idx].MilestoneMasterId, 10);
      await tx.request()
        .input("pid",  sql.Int,           planId)
        .input("mno",  sql.Int,           idx + 1)
        // Always Milestone Master's own live Name — never the client-supplied
        // MilestoneName — so this can never drift from that table. Booking
        // is the one fixed exception: it has no Milestone Master row.
        .input("mname",sql.NVarChar(200), isBooking ? "Booking" : namesById.get(mmid))
        .input("mmid", sql.Int,           mmid)
        .input("pct",  sql.Decimal(5,2),  isBooking ? 0 : parseFloat(items[idx].Percent))
        .query(`
          INSERT INTO dbo.CrmPaymentPlanTemplateItem (PlanTemplateId, MilestoneNo, MilestoneName, MilestoneMasterId, [Percent])
          VALUES (@pid, @mno, @mname, @mmid, @pct)
        `);
    }

    if (Array.isArray(b.ProjectIds) && b.ProjectIds.length) {
      await syncPaymentPlanProjectTags(tx, planId, b.ProjectIds.map((p) => parseInt(p, 10)), req.projectScope);
    }

    await tx.commit();
    await bumpPaymentPlanHierarchyCaches();

    res.status(201).json({ success: true, id: planId });
  } catch (e) {
    await tx.rollback();
    if (e.message?.includes("UNIQUE") || e.message?.includes("unique")) {
      return res.status(409).json({ error: "A plan with this name already exists" });
    }
    console.error("[crm-payment-plans] POST error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PUT /:id — updates Name/Description/IsActive. If an `Items` array is also
// supplied, replaces the milestone breakdown entirely (same sum-to-100
// validation as create). This only corrects the TEMPLATE — any booking that
// already generated its CrmPaymentMilestone schedule from this plan keeps
// its existing (already-materialized) schedule untouched; only bookings
// created after this edit pick up the new split.
router.put("/:id", requirePageRight("crm-payment-plans", "edit"), async (req, res) => {
  const pool = getPool();
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  if (!(await planInScope(pool, id, req.projectScope))) {
    return res.status(403).json({ error: "You don't have access to this payment plan's tagged projects." });
  }
  const b = req.body;
  if (Object.prototype.hasOwnProperty.call(b ?? {}, "PlanName") && !String(b.PlanName || "").trim()) {
    return res.status(400).json({ error: "PlanName cannot be blank" });
  }
  const items = Array.isArray(b.Items) ? b.Items : null;
  let namesById = null;
  if (items) {
    const validated = await validateItems(pool, items);
    if (validated.error) return res.status(400).json({ error: validated.error });
    namesById = validated.namesById;
  }
  // Only touch BookingAmount if the caller actually sent one — PUT is also
  // used for lightweight Name/Description/IsActive edits that don't resend
  // the whole form.
  const bookingAmountProvided = b.BookingAmount != null && b.BookingAmount !== "";
  const bookingAmount = bookingAmountProvided ? parseFloat(b.BookingAmount) : null;
  if (bookingAmountProvided && !(bookingAmount >= 0)) return res.status(400).json({ error: "Booking Amount must be a valid non-negative number" });

  const tx = pool.transaction();
  try {
    await tx.begin();
    await tx.request()
      .input("id",   sql.Int,  id)
      .input("name", sql.NVarChar(200), b.PlanName?.trim() || null)
      .input("desc", sql.NVarChar(500), b.Description || null)
      .input("bamt", sql.Decimal(18,2), bookingAmount)
      .input("bamtProvided", sql.Bit, bookingAmountProvided ? 1 : 0)
      .input("active", sql.Bit, b.IsActive !== false ? 1 : 0)
      .query(`
        UPDATE dbo.CrmPaymentPlanTemplate SET
          PlanName = ISNULL(@name, PlanName),
          Description = @desc,
          BookingAmount = CASE WHEN @bamtProvided = 1 THEN @bamt ELSE BookingAmount END,
          IsActive = @active
        WHERE Id = @id
      `);

    if (items) {
      await tx.request().input("id", sql.Int, id)
        .query("DELETE FROM dbo.CrmPaymentPlanTemplateItem WHERE PlanTemplateId = @id");
      for (let idx = 0; idx < items.length; idx++) {
        const isBooking = idx === 0;
        const mmid = isBooking ? null : parseInt(items[idx].MilestoneMasterId, 10);
        await tx.request()
          .input("pid",  sql.Int,           id)
          .input("mno",  sql.Int,           idx + 1)
          // Always Milestone Master's own live Name — never the
          // client-supplied MilestoneName — same reasoning as POST /.
          .input("mname",sql.NVarChar(200), isBooking ? "Booking" : namesById.get(mmid))
          .input("mmid", sql.Int,           mmid)
          .input("pct",  sql.Decimal(5,2),  isBooking ? 0 : parseFloat(items[idx].Percent))
          .query(`
            INSERT INTO dbo.CrmPaymentPlanTemplateItem (PlanTemplateId, MilestoneNo, MilestoneName, MilestoneMasterId, [Percent])
            VALUES (@pid, @mno, @mname, @mmid, @pct)
          `);
      }
    }

    // Keep Project tag replacement atomic with the template edits. A failed
    // tag write must not leave a committed plan update behind.
    if (Object.prototype.hasOwnProperty.call(b, "ProjectIds")) {
      const projectIds = Array.isArray(b.ProjectIds) ? b.ProjectIds.map((p) => parseInt(p, 10)) : [];
      await syncPaymentPlanProjectTags(tx, id, projectIds, req.projectScope);
    }

    await tx.commit();
    await bumpPaymentPlanHierarchyCaches();

    const usage = await pool.request().input("id", sql.Int, id)
      .query("SELECT COUNT(*) AS Cnt FROM dbo.CrmBooking WHERE PaymentPlanId = @id AND IsActive = 1");
    res.json({ success: true, bookingsUsingPlan: usage.recordset[0].Cnt });
  } catch (e) {
    await tx.rollback();
    if (e.message?.includes("UNIQUE") || e.message?.includes("unique")) {
      return res.status(409).json({ error: "A plan with this name already exists" });
    }
    console.error("[crm-payment-plans] PUT error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

// PATCH /bulk-status — atomic multi-plan active/inactive toggle with hierarchy cache bump
router.patch("/bulk-status", requirePageRight("crm-payment-plans", "edit"), async (req, res) => {
  const { Ids, IsActive } = req.body ?? {};
  if (typeof IsActive !== "boolean") return res.status(400).json({ error: "IsActive (boolean) is required" });
  const ids = Array.isArray(Ids)
    ? [...new Set(Ids.map((x) => parseInt(x, 10)).filter((n) => Number.isFinite(n) && n > 0))]
    : [];
  if (ids.length === 0) return res.status(400).json({ error: "Ids (non-empty number array) is required" });
  if (ids.length > 500) return res.status(400).json({ error: "Maximum 500 plans per batch" });

  try {
    const pool = getPool();
    const request = pool.request().input("IsActive", sql.Bit, IsActive ? 1 : 0);
    const placeholders = ids.map((v, i) => {
      const k = `id${i}`;
      request.input(k, sql.Int, v);
      return `@${k}`;
    });
    const upd = await request.query(`
      UPDATE dbo.CrmPaymentPlanTemplate
      SET IsActive = @IsActive
      WHERE Id IN (${placeholders.join(",")})
    `);
    const updatedCount = upd.rowsAffected?.[0] ?? 0;
    if (!updatedCount) return res.status(404).json({ error: "Payment plan(s) not found" });
    await bumpPaymentPlanHierarchyCaches();
    res.json({
      message: `${updatedCount} plan${updatedCount === 1 ? "" : "s"} ${IsActive ? "activated" : "deactivated"}`,
      updatedCount,
      IsActive,
    });
  } catch (err) {
    console.error("[crm-payment-plans] PATCH bulk-status error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// PATCH /:id/status — lightweight active/inactive toggle without touching milestone items or tags
router.patch("/:id/status", requirePageRight("crm-payment-plans", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  const { IsActive } = req.body ?? {};
  if (typeof IsActive !== "boolean") return res.status(400).json({ error: "IsActive (boolean) is required" });
  try {
    const pool = getPool();
    if (!(await planInScope(pool, id, req.projectScope))) {
      return res.status(403).json({ error: "You don't have access to this payment plan's tagged projects." });
    }
    const upd = await pool
      .request()
      .input("id", sql.Int, id)
      .input("IsActive", sql.Bit, IsActive ? 1 : 0)
      .query("UPDATE dbo.CrmPaymentPlanTemplate SET IsActive = @IsActive WHERE Id = @id");
    if (!upd.rowsAffected[0]) return res.status(404).json({ error: "Payment plan not found" });
    await bumpPaymentPlanHierarchyCaches();
    res.json({ message: IsActive ? "Plan activated" : "Plan deactivated", IsActive });
  } catch (err) {
    console.error("[crm-payment-plans] PATCH status error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// GET /:id/inspector — live 360° cascade usage across Projects -> Blocks -> Units -> Applications -> Bookings
router.get("/:id/inspector", requirePageRight("crm-payment-plans", "view"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const [planRes, itemsRes, blocksRes, unitsRes, bookingsRes, appCountRes] = await Promise.all([
      pool.request().input("id", sql.Int, id).query(`${PLAN_SELECT} WHERE p.Id = @id`),
      pool.request().input("id", sql.Int, id).query(`
        SELECT i.*, mm.Name AS LiveMilestoneName
        FROM dbo.CrmPaymentPlanTemplateItem i
        LEFT JOIN dbo.CrmMilestoneMaster mm ON mm.Id = i.MilestoneMasterId
        WHERE i.PlanTemplateId = @id
        ORDER BY i.MilestoneNo
      `),
      pool.request().input("id", sql.Int, id).query(`
        SELECT b.Id AS BlockId, b.BlockName, b.ProjectId, e.name AS ProjectName
        FROM dbo.CrmBlockPaymentPlan bpp
        JOIN dbo.BlockMaster b ON b.Id = bpp.BlockId
        LEFT JOIN dbo.enterprise e ON e.id = b.ProjectId AND e.business_type = 'P'
        WHERE bpp.PlanId = @id AND bpp.IsActive = 1
        ORDER BY e.name, b.BlockName
      `),
      pool.request().input("id", sql.Int, id).query(`
        SELECT TOP 100 u.Id AS UnitId, u.UnitName, u.FloorNo, b.BlockName, e.name AS ProjectName
        FROM dbo.CrmUnitPaymentPlan upp
        JOIN dbo.UnitMaster u ON u.Id = upp.UnitId
        LEFT JOIN dbo.BlockMaster b ON b.Id = u.BlockId
        LEFT JOIN dbo.enterprise e ON e.id = u.ProjectId AND e.business_type = 'P'
        WHERE upp.PlanId = @id AND upp.IsActive = 1
        ORDER BY e.name, b.BlockName, u.UnitName
      `),
      pool.request().input("id", sql.Int, id).query(`
        SELECT TOP 25 bk.Id, bk.BookingNo, bk.Status, COALESCE(u.UnitName, bk.UnitNo) AS UnitNo, e.name AS ProjectName
        FROM dbo.CrmBooking bk
        LEFT JOIN dbo.UnitMaster u ON u.Id = bk.UnitId
        LEFT JOIN dbo.enterprise e ON e.id = bk.ProjectId AND e.business_type = 'P'
        WHERE bk.PaymentPlanId = @id AND bk.IsActive = 1
        ORDER BY bk.Id DESC
      `),
      pool.request().input("id", sql.Int, id).query(
        "SELECT COUNT(*) AS Cnt FROM dbo.CrmApplication WHERE PaymentPlanId = @id AND Status NOT IN ('Cancelled', 'Converted', 'Expired', 'Rejected')",
      ),
    ]);

    const plan = planRes.recordset[0];
    if (!plan) return res.status(404).json({ error: "Payment plan not found" });

    const items = (itemsRes.recordset || []).map((it) => {
      const { LiveMilestoneName, ...rest } = it;
      return { ...rest, MilestoneName: LiveMilestoneName || it.MilestoneName };
    });

    const activeBookings = Number(plan.ActiveBookingCount || 0);
    const totalBookings = Number(plan.TotalBookingCount || 0);
    const openApplications = Number(appCountRes.recordset[0]?.Cnt || 0);
    let taggedProjects = [];
    try { taggedProjects = plan.ProjectsJson ? JSON.parse(plan.ProjectsJson) : []; } catch { taggedProjects = []; }

    let deleteBlocker = null;
    if (activeBookings > 0) deleteBlocker = `${activeBookings} active booking(s) use this plan`;
    else if (totalBookings > 0) deleteBlocker = `${totalBookings} historical booking(s) reference this plan`;
    else if (openApplications > 0) deleteBlocker = `${openApplications} open application(s) use this plan`;
    else if (taggedProjects.length > 0) deleteBlocker = `Tagged to ${taggedProjects.length} active project(s) — untag first`;

    res.json({
      plan,
      items,
      cascade: {
        projects: taggedProjects,
        blocks: blocksRes.recordset || [],
        units: unitsRes.recordset || [],
      },
      usage: {
        activeBookings,
        totalBookings,
        openApplications,
        recentBookings: bookingsRes.recordset || [],
      },
      deleteBlocker,
    });
  } catch (err) {
    console.error("[crm-payment-plans] GET inspector error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// DELETE /:id — blocked (409, no cascade) if this plan is in active use
// anywhere up the hierarchy: already the PaymentPlanId on an active
// Booking, or tagged to an active Project via CrmPaymentPlanProject. Same
// "block, don't cascade-delete" shape as Milestone Master's own DELETE
// guard above. Only checks the two tiers confirmed in this file — the
// Unit/Block tag tables mentioned in PLAN_SELECT's comment
// (CrmUnitPaymentPlan / CrmBlockPaymentPlan) aren't checked here yet since
// their column names haven't been confirmed.
router.delete("/:id", requirePageRight("crm-payment-plans", "delete"), async (req, res) => {
  const pool = getPool();
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    if (!(await planInScope(pool, id, req.projectScope))) {
      return res.status(403).json({ error: "You don't have access to this payment plan's tagged projects." });
    }
    const [bookingUsage, projectUsage] = await Promise.all([
      pool.request().input("id", sql.Int, id)
        .query("SELECT COUNT(*) AS Cnt FROM dbo.CrmBooking WHERE PaymentPlanId = @id AND IsActive = 1"),
      pool.request().input("id", sql.Int, id)
        .query("SELECT COUNT(*) AS Cnt FROM dbo.CrmPaymentPlanProject WHERE PlanId = @id AND IsActive = 1"),
    ]);
    if (bookingUsage.recordset[0].Cnt > 0) {
      return res.status(409).json({ error: "This plan is applied to one or more active bookings — deactivate it instead of deleting." });
    }
    // Any booking at all (cancelled too) holds a database key to the plan -
    // the delete failed with a raw key error; an open application would be
    // left pointing at a plan that no longer exists.
    const [anyBooking, openApps] = await Promise.all([
      pool.request().input("id", sql.Int, id).query("SELECT COUNT(*) AS Cnt FROM dbo.CrmBooking WHERE PaymentPlanId = @id"),
      pool.request().input("id", sql.Int, id).query("SELECT COUNT(*) AS Cnt FROM dbo.CrmApplication WHERE PaymentPlanId = @id AND Status NOT IN ('Cancelled', 'Converted', 'Expired', 'Rejected')"),
    ]);
    if (anyBooking.recordset[0].Cnt > 0) {
      return res.status(409).json({ error: "Past bookings (cancelled or closed) used this plan — deactivate it instead of deleting." });
    }
    if (openApps.recordset[0].Cnt > 0) {
      return res.status(409).json({ error: "An open application uses this plan — deactivate it instead of deleting." });
    }
    if (projectUsage.recordset[0].Cnt > 0) {
      return res.status(409).json({ error: "This plan is tagged to one or more active Projects — untag it or deactivate it instead of deleting." });
    }

    const tx = pool.transaction();
    await tx.begin();
    try {
      await tx.request().input("id", sql.Int, id).query("DELETE FROM dbo.CrmPaymentPlanTemplateItem WHERE PlanTemplateId = @id");
      await tx.request().input("id", sql.Int, id).query("DELETE FROM dbo.CrmPaymentPlanProject WHERE PlanId = @id");
      // Unit / block tags of a plan that no longer exists.
      await tx.request().input("id", sql.Int, id).query("DELETE FROM dbo.CrmUnitPaymentPlan WHERE PlanId = @id");
      await tx.request().input("id", sql.Int, id).query("DELETE FROM dbo.CrmBlockPaymentPlan WHERE PlanId = @id");
      await tx.request().input("id", sql.Int, id).query("DELETE FROM dbo.CrmPaymentPlanTemplate WHERE Id = @id");
      await tx.commit();
    } catch (txErr) {
      await tx.rollback();
      throw txErr;
    }
    await bumpPaymentPlanHierarchyCaches();
    res.json({ success: true });
  } catch (e) {
    console.error("[crm-payment-plans] DELETE error:", e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
