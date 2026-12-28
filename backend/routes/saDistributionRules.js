const express = require("express");
const { parseId } = require("../middleware/validateRequest");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
router.use(apiRateLimit);
const { getPool, sql } = require("../db");
const authMiddleware = require("../middleware/auth");
const { requirePageRight } = require("../middleware/requirePageRight");
const { autoDistribute } = require("../services/saDistributionEngine");
const { alertAssignedMany } = require("../services/saMessaging");

const { applyLeadScope, isSaAdmin } = require("../services/saAccess");

router.use(authMiddleware);

const CLASH = "Another rule for the same leads is already on. Turn it off first.";
/** Whether another rule that is on covers the same leads (one is used, the other silently ignored). */
async function anotherIsOn(pool, { Level, ScopeType, ScopeId }, exceptId = 0) {
  const r = await pool.request()
    .input("level", sql.Int, Level).input("st", sql.NVarChar(20), ScopeType).input("sid", sql.Int, ScopeId || null).input("id", sql.Int, exceptId)
    .query(`SELECT TOP 1 Id FROM dbo.SaDistributionRule
      WHERE IsActive = 1 AND Level = @level AND ScopeType = @st AND ISNULL(ScopeId, 0) = ISNULL(@sid, 0) AND Id <> @id`);
  return r.recordset.length > 0;
}
const badWeights = (members) => (members.some((m) => !(Number(m.Weight) > 0)) ? "Each member's weight must be more than 0" : null);

// GET all rules with their members
router.get("/", requirePageRight("sa-lead-distribution", "view"), async (req, res) => {
  try {
    const pool = getPool();
    const rules = await pool.request().query(`
      SELECT r.Id, r.Level, r.ScopeType, r.ScopeId, r.Method, r.IsActive, r.CreatedAt,
        c.Name AS ScopeCampaignName, c.CampaignCode AS ScopeCampaignCode,
        tl.name AS ScopeTeamLeadName
      FROM dbo.SaDistributionRule r
      LEFT JOIN dbo.SaCampaign c ON r.ScopeType = 'Campaign' AND r.ScopeId = c.Id
      LEFT JOIN dbo.Users tl ON r.ScopeType = 'TeamLead' AND r.ScopeId = tl.id
      ORDER BY r.Level, r.ScopeType, r.CreatedAt DESC
    `);
    const members = await pool.request().query(`
      SELECT m.Id, m.RuleId, m.UserId, m.Weight, m.IsActive, m.SortOrder, u.name AS UserName
      FROM dbo.SaDistributionRuleMember m
      LEFT JOIN dbo.Users u ON m.UserId = u.id
      WHERE m.IsActive = 1
      ORDER BY m.RuleId, m.SortOrder
    `);
    const byRule = {};
    members.recordset.forEach((m) => {
      if (!byRule[m.RuleId]) byRule[m.RuleId] = [];
      byRule[m.RuleId].push(m);
    });
    const result = rules.recordset.map((r) => ({ ...r, members: byRule[r.Id] || [] }));
    res.json(result);
  } catch (err) {
    console.error("[sa-distribution-rules] GET error:", err.message);
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST create a rule with members
router.post("/", requirePageRight("sa-lead-distribution", "create"), async (req, res) => {
  const { Level, ScopeType, ScopeId, Method, members } = req.body;
  if (!Level || !ScopeType || !Method || !Array.isArray(members) || !members.length)
    return res.status(400).json({ error: "Level, ScopeType, Method, and at least one member are required" });
  if (["Campaign", "TeamLead"].includes(ScopeType) && !ScopeId)
    return res.status(400).json({ error: `ScopeId is required when ScopeType is '${ScopeType}'` });
  if (badWeights(members)) return res.status(400).json({ error: badWeights(members) });
  const createdBy = req.user?.userId || null;
  try {
    const pool = getPool();
    if (await anotherIsOn(pool, req.body)) return res.status(409).json({ error: CLASH });
    const tx = pool.transaction();
    await tx.begin();
    try {
      const insertRule = await tx.request()
        .input("level", sql.Int, Level)
        .input("scopeType", sql.NVarChar(20), ScopeType)
        .input("scopeId", sql.Int, ScopeId || null)
        .input("method", sql.NVarChar(20), Method)
        .input("createdBy", sql.Int, createdBy)
        .query(`
          INSERT INTO dbo.SaDistributionRule (Level, ScopeType, ScopeId, Method, IsActive, CreatedBy, CreatedAt)
          VALUES (@level, @scopeType, @scopeId, @method, 1, @createdBy, SYSDATETIME());
          SELECT SCOPE_IDENTITY() AS Id;
        `);
      const ruleId = insertRule.recordset[0].Id;

      for (let i = 0; i < members.length; i++) {
        const m = members[i];
        await tx.request()
          .input("ruleId", sql.Int, ruleId)
          .input("userId", sql.Int, m.UserId)
          .input("weight", sql.Decimal(7, 2), m.Weight)
          .input("sortOrder", sql.Int, i)
          .query(`
            INSERT INTO dbo.SaDistributionRuleMember (RuleId, UserId, Weight, IsActive, SortOrder)
            VALUES (@ruleId, @userId, @weight, 1, @sortOrder)
          `);
      }
      await tx.commit();
      res.json({ message: "Distribution rule created", ruleId });
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  } catch (err) {
    console.error("[sa-distribution-rules] POST error:", err.message);
    res.status(500).json({ error: "Internal server error" });
  }
});

// PUT update a rule's active state or method
router.put("/:id", requirePageRight("sa-lead-distribution", "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  const { Method, IsActive } = req.body;
  try {
    const pool = getPool();
    if (IsActive !== false) {
      const rule = (await pool.request().input("id", sql.Int, id).query("SELECT Level, ScopeType, ScopeId FROM dbo.SaDistributionRule WHERE Id = @id")).recordset[0];
      if (rule && (await anotherIsOn(pool, rule, id))) return res.status(409).json({ error: CLASH });
    }
    await pool.request()
      .input("id", sql.Int, id)
      .input("method", sql.NVarChar(20), Method || null)
      .input("isActive", sql.Bit, IsActive !== false ? 1 : 0)
      .query(`
        UPDATE dbo.SaDistributionRule SET
          Method = ISNULL(@method, Method),
          IsActive = @isActive,
          UpdatedAt = SYSDATETIME()
        WHERE Id = @id
      `);
    res.json({ message: "Rule updated" });
  } catch (err) {
    res.status(500).json({ error: "Internal server error" });
  }
});

// PUT update a rule's members (replace the set)
router.put("/:id/members", requirePageRight("sa-lead-distribution", "edit"), async (req, res) => {
  const { members } = req.body;
  if (!Array.isArray(members) || !members.length)
    return res.status(400).json({ error: "At least one member is required" });
  if (badWeights(members)) return res.status(400).json({ error: badWeights(members) });
  try {
    const pool = getPool();
    const ruleId = parseId(req.params.id);
    if (ruleId === null) return res.status(400).json({ error: "Invalid id" });
    const tx = pool.transaction();
    await tx.begin();
    try {
      await tx.request().input("rid", sql.Int, ruleId)
        .query("UPDATE dbo.SaDistributionRuleMember SET IsActive = 0 WHERE RuleId = @rid; UPDATE dbo.SaDistributionRule SET UpdatedAt = SYSDATETIME() WHERE Id = @rid");
      for (let i = 0; i < members.length; i++) {
        const m = members[i];
        await tx.request()
          .input("ruleId", sql.Int, ruleId)
          .input("userId", sql.Int, m.UserId)
          .input("weight", sql.Decimal(7, 2), m.Weight)
          .input("sortOrder", sql.Int, i)
          .query(`
            INSERT INTO dbo.SaDistributionRuleMember (RuleId, UserId, Weight, IsActive, SortOrder)
            VALUES (@ruleId, @userId, @weight, 1, @sortOrder)
          `);
      }
      await tx.commit();
      res.json({ message: "Members updated" });
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  } catch (err) {
    res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE deactivate a rule
router.delete("/:id", requirePageRight("sa-lead-distribution", "delete"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    await pool.request()
      .input("id", sql.Int, id)
      .query("UPDATE dbo.SaDistributionRule SET IsActive = 0, UpdatedAt = SYSDATETIME() WHERE Id = @id");
    res.json({ message: "Rule deactivated" });
  } catch (err) {
    res.status(500).json({ error: "Internal server error" });
  }
});

// POST /run-now/:level — auto-distribute all eligible pending leads at a given level
router.post("/run-now/:level", requirePageRight("sa-lead-distribution", "create"), async (req, res) => {
  const level = parseInt(req.params.level);
  if (level !== 1 && level !== 2) return res.status(400).json({ error: "level must be 1 or 2" });
  const distributedBy = req.user?.userId || null;
  try {
    const pool = getPool();
    // A team lead runs the rules for their own team's leads only.
    let own = null;
    if (!isSaAdmin(req)) {
      const r = pool.request();
      own = (await r.query(`SELECT l.Id FROM dbo.SaLead l WHERE l.IsActive = 1 AND l.Status IN ('New', 'Assigned') AND ${applyLeadScope(r, req, "l")}`)).recordset.map((l) => l.Id);
    }
    const { distributedCount, eligibleCount, assigned } = await autoDistribute(pool, level, distributedBy, own);
    res.json({ message: `Auto-distributed ${distributedCount} of ${eligibleCount} eligible leads`, distributedCount, eligibleCount });
    alertAssignedMany(pool, assigned);
  } catch (err) {
    console.error("[sa-distribution-rules] run-now error:", err.message);
    res.status(500).json({ error: "Internal server error" });
  }
});

module.exports = router;