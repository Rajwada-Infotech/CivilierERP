// CRM Reminder Setup — the rules, their recipients and wording, the bookings being reminded (with each one's reminder
// number), the send log, day-wise counts, paused bookings and the change history (migrations 700 to 704). The engine that sends them is services/crmReminderEngine.js; everything it reads is edited here.
//
// Rules are never erased (their sends are history): a rule is switched off instead.

const express = require("express");
const router = express.Router();
const apiRateLimit = require("../middleware/apiRateLimit");
const { getPool, sql } = require("../db");
const { requirePageRight, requireAnyPageRight } = require("../middleware/requirePageRight");
const { parseId } = require("../middleware/validateRequest");
const {
  loadSituations, loadSystemConfig, entityCatalogList, ENTITY_CATALOG, VALID_RULE_OPS,
  compileConditionEvaluator, getEntityColumns, situationList, SCHEMA_MIGRATIONS,
  runReminders, getSchedulerStatus, checkRule, resendLog, businessOffsetMinutes, businessDate, schemaReady,
  composeForBooking, sendByHand, recentCustomerReminders, HAND_CHANNELS, render,
} = require("../services/crmReminderEngine");
const { DEAD_BOOKING_SQL } = require("../constants/crmStatuses");
const { messagingStatus, PROVIDER_CHANNEL, send: sendViaProvider } = require("../services/messageProviders");
const { emitNotification } = require("../services/notify");
const { usersHaveWhatsApp } = require("../services/usersWhatsApp");
const { crmProjectGuards, projectPredicate, assertBookingAllowed, assertProjectAllowed } = require("../services/projectScope");

router.use(apiRateLimit);
// Project access: a rule by its project (every project = only users with no project limit), a pause and a log row by
// their booking's.
crmProjectGuards(router, {
  "/pauses": "SELECT b.ProjectId FROM dbo.CrmReminderPause p JOIN dbo.CrmBooking b ON b.Id = p.BookingId WHERE p.Id = @id",
  "/log": "SELECT b.ProjectId FROM dbo.CrmReminderLog l JOIN dbo.CrmBooking b ON b.Id = l.BookingId WHERE l.Id = @id",
  default: "SELECT ProjectId FROM dbo.CrmReminderRule WHERE Id = @id",
});
// A rule for every project reaches bookings outside a limited user's projects: only an unlimited user may save one.
function ruleProjectAllowed(req, res, projectId) {
  if (projectId == null && req.projectScope) { res.status(403).json({ error: "Choose one of your projects: a reminder for all projects needs access to every project." }); return false; }
  return assertProjectAllowed(req, res, projectId);
}

const PAGE = "crm-reminder-setup";
// A booking's own reminders (its reminder number, pausing and resuming) are also read and handled on its payment
// milestones page, where the salesperson works: Reminder Setup or Payment Milestones rights.
const BOOKING_PAGES = [PAGE, "crm-payments"];
const actorId = (req) => req.user?.userId ?? req.user?.id ?? null;
const CHANNELS = { Staff: ["Bell", "Email", "SMS", "WhatsApp"], Customer: ["App", "Portal", "SMS", "WhatsApp", "Email"] };
const STAGES = ["Remind", "Escalate"];
const LIMITS = { offset: 3650, repeat: 365, max: 100, escalate: 3650 };

async function schemaProblem(pool) {
  return (await schemaReady(pool)) ? null : `Reminder tables are missing or out of date — run database migrations ${SCHEMA_MIGRATIONS}.`;
}
// Log times grouped into business days (the database clock may be UTC or local): @shift = business offset - DB offset.
const SHIFT_SQL = "DECLARE @shift INT = @biz - DATEDIFF(MINUTE, SYSUTCDATETIME(), SYSDATETIME());";
const bizDay = (col) => `CAST(DATEADD(MINUTE, @shift, ${col}) AS DATE)`;
const isoDate = (v) => {
  const s = String(v || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};
const posInt = (v) => {
  const n = parseInt(String(v ?? ""), 10);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const withBiz = (rq) => rq.input("biz", sql.Int, businessOffsetMinutes()).input("today", sql.Date, businessDate());
const fail = (res, e, what) => {
  console.error(`[crm-reminders] ${what}:`, e.message);
  res.status(500).json({ error: "An internal error occurred. Please try again later." });
};
const audit = async (db, { ruleId = null, bookingId = null, action, detail = null, snapshot = null, by = null }) =>
  db.request().input("rule", sql.Int, ruleId).input("booking", sql.Int, bookingId).input("action", sql.NVarChar(40), action)
    .input("detail", sql.NVarChar(500), detail).input("snapshot", sql.NVarChar(sql.MAX), snapshot ? JSON.stringify(snapshot) : null).input("by", sql.Int, by)
    .query("INSERT INTO dbo.CrmReminderAudit (RuleId, BookingId, Action, Detail, SnapshotJson, ChangedBy) VALUES (@rule, @booking, @action, @detail, @snapshot, @by)");

// Situations (label, dates, {fields}, where a tap opens) come from the database master through the engine's
// loadSituations — the one reader shared with the engine and the customer portal.

// ── Validation: one place for create and edit ───────────────────────────────────────────────────────────────────
const intOrNull = (v) => (v === undefined || v === null || v === "" ? null : Number(v));
function readRule(b, situations, sysCfg = null) {
  const chMap = sysCfg?.channels || CHANNELS;
  const stageList = sysCfg?.stages || STAGES;
  const lim = sysCfg?.limits || LIMITS;
  const sit = situations[b.Situation];
  if (!String(b.Name || "").trim()) return { error: "Give the reminder a name." };
  if (!sit) return { error: "Choose what the reminder is about." };
  if (!sit.starts.includes(b.StartFrom)) return { error: `"${sit.label}" counts from ${sit.starts.join(" or ")}.` };
  const projectId = intOrNull(b.ProjectId);
  const hour = (v) => { const t = String(v ?? "").trim(); return t === "" ? null : /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : undefined; };
  const sendFrom = hour(b.SendFrom), sendUntil = hour(b.SendUntil);
  if (sendFrom === undefined || sendUntil === undefined) return { error: "Send hours are times like 10:00, or blank for any time." };
  if (sendFrom != null && sendFrom === sendUntil) return { error: "Send hours From and Until can't be the same time." };
  if (projectId != null && !Number.isInteger(projectId)) return { error: "Choose a project, or all projects." };

  // Modern multi-routine workflow (one centralized rule with independent user-wise/customer cadences)
  if (Array.isArray(b.Routines) && b.Routines.length > 0) {
    const routines = [];
    const synthRecipients = [];
    const synthChannelsMap = new Map();
    const synthConnected = new Set();

    for (let idx = 0; idx < b.Routines.length; idx++) {
      const rawRt = b.Routines[idx] || {};
      const label = String(rawRt.Label || "").trim() || `Routine ${idx + 1}`;
      const rtStart = rawRt.StartFrom || b.StartFrom;
      if (!sit.starts.includes(rtStart)) return { error: `${label}: "${sit.label}" counts from ${sit.starts.join(" or ")}.` };
      const rtOff = Number(rawRt.OffsetDays ?? 0);
      const rtRep = intOrNull(rawRt.RepeatEveryDays);
      const rtMax = intOrNull(rawRt.MaxTimes);
      const rtUpTo = intOrNull(rawRt.UpToDays);
      if (!Number.isInteger(rtOff) || Math.abs(rtOff) > lim.offset) return { error: `${label}: Start day must be between -${lim.offset} and ${lim.offset}.` };
      if (rtRep != null && !(Number.isInteger(rtRep) && rtRep >= 1 && rtRep <= lim.repeat)) return { error: `${label}: Repeat every must be 1 to ${lim.repeat} days.` };
      if (rtMax != null && !(Number.isInteger(rtMax) && rtMax >= 1 && rtMax <= lim.max)) return { error: `${label}: Max sends must be 1 to ${lim.max}.` };
      if (rtUpTo != null && (!Number.isInteger(rtUpTo) || Math.abs(rtUpTo) > lim.offset)) return { error: `${label}: Up to days must be between -${lim.offset} and ${lim.offset}.` };
      if (rtUpTo != null && rtUpTo < rtOff) return { error: `${label}: Up to day (${rtUpTo}) cannot be earlier than start day (${rtOff}).` };

      const rtRoleIds = [...new Set((Array.isArray(rawRt.RoleIds) ? rawRt.RoleIds : []).map(Number).filter(Number.isInteger))];
      const rtUserIds = [...new Set((Array.isArray(rawRt.UserIds) ? rawRt.UserIds : []).map(Number).filter(Number.isInteger))];
      const rtConn = [...new Set((Array.isArray(rawRt.ConnectedRoles) ? rawRt.ConnectedRoles : []).map(String).filter(Boolean))];
      const rtActive = rawRt.IsActive === false || rawRt.IsActive === 0 ? 0 : 1;

      const rtChannels = [];
      for (const c of Array.isArray(rawRt.Channels) ? rawRt.Channels : []) {
        if (!chMap[c.Audience]?.includes(c.Channel)) return { error: `${label}: ${c.Channel} is not a valid ${String(c.Audience || "").toLowerCase()} channel.` };
        if (rtChannels.some((x) => x.Audience === c.Audience && x.Channel === c.Channel)) continue;
        const cOn = c.IsActive === false || c.IsActive === 0 ? 0 : 1;
        const title = String(c.Title || "").trim();
        const body = String(c.Body || "").trim();
        if (cOn && !body) return { error: `${label}: write the ${c.Channel} message wording.` };
        if (title.length > 200 || body.length > 1000) return { error: `${label}: ${c.Channel} title max 200 chars, message max 1000.` };
        const unknown = [...`${title} ${body}`.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((f) => !sit.fields.includes(f));
        if (unknown.length) return { error: `${label} (${c.Channel}): unsupported ${[...new Set(unknown)].map((f) => `{${f}}`).join(", ")}.` };
        const templateName = String(c.TemplateName || "").trim() || null;
        const templateLanguage = String(c.TemplateLanguage || "").trim() || null;
        if (cOn && c.Channel === "WhatsApp" && templateName && !templateLanguage) {
          return { error: `${label}: WhatsApp template requires its approved language code (e.g. en).` };
        }
        if (body) {
          const entry = {
            Audience: c.Audience, Channel: c.Channel, Title: title || null, Body: body,
            TemplateName: c.Channel === "WhatsApp" ? templateName : null,
            TemplateLanguage: c.Channel === "WhatsApp" ? templateLanguage : null, IsActive: cOn,
          };
          rtChannels.push(entry);
          const mapKey = `${entry.Audience}:${entry.Channel}`;
          if (!synthChannelsMap.has(mapKey) || (entry.IsActive && !synthChannelsMap.get(mapKey).IsActive)) {
            synthChannelsMap.set(mapKey, entry);
          }
        }
      }

      if (rtActive && !rtChannels.some((c) => c.IsActive)) return { error: `${label}: enable at least one delivery channel.` };
      if (rtActive && rtChannels.some((c) => c.Audience === "Staff" && c.IsActive) && !rtConn.length && !rtRoleIds.length && !rtUserIds.length) {
        return { error: `${label}: pick at least one role, user, or record contact for Staff delivery.` };
      }

      const hasCustAct = rtChannels.some((c) => c.Audience === "Customer" && c.IsActive);
      const hasStaffAct = rtChannels.some((c) => c.Audience === "Staff" && c.IsActive);
      const targetType = hasCustAct && hasStaffAct
        ? "Both"
        : hasCustAct
          ? "Customer"
          : hasStaffAct
            ? "UsersRoles"
            : ["Customer", "UsersRoles", "Both"].includes(rawRt.TargetType)
              ? rawRt.TargetType
              : "UsersRoles";

      for (const ck of rtConn) synthConnected.add(ck);
      const stageForSynth = idx === 0 ? "Remind" : "Escalate";
      for (const rid of rtRoleIds) {
        if (!synthRecipients.some((r) => r.Stage === stageForSynth && r.RoleId === rid)) synthRecipients.push({ Stage: stageForSynth, RoleId: rid, UserId: null });
      }
      for (const uid of rtUserIds) {
        if (!synthRecipients.some((r) => r.Stage === stageForSynth && r.UserId === uid)) synthRecipients.push({ Stage: stageForSynth, RoleId: null, UserId: uid });
      }

      routines.push({
        SortOrder: idx + 1,
        Label: label.slice(0, 120),
        TargetType: targetType,
        ConnectedRoles: rtConn,
        ConnectedRolesJson: JSON.stringify(rtConn),
        RoleIds: rtRoleIds,
        RoleIdsJson: JSON.stringify(rtRoleIds),
        UserIds: rtUserIds,
        UserIdsJson: JSON.stringify(rtUserIds),
        StartFrom: rtStart,
        OffsetDays: rtOff,
        RepeatEveryDays: rtRep,
        MaxTimes: rtMax,
        UpToDays: rtUpTo,
        Channels: rtChannels,
        ChannelsJson: JSON.stringify(rtChannels),
        IsActive: rtActive,
      });
    }

    if (!routines.some((r) => r.IsActive)) return { error: "Enable at least one reminder routine." };
    const firstRt = routines.find((r) => r.IsActive) || routines[0];
    const connArr = [...synthConnected];
    return {
      rule: {
        Name: String(b.Name).trim().slice(0, 150),
        Situation: b.Situation,
        ProjectId: projectId,
        StartFrom: firstRt.StartFrom,
        OffsetDays: firstRt.OffsetDays,
        RepeatEveryDays: firstRt.RepeatEveryDays,
        MaxTimes: firstRt.MaxTimes,
        EscalateAfterDays: null,
        NotifyBookingOwner: connArr.includes("BookingOwner") ? 1 : 0,
        ConnectedRoles: connArr,
        ConnectedRolesJson: JSON.stringify(connArr),
        SendFrom: sendFrom,
        SendUntil: sendUntil,
        Notes: String(b.Notes || "").trim().slice(0, 500) || null,
        IsActive: b.IsActive === false || b.IsActive === 0 ? 0 : 1,
      },
      recipients: synthRecipients,
      channels: [...synthChannelsMap.values()],
      routines,
    };
  }

  const offset = Number(b.OffsetDays ?? 0);
  const repeat = intOrNull(b.RepeatEveryDays);
  const max = intOrNull(b.MaxTimes);
  const escalate = intOrNull(b.EscalateAfterDays);
  if (!Number.isInteger(offset) || Math.abs(offset) > lim.offset) return { error: `Days must be a whole number between -${lim.offset} and ${lim.offset}.` };
  if (repeat != null && !(Number.isInteger(repeat) && repeat >= 1 && repeat <= lim.repeat)) return { error: `Repeat every must be 1 to ${lim.repeat} days, or blank for once.` };
  if (max != null && !(Number.isInteger(max) && max >= 1 && max <= lim.max)) return { error: `At most must be 1 to ${lim.max} times, or blank.` };
  if (escalate != null && !(Number.isInteger(escalate) && escalate >= 0 && escalate <= lim.escalate)) return { error: `Escalate after must be 0 to ${lim.escalate} days, or blank.` };

  const recipients = [];
  for (const x of Array.isArray(b.Recipients) ? b.Recipients : []) {
    const roleId = intOrNull(x.RoleId), userId = intOrNull(x.UserId);
    if (!stageList.includes(x.Stage) || (roleId == null) === (userId == null)) return { error: "Each recipient is one role or one user, at the reminder or the escalation." };
    recipients.push({ Stage: x.Stage, RoleId: roleId, UserId: userId });
  }
  const channels = [];
  for (const c of Array.isArray(b.Channels) ? b.Channels : []) {
    if (!chMap[c.Audience]?.includes(c.Channel)) return { error: `${c.Channel} is not a ${String(c.Audience || "").toLowerCase()} channel.` };
    if (channels.some((x) => x.Audience === c.Audience && x.Channel === c.Channel)) return { error: `${c.Channel} is listed twice.` };
    const title = String(c.Title || "").trim(), body = String(c.Body || "").trim();
    if (!body) return { error: `Write the ${c.Channel} message.` };
    if (title.length > 200 || body.length > 1000) return { error: `The ${c.Channel} title is at most 200 characters and the message 1000.` };
    // Only the fields this situation fills: anything else would be sent as typed.
    const unknown = [...`${title} ${body}`.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((f) => !sit.fields.includes(f));
    if (unknown.length) return { error: `${c.Channel}: ${[...new Set(unknown)].map((f) => `{${f}}`).join(", ")} is not available for "${sit.label}". Available: ${sit.fields.map((f) => `{${f}}`).join(" ")}.` };
    const templateName = String(c.TemplateName || "").trim() || null, templateLanguage = String(c.TemplateLanguage || "").trim() || null;
    if (c.Channel === "WhatsApp" && templateName && !templateLanguage) return { error: "WhatsApp: give the template's language code as approved by the provider (e.g. en, en_US, hi)." };
    channels.push({ Audience: c.Audience, Channel: c.Channel, Title: title || null, Body: body, TemplateName: c.Channel === "WhatsApp" ? templateName : null,
      TemplateLanguage: c.Channel === "WhatsApp" ? templateLanguage : null, IsActive: c.IsActive === false || c.IsActive === 0 ? 0 : 1 });
  }
  const connectedRolesRaw = Array.isArray(b.ConnectedRoles)
    ? b.ConnectedRoles.map(String).filter(Boolean)
    : typeof b.ConnectedRolesJson === "string"
      ? (() => { try { const a = JSON.parse(b.ConnectedRolesJson); return Array.isArray(a) ? a.map(String).filter(Boolean) : []; } catch { return []; } })()
      : b.NotifyBookingOwner ? ["BookingOwner"] : [];
  const connectedRoles = [...new Set([...connectedRolesRaw, ...(b.NotifyBookingOwner ? ["BookingOwner"] : [])])];
  const owner = connectedRoles.includes("BookingOwner") ? 1 : 0;
  if (!channels.some((c) => c.IsActive)) return { error: "Switch on at least one channel." };
  if (channels.some((c) => c.Audience === "Staff" && c.IsActive) && !connectedRoles.length && !recipients.some((r) => r.Stage === "Remind")) {
    return { error: "The staff reminder needs someone to tell: a role, a user or a CRM-connected contact." };
  }
  if (recipients.some((r) => r.Stage === "Escalate") && escalate == null) return { error: "Set when to escalate, or remove the escalation recipients." };
  if (escalate != null && !recipients.some((r) => r.Stage === "Escalate")) return { error: "Choose who is told at the escalation." };
  if (escalate != null && !channels.some((c) => c.Audience === "Staff" && c.IsActive)) {
    return { error: "Escalation notifies staff only: switch on a Staff channel (such as Staff Bell)." };
  }
  return {
    rule: {
      Name: String(b.Name).trim().slice(0, 150), Situation: b.Situation, ProjectId: projectId, StartFrom: b.StartFrom, OffsetDays: offset,
      RepeatEveryDays: repeat, MaxTimes: max, EscalateAfterDays: escalate, NotifyBookingOwner: owner,
      ConnectedRoles: connectedRoles, ConnectedRolesJson: JSON.stringify(connectedRoles),
      SendFrom: sendFrom, SendUntil: sendUntil, Notes: String(b.Notes || "").trim().slice(0, 500) || null,
      IsActive: b.IsActive === false || b.IsActive === 0 ? 0 : 1,
    },
    recipients, channels, routines: [],
  };
}

async function writeChildren(tx, ruleId, recipients, channels, routines = []) {
  await tx.request().input("id", sql.Int, ruleId).query(`
    DELETE FROM dbo.CrmReminderRecipient WHERE RuleId = @id;
    DELETE FROM dbo.CrmReminderChannel WHERE RuleId = @id;
    IF OBJECT_ID('dbo.CrmReminderRoutine') IS NOT NULL DELETE FROM dbo.CrmReminderRoutine WHERE RuleId = @id;`);
  for (const r of recipients) {
    await tx.request().input("id", sql.Int, ruleId).input("st", sql.NVarChar(10), r.Stage).input("role", sql.Int, r.RoleId).input("user", sql.Int, r.UserId)
      .query("INSERT INTO dbo.CrmReminderRecipient (RuleId, Stage, RoleId, UserId) VALUES (@id, @st, @role, @user)");
  }
  for (const c of channels) {
    await tx.request().input("id", sql.Int, ruleId).input("aud", sql.NVarChar(10), c.Audience).input("ch", sql.NVarChar(20), c.Channel)
      .input("t", sql.NVarChar(200), c.Title).input("b", sql.NVarChar(1000), c.Body).input("tn", sql.NVarChar(100), c.TemplateName)
      .input("tl", sql.NVarChar(20), c.TemplateLanguage).input("on", sql.Bit, c.IsActive)
      .query("INSERT INTO dbo.CrmReminderChannel (RuleId, Audience, Channel, Title, Body, TemplateName, TemplateLanguage, IsActive) VALUES (@id, @aud, @ch, @t, @b, @tn, @tl, @on)");
  }
  for (const rt of Array.isArray(routines) ? routines : []) {
    await tx.request()
      .input("id", sql.Int, ruleId)
      .input("so", sql.Int, rt.SortOrder)
      .input("lbl", sql.NVarChar(120), rt.Label)
      .input("tt", sql.NVarChar(20), rt.TargetType)
      .input("conn", sql.NVarChar(sql.MAX), rt.ConnectedRolesJson)
      .input("roles", sql.NVarChar(sql.MAX), rt.RoleIdsJson)
      .input("users", sql.NVarChar(sql.MAX), rt.UserIdsJson)
      .input("sf", sql.NVarChar(30), rt.StartFrom)
      .input("off", sql.Int, rt.OffsetDays)
      .input("rep", sql.Int, rt.RepeatEveryDays)
      .input("max", sql.Int, rt.MaxTimes)
      .input("upto", sql.Int, rt.UpToDays)
      .input("chs", sql.NVarChar(sql.MAX), rt.ChannelsJson)
      .input("on", sql.Bit, rt.IsActive)
      .query(`IF OBJECT_ID('dbo.CrmReminderRoutine') IS NOT NULL
        INSERT INTO dbo.CrmReminderRoutine (RuleId, SortOrder, Label, TargetType, ConnectedRolesJson, RoleIdsJson, UserIdsJson, StartFrom, OffsetDays, RepeatEveryDays, MaxTimes, UpToDays, ChannelsJson, IsActive)
        VALUES (@id, @so, @lbl, @tt, @conn, @roles, @users, @sf, @off, @rep, @max, @upto, @chs, @on)`);
  }
}
const ruleInputs = (rq, r) => rq.input("name", sql.NVarChar(150), r.Name).input("sit", sql.NVarChar(50), r.Situation).input("pid", sql.Int, r.ProjectId)
  .input("start", sql.NVarChar(30), r.StartFrom).input("off", sql.Int, r.OffsetDays).input("rep", sql.Int, r.RepeatEveryDays).input("max", sql.Int, r.MaxTimes)
  .input("esc", sql.Int, r.EscalateAfterDays).input("own", sql.Bit, r.NotifyBookingOwner).input("conn", sql.NVarChar(sql.MAX), r.ConnectedRolesJson || "[]")
  .input("notes", sql.NVarChar(500), r.Notes).input("on", sql.Bit, r.IsActive)
  .input("sfrom", sql.VarChar(5), r.SendFrom).input("suntil", sql.VarChar(5), r.SendUntil);

// ── Reads ────────────────────────────────────────────────────────────────────────────────────────────────────────
router.get("/situations", requirePageRight(PAGE, "view"), async (req, res) => {
  const pool = getPool();
  // Whether SMS / WhatsApp / e-mail are set up in Communicator: a channel that isn't is logged as "Not sent".
  let ready = {};
  try {
    const status = await messagingStatus();
    ready = Object.fromEntries(Object.entries(PROVIDER_CHANNEL).map(([ch, key]) => {
      const st = status.find((x) => x.channel === key);
      return [ch, { ready: !!st?.ready, missing: st?.missing || [], saved: !!st?.saved, active: !!st?.active }];
    }));
  } catch (e) { console.error("[crm-reminders] messaging status:", e.message); }
  try {
    const includeInactive = req.query.includeInactive === "1";
    const [situations, sysCfg, entities] = await Promise.all([
      situationList(pool, { includeInactive }),
      typeof loadSystemConfig === "function" ? loadSystemConfig(pool) : Promise.resolve(null),
      typeof entityCatalogList === "function" ? entityCatalogList(pool) : Promise.resolve([]),
    ]);
    const startLabels = {};
    for (const ent of entities || []) {
      for (const dc of ent.dateColumns || []) startLabels[dc.key] = dc.label;
    }
    for (const s of situations || []) {
      if (s.startLabels) Object.assign(startLabels, s.startLabels);
    }
    res.json({
      situations,
      entities,
      channels: sysCfg?.channels || CHANNELS,
      channelMeta: sysCfg?.channelMeta || null,
      stages: sysCfg?.stages || STAGES,
      limits: sysCfg?.limits || LIMITS,
      statusMeta: sysCfg?.statusMeta || null,
      sampleFacts: sysCfg?.sampleFacts || null,
      connectedContacts: sysCfg?.connectedContacts || [],
      startLabels,
      ready,
    });
  } catch (e) { fail(res, e, "GET /situations"); }
});

// ── Dynamic Trigger Conditions CRUD ──────────────────────────────────────────────────────────────────────────────
function sanitizeConditionSlug(raw) {
  const s = String(raw || "")
    .trim()
    .replace(/[^a-zA-Z0-9_]+/g, "_");
  // Leading/trailing underscores trimmed by index: `_+$` backtracks quadratically on a long run of underscores.
  let a = 0, b = s.length;
  while (a < b && s[a] === "_") a++;
  while (b > a && s[b - 1] === "_") b--;
  return s.slice(a, b).slice(0, 50);
}

async function validateConditionPayload(b, pool) {
  const catalog = ENTITY_CATALOG || {};
  const label = String(b.label || "").trim();
  const description = String(b.description || "").trim();
  const category = String(b.category || "Custom").trim().slice(0, 80) || "Custom";
  if (!label) return { error: "Give this condition a clear name." };
  if (!description) return { error: "Describe when this condition triggers and when it stops." };
  const entityKey = String(b.entity || "").trim();
  const entity = catalog[entityKey];
  if (!entity) return { error: "Select a valid CRM module for this condition." };

  const matchMode = ["matching_records", "missing_or_match", "payment_coverage"].includes(b.matchMode)
    ? b.matchMode
    : entity.supportsPaymentCoverage ? "payment_coverage" : "matching_records";
  if (matchMode === "payment_coverage" && !entity.supportsPaymentCoverage) {
    return { error: "Payment coverage matching is only available on Payment Milestones." };
  }

  const starts = (Array.isArray(b.starts) ? b.starts : []).map((s) => String(s).trim()).filter((s) => entity.dateColumns[s]);
  if (!starts.length) return { error: "Pick at least one valid date column to count reminder days from." };

  const colsByTable = typeof getEntityColumns === "function" ? await getEntityColumns(pool) : null;
  const allowedCols = colsByTable?.[entity.table] || [];
  const normalizeRules = (arr) => {
    const out = [];
    for (const r of Array.isArray(arr) ? arr : []) {
      if (!r || !r.field || !(VALID_RULE_OPS?.has?.(r.op))) continue;
      const col = String(r.field).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(col)) return { error: `Invalid column name "${col}".` };
      if (allowedCols.length && !allowedCols.some((c) => c.name === col)) {
        return { error: `Column "${col}" was not found on ${entity.label}.` };
      }
      out.push({ field: col, op: r.op, value: r.value ?? "" });
    }
    return { rules: out };
  };

  const recRes = normalizeRules(b.rules);
  if (recRes.error) return { error: recRes.error };
  const compRes = normalizeRules(b.completedRules);
  if (compRes.error) return { error: compRes.error };

  const dateAnchors = {};
  for (const sk of starts) {
    dateAnchors[sk] = String(b.startLabels?.[sk] || entity.dateColumns[sk]?.label || sk).trim();
  }
  const conditionConfig = {
    entity: entityKey,
    matchMode,
    milestoneScope: matchMode === "payment_coverage" ? (b.milestoneScope || "all") : undefined,
    groupBy: b.groupBy === "booking" ? "booking" : "record",
    latestOnly: !!b.latestOnly,
    contactOwnerField: b.contactOwnerField === "entity" ? "entity" : "booking",
    bookingStatusIn: Array.isArray(b.bookingStatusIn) && b.bookingStatusIn.length ? b.bookingStatusIn.map(String) : undefined,
    dateAnchors,
    rules: recRes.rules,
    completedRules: matchMode === "missing_or_match" ? compRes.rules : undefined,
  };

  const fields = Array.isArray(b.fields) && b.fields.length ? [...new Set(b.fields.map(String))] : entity.fields;
  const defaultTemplates = b.defaultTemplates && typeof b.defaultTemplates === "object" ? b.defaultTemplates : {};
  const sampleFacts = b.sampleFacts && typeof b.sampleFacts === "object" ? b.sampleFacts : {};

  return {
    row: {
      Label: label.slice(0, 150),
      Category: category,
      Description: description.slice(0, 500),
      StartsJson: JSON.stringify(starts),
      FieldsJson: JSON.stringify(fields),
      CustomerScreen: String(b.customerScreen || entity.customerScreen || "CustomerDocuments").slice(0, 80),
      PortalTarget: String(b.portalTarget || entity.portalTarget || "documents").slice(0, 50),
      NotifyType: String(b.notifyType || `crm_reminder_${entityKey}`).slice(0, 80),
      RefType: String(b.refType || entity.refType || "crm_booking").slice(0, 80),
      SortOrder: Number.isFinite(Number(b.sortOrder)) ? Number(b.sortOrder) : 200,
      IsActive: b.isActive === false || b.isActive === 0 ? 0 : 1,
      ConditionConfigJson: JSON.stringify(conditionConfig),
      DefaultTemplatesJson: JSON.stringify(defaultTemplates),
      SampleFactsJson: JSON.stringify(sampleFacts),
    },
    conditionConfig,
    starts,
    fields,
  };
}

router.post("/situations/test", requirePageRight(PAGE, "view"), async (req, res) => {
  try {
    const pool = getPool();
    const v = await validateConditionPayload(req.body || {}, pool);
    if (v.error) return res.status(400).json({ error: v.error });
    const pending = compileConditionEvaluator("preview", v.conditionConfig);
    if (!pending) return res.status(400).json({ error: "Could not compile this condition." });
    const rows = await pending(pool, { Id: 0, ProjectId: null, StartFrom: v.starts[0], OffsetDays: 0 }, { today: new Date(), stages: new Map(), staff: new Map() });
    const startCol = v.starts[0];
    const samples = rows
      .filter((r) => !req.body?.requireStartDate || r.starts?.[startCol])
      .slice(0, 8)
      .map((r) => ({
        bookingNo: r.facts.BookingNo,
        customer: r.facts.CustomerName,
        project: r.facts.Project,
        unit: r.facts.Unit,
        itemLabel: r.facts.Milestone || r.facts.ItemLabel || r.facts.ReferenceNo || "",
        amount: r.facts.Amount || null,
        startDate: r.starts?.[startCol] || null,
      }));
    res.locals.noChange = true;
    res.setHeader("X-Changes-Nothing", "1");
    res.json({ matchCount: rows.length, startField: startCol, samples });
  } catch (e) { fail(res, e, "POST /situations/test"); }
});

router.post("/situations", requirePageRight(PAGE, "create"), async (req, res) => {
  if (req.projectScope) return res.status(403).json({ error: "Trigger conditions are shared tenant-wide and require full project access." });
  try {
    const pool = getPool();
    const v = await validateConditionPayload(req.body || {}, pool);
    if (v.error) return res.status(400).json({ error: v.error });
    const baseKey = sanitizeConditionSlug(req.body?.key || req.body?.label || "custom_condition");
    if (!baseKey) return res.status(400).json({ error: "Provide a valid condition key or name." });

    const exists = (await pool.request().input("k", sql.NVarChar(50), baseKey).query("SELECT 1 FROM dbo.CrmReminderSituation WHERE Situation = @k")).recordset[0];
    if (exists) return res.status(409).json({ error: `A trigger condition with key "${baseKey}" already exists.` });

    await pool.request()
      .input("k", sql.NVarChar(50), baseKey)
      .input("lbl", sql.NVarChar(150), v.row.Label)
      .input("cat", sql.NVarChar(80), v.row.Category)
      .input("desc", sql.NVarChar(500), v.row.Description)
      .input("starts", sql.NVarChar(200), v.row.StartsJson)
      .input("fields", sql.NVarChar(1000), v.row.FieldsJson)
      .input("cs", sql.NVarChar(80), v.row.CustomerScreen)
      .input("pt", sql.NVarChar(50), v.row.PortalTarget)
      .input("nt", sql.NVarChar(80), v.row.NotifyType)
      .input("rt", sql.NVarChar(80), v.row.RefType)
      .input("so", sql.Int, v.row.SortOrder)
      .input("act", sql.Bit, v.row.IsActive)
      .input("cfg", sql.NVarChar(sql.MAX), v.row.ConditionConfigJson)
      .input("tpl", sql.NVarChar(sql.MAX), v.row.DefaultTemplatesJson)
      .input("sf", sql.NVarChar(sql.MAX), v.row.SampleFactsJson)
      .query(`INSERT INTO dbo.CrmReminderSituation (
                Situation, Label, Category, Description, StartsJson, FieldsJson,
                CustomerScreen, PortalTarget, NotifyType, RefType, SortOrder, IsActive, IsSystem,
                ConditionConfigJson, DefaultTemplatesJson, SampleFactsJson
              ) VALUES (
                @k, @lbl, @cat, @desc, @starts, @fields, @cs, @pt, @nt, @rt, @so, @act, 0, @cfg, @tpl, @sf
              )`);
    res.status(201).json({ key: baseKey, success: true });
  } catch (e) { fail(res, e, "POST /situations"); }
});

router.put("/situations/:key", requirePageRight(PAGE, "edit"), async (req, res) => {
  if (req.projectScope) return res.status(403).json({ error: "Trigger conditions are shared tenant-wide and require full project access." });
  const key = String(req.params.key || "").trim();
  if (!key) return res.status(400).json({ error: "Invalid condition key." });
  try {
    const pool = getPool();
    const cur = (await pool.request().input("k", sql.NVarChar(50), key).query("SELECT Situation FROM dbo.CrmReminderSituation WHERE Situation = @k")).recordset[0];
    if (!cur) return res.status(404).json({ error: "Trigger condition not found." });
    const v = await validateConditionPayload(req.body || {}, pool);
    if (v.error) return res.status(400).json({ error: v.error });

    await pool.request()
      .input("k", sql.NVarChar(50), key)
      .input("lbl", sql.NVarChar(150), v.row.Label)
      .input("cat", sql.NVarChar(80), v.row.Category)
      .input("desc", sql.NVarChar(500), v.row.Description)
      .input("starts", sql.NVarChar(200), v.row.StartsJson)
      .input("fields", sql.NVarChar(1000), v.row.FieldsJson)
      .input("cs", sql.NVarChar(80), v.row.CustomerScreen)
      .input("pt", sql.NVarChar(50), v.row.PortalTarget)
      .input("nt", sql.NVarChar(80), v.row.NotifyType)
      .input("rt", sql.NVarChar(80), v.row.RefType)
      .input("so", sql.Int, v.row.SortOrder)
      .input("act", sql.Bit, v.row.IsActive)
      .input("cfg", sql.NVarChar(sql.MAX), v.row.ConditionConfigJson)
      .input("tpl", sql.NVarChar(sql.MAX), v.row.DefaultTemplatesJson)
      .input("sf", sql.NVarChar(sql.MAX), v.row.SampleFactsJson)
      .query(`UPDATE dbo.CrmReminderSituation
              SET Label = @lbl, Category = @cat, Description = @desc, StartsJson = @starts, FieldsJson = @fields,
                  CustomerScreen = @cs, PortalTarget = @pt, NotifyType = @nt, RefType = @rt, SortOrder = @so, IsActive = @act,
                  ConditionConfigJson = @cfg, DefaultTemplatesJson = @tpl, SampleFactsJson = @sf, UpdatedAt = SYSDATETIME()
              WHERE Situation = @k`);
    res.json({ key, success: true });
  } catch (e) { fail(res, e, "PUT /situations/:key"); }
});

router.patch("/situations/:key/toggle", requirePageRight(PAGE, "edit"), async (req, res) => {
  if (req.projectScope) return res.status(403).json({ error: "Trigger conditions are shared tenant-wide and require full project access." });
  const key = String(req.params.key || "").trim();
  const enabling = !!req.body?.isActive;
  try {
    const pool = getPool();
    const cur = (await pool.request().input("k", sql.NVarChar(50), key).query("SELECT Situation FROM dbo.CrmReminderSituation WHERE Situation = @k")).recordset[0];
    if (!cur) return res.status(404).json({ error: "Trigger condition not found." });
    if (!enabling) {
      const inUse = (await pool.request().input("k", sql.NVarChar(50), key).query("SELECT COUNT(*) AS n FROM dbo.CrmReminderRule WHERE Situation = @k AND IsActive = 1")).recordset[0]?.n || 0;
      if (inUse > 0) return res.status(409).json({ error: `Switch off the ${inUse} active reminder plan(s) using this condition first.` });
    }
    await pool.request().input("k", sql.NVarChar(50), key).input("on", sql.Bit, enabling ? 1 : 0)
      .query("UPDATE dbo.CrmReminderSituation SET IsActive = @on, UpdatedAt = SYSDATETIME() WHERE Situation = @k");
    res.json({ key, isActive: enabling });
  } catch (e) { fail(res, e, "PATCH /situations/:key/toggle"); }
});

router.delete("/situations/:key", requirePageRight(PAGE, "delete"), async (req, res) => {
  if (req.projectScope) return res.status(403).json({ error: "Trigger conditions are shared tenant-wide and require full project access." });
  const key = String(req.params.key || "").trim();
  if (!key) return res.status(400).json({ error: "Invalid condition key." });
  try {
    const pool = getPool();
    const cur = (await pool.request().input("k", sql.NVarChar(50), key).query("SELECT Situation, IsSystem FROM dbo.CrmReminderSituation WHERE Situation = @k")).recordset[0];
    if (!cur) return res.status(404).json({ error: "Trigger condition not found." });
    if (cur.IsSystem) return res.status(409).json({ error: "Built-in CRM trigger conditions cannot be deleted — disable it instead." });
    const inUse = (await pool.request().input("k", sql.NVarChar(50), key).query("SELECT COUNT(*) AS n FROM dbo.CrmReminderRule WHERE Situation = @k")).recordset[0]?.n || 0;
    if (inUse > 0) return res.status(409).json({ error: `${inUse} reminder plan(s) reference this condition — switch or remove them first.` });
    await pool.request().input("k", sql.NVarChar(50), key).query("DELETE FROM dbo.CrmReminderSituation WHERE Situation = @k");
    res.json({ success: true });
  } catch (e) { fail(res, e, "DELETE /situations/:key"); }
});

// Live auto-scheduler telemetry (active state, interval, last run, next run, last counts).
router.get("/scheduler", requirePageRight(PAGE, "view"), async (_req, res) => {
  try {
    const status = typeof getSchedulerStatus === "function"
      ? getSchedulerStatus()
      : { active: true, running: false, intervalMs: 3600000, startedAt: null, lastRunAt: null, lastRunTrigger: null, nextRunAt: null, lastSummary: null };
    res.json(status);
  } catch (e) { fail(res, e, "GET /scheduler"); }
});

// Roles, active users, projects and current user contact info to choose from — all from the database.
router.get("/options", requirePageRight(PAGE, "view"), async (req, res) => {
  try {
    const pool = getPool();
    const uid = actorId(req);
    const hasWa = await usersHaveWhatsApp(pool).catch(() => false);
    const [roles, users, projects, meRow] = await Promise.all([
      pool.request().query(`SELECT r.RId AS id, r.RName AS name,
        (SELECT COUNT(*) FROM dbo.users u WHERE u.RoleId = r.RId AND ISNULL(u.discontinue, 0) = 0) AS users,
        (SELECT COUNT(*) FROM dbo.users u WHERE u.RoleId = r.RId AND ISNULL(u.discontinue, 0) = 0 AND NULLIF(LTRIM(RTRIM(ISNULL(u.email,''))),'') IS NOT NULL) AS emailUsers
        ${hasWa ? ",(SELECT COUNT(*) FROM dbo.users u WHERE u.RoleId = r.RId AND ISNULL(u.discontinue, 0) = 0 AND NULLIF(LTRIM(RTRIM(ISNULL(u.WhatsAppNo,''))),'') IS NOT NULL) AS mobileUsers" : ", 0 AS mobileUsers"}
        FROM dbo.Role r ORDER BY r.RName`),
      pool.request().query(`SELECT u.id, u.name, r.RName AS role, u.email${hasWa ? ", u.WhatsAppNo AS mobile" : ""} FROM dbo.users u LEFT JOIN dbo.Role r ON r.RId = u.RoleId WHERE ISNULL(u.discontinue, 0) = 0 ORDER BY u.name`),
      pool.request().query(`SELECT id, name FROM dbo.enterprise WHERE business_type = 'P'${projectPredicate(req.projectScope, "id")} ORDER BY name`),
      uid ? pool.request().input("uid", sql.Int, uid).query(`SELECT id, name, email${hasWa ? ", WhatsAppNo" : ""} FROM dbo.users WHERE id = @uid`) : Promise.resolve({ recordset: [] }),
    ]);
    const m = meRow.recordset[0];
    res.json({
      roles: roles.recordset,
      users: users.recordset,
      projects: projects.recordset,
      projectScoped: !!req.projectScope,
      me: m ? { id: m.id, name: m.name, email: m.email || "", mobile: m.WhatsAppNo || "" } : null,
    });
  } catch (e) { fail(res, e, "GET /options"); }
});

router.get("/rules", requirePageRight(PAGE, "view"), async (req, res) => {
  try {
    const pool = getPool();
    const problem = await schemaProblem(pool);
    if (problem) return res.status(503).json({ error: problem });
    const situations = await loadSituations(pool);
    const scopeJoin = req.projectScope ? "JOIN dbo.CrmBooking b ON b.Id = l.BookingId" : "";
    const scopeWhere = req.projectScope ? projectPredicate(req.projectScope, "b.ProjectId") : "";
    const [rules, recipients, channels, counts, liveCounts, routines] = await Promise.all([
      pool.request().query(`SELECT r.*, CONVERT(VARCHAR(5), r.SendFromTime, 108) AS SendFrom, CONVERT(VARCHAR(5), r.SendUntilTime, 108) AS SendUntil, p.name AS ProjectName, cu.name AS CreatedByName, uu.name AS UpdatedByName
        FROM dbo.CrmReminderRule r LEFT JOIN dbo.enterprise p ON p.id = r.ProjectId
        LEFT JOIN dbo.users cu ON cu.id = r.CreatedBy LEFT JOIN dbo.users uu ON uu.id = r.UpdatedBy
        WHERE 1 = 1${projectPredicate(req.projectScope, "r.ProjectId")} ORDER BY r.IsActive DESC, r.Name`),
      pool.request().query(`SELECT x.*, ro.RName AS RoleName, u.name AS UserName,
          CASE WHEN x.RoleId IS NOT NULL THEN (SELECT COUNT(*) FROM dbo.users ru WHERE ru.RoleId = x.RoleId AND ISNULL(ru.discontinue, 0) = 0) END AS ActiveUsers,
          CASE WHEN x.UserId IS NOT NULL THEN CAST(CASE WHEN ISNULL(u.discontinue, 0) = 0 THEN 1 ELSE 0 END AS BIT) END AS UserActive
        FROM dbo.CrmReminderRecipient x
        JOIN dbo.CrmReminderRule r ON r.Id = x.RuleId
        LEFT JOIN dbo.Role ro ON ro.RId = x.RoleId LEFT JOIN dbo.users u ON u.id = x.UserId
        WHERE 1 = 1${projectPredicate(req.projectScope, "r.ProjectId")}`),
      pool.request().query(`SELECT x.* FROM dbo.CrmReminderChannel x
        JOIN dbo.CrmReminderRule r ON r.Id = x.RuleId
        WHERE 1 = 1${projectPredicate(req.projectScope, "r.ProjectId")}`),
      // Each rule's sends in the last 30 days and when it last sent (project-scoped).
      pool.request().query(`SELECT l.RuleId, COUNT(*) AS Sends30, SUM(CASE WHEN l.Status = N'Sent' THEN 1 ELSE 0 END) AS Sent30, MAX(l.SentAt) AS LastSentAt
        FROM dbo.CrmReminderLog l ${scopeJoin}
        WHERE l.SentAt >= DATEADD(DAY, -30, SYSDATETIME())${scopeWhere}
        GROUP BY l.RuleId`),
      // Open bookings and delivery problems per rule (ClearedAt IS NULL on active live bookings).
      pool.request().query(`SELECT l.RuleId, COUNT(DISTINCT l.BookingId) AS LiveBookings,
          SUM(CASE WHEN l.Status IN (N'NotSent', N'Failed') THEN 1 ELSE 0 END) AS OpenProblems
        FROM dbo.CrmReminderLog l
        JOIN dbo.CrmBooking b ON b.Id = l.BookingId
        WHERE l.ClearedAt IS NULL AND b.IsActive = 1 AND b.Status NOT IN ${DEAD_BOOKING_SQL}${scopeWhere}
        GROUP BY l.RuleId`),
      pool.request().query(`IF OBJECT_ID('dbo.CrmReminderRoutine') IS NOT NULL
        SELECT rt.* FROM dbo.CrmReminderRoutine rt
        JOIN dbo.CrmReminderRule r ON r.Id = rt.RuleId
        WHERE 1 = 1${projectPredicate(req.projectScope, "r.ProjectId")}
        ORDER BY rt.SortOrder, rt.Id`).catch(() => ({ recordset: [] })),
    ]);
    const byRule = (rows, id) => rows.filter((x) => x.RuleId === id);
    const parseJson = (s, fb) => { try { return s ? JSON.parse(s) : fb; } catch { return fb; } };
    res.json({
      rules: rules.recordset.map((r) => {
        const changedAt = r.UpdatedAt || r.CreatedAt;
        const needsPreview = !r.LastPreviewedAt || new Date(r.LastPreviewedAt) < new Date(changedAt);
        const live = liveCounts.recordset.find((c) => c.RuleId === r.Id);
        return {
          ...r,
          ConnectedRoles: parseJson(r.ConnectedRolesJson, r.NotifyBookingOwner ? ["BookingOwner"] : []),
          Routines: byRule(routines.recordset || [], r.Id).map((rt) => ({
            Id: rt.Id,
            SortOrder: rt.SortOrder,
            Label: rt.Label,
            TargetType: rt.TargetType,
            ConnectedRoles: parseJson(rt.ConnectedRolesJson, []),
            RoleIds: parseJson(rt.RoleIdsJson, []),
            UserIds: parseJson(rt.UserIdsJson, []),
            StartFrom: rt.StartFrom,
            OffsetDays: rt.OffsetDays,
            RepeatEveryDays: rt.RepeatEveryDays,
            MaxTimes: rt.MaxTimes,
            UpToDays: rt.UpToDays,
            Channels: parseJson(rt.ChannelsJson, []),
            IsActive: rt.IsActive !== false && rt.IsActive !== 0,
          })),
          Recipients: byRule(recipients.recordset, r.Id), Channels: byRule(channels.recordset, r.Id),
          Activity: counts.recordset.find((c) => c.RuleId === r.Id) || { Sends30: 0, Sent30: 0, LastSentAt: null },
          LiveBookings: live?.LiveBookings || 0,
          OpenProblems: live?.OpenProblems || 0,
          NeedsPreview: needsPreview,
          SituationLabel: situations[r.Situation]?.label || r.Situation,
        };
      }),
    });
  } catch (e) { fail(res, e, "GET /rules"); }
});

// A concise history for the plan card: never expose a rule outside the
// caller's project scope (the router's :id project guard runs first).
router.get("/rules/:id/history", requirePageRight(PAGE, "view"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid reminder id" });
  try {
    const r = await getPool().request().input("id", sql.Int, id).query(`
      SELECT TOP 50 a.Id, a.Action, a.Detail, a.ChangedAt, u.name AS ChangedByName,
             CAST(CASE WHEN a.SnapshotJson IS NULL THEN 0 ELSE 1 END AS BIT) AS HasSnapshot
      FROM dbo.CrmReminderAudit a LEFT JOIN dbo.users u ON u.id = a.ChangedBy
      WHERE a.RuleId = @id ORDER BY a.ChangedAt DESC, a.Id DESC`);
    res.json({ rows: r.recordset });
  } catch (e) { fail(res, e, "GET /rules/:id/history"); }
});

// The bookings being reminded now (still pending, not cleared): per reminder and record, its reminder number so far,
// how many have gone out, when it started, the last send and whether one went today. Filter by reminder or search.
router.get("/live", requireAnyPageRight(BOOKING_PAGES, "view"), async (req, res) => {
  try {
    const q = req.query;
    const maxPage = q.export === "1" ? 1000 : 200;
    const page = Math.max(1, parseInt(q.page, 10) || 1), size = Math.min(maxPage, Math.max(1, parseInt(q.pageSize, 10) || 50));
    const rq = withBiz(getPool().request());
    const where = [`l.ClearedAt IS NULL AND b.IsActive = 1 AND b.Status NOT IN ${DEAD_BOOKING_SQL}${projectPredicate(req.projectScope, "b.ProjectId")}`];
    const bid = posInt(q.bookingId), rid = posInt(q.ruleId), pid = posInt(q.projectId);
    if (q.bookingId && bid == null) return res.status(400).json({ error: "Invalid booking id" });
    if (q.ruleId && rid == null) return res.status(400).json({ error: "Invalid reminder id" });
    if (q.projectId && pid == null) return res.status(400).json({ error: "Invalid project id" });
    if (bid != null) { rq.input("bid", sql.Int, bid); where.push("l.BookingId = @bid"); }
    if (rid != null) { rq.input("rule", sql.Int, rid); where.push("l.RuleId = @rule"); }
    if (pid != null) { rq.input("pid", sql.Int, pid); where.push("b.ProjectId = @pid"); }
    const search = String(q.q || "").trim();
    if (search) {
      rq.input("q", sql.NVarChar(100), `%${search.replace(/[\\%_[]/g, (c) => `\\${c}`)}%`);
      where.push("(b.BookingNo LIKE @q ESCAPE '\\' OR a.ApplicantName LIKE @q ESCAPE '\\' OR b.ProjectName LIKE @q ESCAPE '\\' OR b.UnitNo LIKE @q ESCAPE '\\' OR r.Name LIKE @q ESCAPE '\\')");
    }
    const having = [];
    if (q.problemsOnly === "1" || q.problemsOnly === "true") having.push("SUM(CASE WHEN l.Status IN (N'NotSent', N'Failed') THEN 1 ELSE 0 END) > 0");
    if (q.escalatedOnly === "1" || q.escalatedOnly === "true") having.push("MAX(CASE WHEN l.Stage = N'Escalate' THEN 1 ELSE 0 END) = 1");
    const havingSql = having.length ? `HAVING ${having.join(" AND ")}` : "";
    rq.input("skip", sql.Int, (page - 1) * size).input("take", sql.Int, size);
    const r = await rq.query(`${SHIFT_SQL}
      SELECT l.RuleId, r.Name AS RuleName, l.BookingId, l.EntityKey, b.BookingNo, a.ApplicantName, b.ProjectId, b.ProjectName, b.UnitNo,
             MAX(CASE WHEN l.Stage <> N'Escalate' THEN l.Occurrence END) AS ReminderNo,
             COUNT(DISTINCT CASE WHEN l.Stage <> N'Escalate' AND l.Status = N'Sent' THEN l.Occurrence END) AS RemindersSent,
             SUM(CASE WHEN l.Status = N'Sent' THEN 1 ELSE 0 END) AS Deliveries,
             SUM(CASE WHEN l.Status IN (N'NotSent', N'Failed') THEN 1 ELSE 0 END) AS Problems,
             CAST(MAX(CASE WHEN l.Stage = N'Escalate' THEN 1 ELSE 0 END) AS BIT) AS Escalated,
             MIN(l.SentAt) AS FirstAt, MAX(l.SentAt) AS LastAt,
             CAST(MAX(CASE WHEN ${bizDay("l.SentAt")} = @today THEN 1 ELSE 0 END) AS BIT) AS SentToday,
             CAST(CASE WHEN EXISTS (
               SELECT 1 FROM dbo.CrmReminderPause p
               WHERE p.BookingId = l.BookingId AND (p.RuleId IS NULL OR p.RuleId = l.RuleId)
                 AND p.EndedAt IS NULL AND (p.PausedUntil IS NULL OR p.PausedUntil >= @today)
             ) THEN 1 ELSE 0 END AS BIT) AS IsPaused,
             COUNT(*) OVER () AS Total
      FROM dbo.CrmReminderLog l
      JOIN dbo.CrmReminderRule r ON r.Id = l.RuleId
      JOIN dbo.CrmBooking b ON b.Id = l.BookingId
      JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      WHERE ${where.join(" AND ")}
      GROUP BY l.RuleId, r.Name, l.BookingId, l.EntityKey, b.BookingNo, a.ApplicantName, b.ProjectId, b.ProjectName, b.UnitNo
      ${havingSql}
      ORDER BY MAX(l.SentAt) DESC, l.BookingId DESC OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY`);
    res.json({ today: businessDate(), rows: r.recordset, total: r.recordset[0]?.Total || 0, page, pageSize: size });
  } catch (e) { fail(res, e, "GET /live"); }
});

// The send log: filter by rule, booking, status, channel and dates; newest first, paged.
router.get("/log", requirePageRight(PAGE, "view"), async (req, res) => {
  try {
    const pool = getPool();
    const q = req.query;
    const maxPage = q.export === "1" ? 1000 : 200;
    const page = Math.max(1, parseInt(q.page, 10) || 1), size = Math.min(maxPage, Math.max(1, parseInt(q.pageSize, 10) || 50));
    const where = [`1 = 1${projectPredicate(req.projectScope, "b.ProjectId")}`];
    const rq = withBiz(pool.request());
    const rid = posInt(q.ruleId), bid = posInt(q.bookingId), pid = posInt(q.projectId);
    const fromD = isoDate(q.from), toD = isoDate(q.to);
    if (q.ruleId && rid == null) return res.status(400).json({ error: "Invalid reminder id" });
    if (q.bookingId && bid == null) return res.status(400).json({ error: "Invalid booking id" });
    if (q.projectId && pid == null) return res.status(400).json({ error: "Invalid project id" });
    if (q.from && !fromD) return res.status(400).json({ error: "Invalid from date" });
    if (q.to && !toD) return res.status(400).json({ error: "Invalid to date" });
    if (rid != null) { rq.input("rule", sql.Int, rid); where.push("l.RuleId = @rule"); }
    if (bid != null) { rq.input("bid", sql.Int, bid); where.push("l.BookingId = @bid"); }
    if (pid != null) { rq.input("pid", sql.Int, pid); where.push("b.ProjectId = @pid"); }
    const st = String(q.status || "").trim();
    if (st === "Problems") {
      where.push("l.Status IN (N'Failed', N'NotSent')");
    } else if (st) {
      rq.input("st", sql.NVarChar(10), st);
      where.push("l.Status = @st");
    }
    if (q.channel) { rq.input("ch", sql.NVarChar(20), String(q.channel).trim()); where.push("l.Channel = @ch"); }
    if (fromD) { rq.input("from", sql.Date, fromD); where.push(`${bizDay("l.SentAt")} >= @from`); }
    if (toD) { rq.input("to", sql.Date, toD); where.push(`${bizDay("l.SentAt")} <= @to`); }
    const search = String(q.q || "").trim();
    if (search) {
      rq.input("q", sql.NVarChar(100), `%${search.replace(/[\\%_[]/g, (c) => `\\${c}`)}%`);
      where.push("(b.BookingNo LIKE @q ESCAPE '\\' OR a.ApplicantName LIKE @q ESCAPE '\\' OR l.Recipient LIKE @q ESCAPE '\\' OR l.Title LIKE @q ESCAPE '\\' OR l.Body LIKE @q ESCAPE '\\')");
    }
    rq.input("skip", sql.Int, (page - 1) * size).input("take", sql.Int, size);
    const r = await rq.query(`${SHIFT_SQL}
      SELECT l.*, r.Name AS RuleName, b.BookingNo, a.ApplicantName, COALESCE(u.name, cp.Name) AS UserName,
             CAST(CASE WHEN l.Channel = N'WhatsApp' AND EXISTS (
               SELECT 1 FROM dbo.CrmReminderChannel ch WHERE ch.RuleId = l.RuleId AND ch.Audience = l.Audience AND ch.Channel = N'WhatsApp' AND ch.TemplateName IS NOT NULL
             ) THEN 1 ELSE 0 END AS BIT) AS HasWhatsAppTemplate,
             COUNT(*) OVER () AS Total
      FROM dbo.CrmReminderLog l
      JOIN dbo.CrmReminderRule r ON r.Id = l.RuleId
      LEFT JOIN dbo.CrmBooking b ON b.Id = l.BookingId
      LEFT JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      LEFT JOIN dbo.users u ON l.Recipient = CONCAT('user:', u.id)
      LEFT JOIN dbo.SaChannelPartner cp ON l.Recipient = CONCAT('cp:', cp.Id)
      WHERE ${where.join(" AND ")}
      ORDER BY l.SentAt DESC, l.Id DESC OFFSET @skip ROWS FETCH NEXT @take ROWS ONLY`);
    res.json({ rows: r.recordset, total: r.recordset[0]?.Total || 0, page, pageSize: size });
  } catch (e) { fail(res, e, "GET /log"); }
});

// Day-wise counts: per day, rule and channel, how many were sent, not sent (no channel / contact) and failed.
router.get("/daily", requirePageRight(PAGE, "view"), async (req, res) => {
  try {
    const days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 30));
    const pid = posInt(req.query.projectId);
    if (req.query.projectId && pid == null) return res.status(400).json({ error: "Invalid project id" });
    const rq = withBiz(getPool().request()).input("days", sql.Int, days);
    let pidWhere = "";
    if (pid != null) { rq.input("pid", sql.Int, pid); pidWhere = " AND b.ProjectId = @pid"; }
    const r = await rq.query(`${SHIFT_SQL}
      SELECT ${bizDay("l.SentAt")} AS Day, l.RuleId, r.Name AS RuleName, l.Audience, l.Channel,
             SUM(CASE WHEN l.Status = N'Sent' THEN 1 ELSE 0 END) AS Sent,
             SUM(CASE WHEN l.Status = N'NotSent' THEN 1 ELSE 0 END) AS NotSent,
             SUM(CASE WHEN l.Status IN (N'Failed', N'Pending') THEN 1 ELSE 0 END) AS Failed,
             COUNT(DISTINCT l.BookingId) AS Bookings
      FROM dbo.CrmReminderLog l JOIN dbo.CrmReminderRule r ON r.Id = l.RuleId
      LEFT JOIN dbo.CrmBooking b ON b.Id = l.BookingId
      WHERE ${bizDay("l.SentAt")} >= DATEADD(DAY, 1 - @days, @today)${projectPredicate(req.projectScope, "b.ProjectId")}${pidWhere}
      GROUP BY ${bizDay("l.SentAt")}, l.RuleId, r.Name, l.Audience, l.Channel
      ORDER BY Day DESC, RuleName, l.Audience, l.Channel`);
    res.json({ days, today: businessDate(), rows: r.recordset });
  } catch (e) { fail(res, e, "GET /daily"); }
});

// ── Rules ────────────────────────────────────────────────────────────────────────────────────────────────────────
router.post("/rules", requirePageRight(PAGE, "create"), async (req, res) => {
  let situations, sysCfg;
  try {
    [situations, sysCfg] = await Promise.all([
      loadSituations(getPool()),
      typeof loadSystemConfig === "function" ? loadSystemConfig(getPool()) : Promise.resolve(null),
    ]);
  } catch (e) { return fail(res, e, "POST /rules situation metadata"); }
  const v = readRule(req.body || {}, situations, sysCfg);
  if (v.error) return res.status(400).json({ error: v.error });
  // A newly saved plan is intentionally off.  It must be previewed from its
  // saved form before the activation endpoint will turn it on.
  const requestedActive = !!v.rule.IsActive;
  v.rule.IsActive = 0;
  if (!ruleProjectAllowed(req, res, v.rule.ProjectId)) return;
  const pool = getPool();
  const tx = pool.transaction();
  try {
    await tx.begin();
    const r = await ruleInputs(tx.request(), v.rule).input("by", sql.Int, actorId(req)).query(`
      INSERT INTO dbo.CrmReminderRule (Name, Situation, ProjectId, StartFrom, OffsetDays, RepeatEveryDays, MaxTimes, EscalateAfterDays, NotifyBookingOwner,
        ConnectedRolesJson, SendFromTime, SendUntilTime, Notes, IsActive, CreatedBy)
      OUTPUT INSERTED.Id VALUES (@name, @sit, @pid, @start, @off, @rep, @max, @esc, @own, @conn, CAST(@sfrom AS TIME(0)), CAST(@suntil AS TIME(0)), @notes, @on, @by)`);
    const id = r.recordset[0].Id;
    await writeChildren(tx, id, v.recipients, v.channels, v.routines);
    await audit(tx, { ruleId: id, action: "Created", detail: "Saved inactive until previewed", snapshot: { ...v.rule, Recipients: v.recipients, Channels: v.channels, Routines: v.routines }, by: actorId(req) });
    await tx.commit();
    res.status(201).json({ success: true, id, requiresPreview: requestedActive });
  } catch (e) { await tx.rollback().catch(() => {}); fail(res, e, "POST /rules"); }
});

router.put("/rules/:id", requirePageRight(PAGE, "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  let situations, sysCfg;
  try {
    [situations, sysCfg] = await Promise.all([
      loadSituations(getPool()),
      typeof loadSystemConfig === "function" ? loadSystemConfig(getPool()) : Promise.resolve(null),
    ]);
  } catch (e) { return fail(res, e, "PUT /rules situation metadata"); }
  const v = readRule(req.body || {}, situations, sysCfg);
  if (v.error) return res.status(400).json({ error: v.error });
  // Editing invalidates an earlier preview.  Save safely off, then make the
  // operator inspect the current bookings/messages and activate explicitly.
  const requestedActive = !!v.rule.IsActive;
  v.rule.IsActive = 0;
  if (!ruleProjectAllowed(req, res, v.rule.ProjectId)) return;
  const pool = getPool();
  const tx = pool.transaction();
  try {
    await tx.begin();
    const r = await ruleInputs(tx.request(), v.rule).input("id", sql.Int, id).input("by", sql.Int, actorId(req)).query(`
      UPDATE dbo.CrmReminderRule SET Name = @name, Situation = @sit, ProjectId = @pid, StartFrom = @start, OffsetDays = @off,
        RepeatEveryDays = @rep, MaxTimes = @max, EscalateAfterDays = @esc, NotifyBookingOwner = @own, ConnectedRolesJson = @conn,
        SendFromTime = CAST(@sfrom AS TIME(0)), SendUntilTime = CAST(@suntil AS TIME(0)), Notes = @notes, IsActive = @on,
        UpdatedBy = @by, UpdatedAt = SYSDATETIME()
      WHERE Id = @id`);
    if (!r.rowsAffected[0]) { await tx.rollback(); return res.status(404).json({ error: "Reminder not found" }); }
    await writeChildren(tx, id, v.recipients, v.channels, v.routines);
    await audit(tx, { ruleId: id, action: "Updated", detail: "Saved inactive; preview is required before activation", snapshot: { ...v.rule, Recipients: v.recipients, Channels: v.channels, Routines: v.routines }, by: actorId(req) });
    await tx.commit();
    res.json({ success: true, id, requiresPreview: requestedActive });
  } catch (e) { await tx.rollback().catch(() => {}); fail(res, e, "PUT /rules/:id"); }
});

// Restore an audited configuration. Restoring never turns delivery back on:
// the restored plan must pass through the current live preview gate first.
router.post("/rules/:id/restore/:auditId", requirePageRight(PAGE, "edit"), async (req, res) => {
  const id = parseId(req.params.id), auditId = parseId(req.params.auditId);
  if (id === null || auditId === null) return res.status(400).json({ error: "Invalid reminder or history entry" });
  const pool = getPool();
  let tx = null;
  try {
    const row = (await pool.request().input("rule", sql.Int, id).input("audit", sql.BigInt, auditId)
      .query("SELECT SnapshotJson FROM dbo.CrmReminderAudit WHERE Id = @audit AND RuleId = @rule")).recordset[0];
    if (!row?.SnapshotJson) return res.status(404).json({ error: "That history entry has no restorable reminder plan." });
    let snapshot;
    try { snapshot = JSON.parse(row.SnapshotJson); } catch { return res.status(409).json({ error: "That saved history entry is not valid JSON." }); }
    const [situations, sysCfg] = await Promise.all([
      loadSituations(pool),
      typeof loadSystemConfig === "function" ? loadSystemConfig(pool) : Promise.resolve(null),
    ]);
    const v = readRule(snapshot, situations, sysCfg);
    if (v.error) return res.status(409).json({ error: `That saved plan can no longer be restored: ${v.error}` });
    v.rule.IsActive = 0;
    if (!ruleProjectAllowed(req, res, v.rule.ProjectId)) return;
    tx = pool.transaction();
    await tx.begin();
    const updated = await ruleInputs(tx.request(), v.rule).input("id", sql.Int, id).input("by", sql.Int, actorId(req)).query(`
      UPDATE dbo.CrmReminderRule SET Name = @name, Situation = @sit, ProjectId = @pid, StartFrom = @start, OffsetDays = @off,
        RepeatEveryDays = @rep, MaxTimes = @max, EscalateAfterDays = @esc, NotifyBookingOwner = @own, ConnectedRolesJson = @conn,
        SendFromTime = CAST(@sfrom AS TIME(0)), SendUntilTime = CAST(@suntil AS TIME(0)), Notes = @notes, IsActive = 0,
        UpdatedBy = @by, UpdatedAt = SYSDATETIME() WHERE Id = @id`);
    if (!updated.rowsAffected[0]) { await tx.rollback(); return res.status(404).json({ error: "Reminder not found" }); }
    await writeChildren(tx, id, v.recipients, v.channels, v.routines);
    await audit(tx, { ruleId: id, action: "Restored", detail: `Restored audit entry #${auditId}; saved inactive pending preview`, snapshot: { ...v.rule, Recipients: v.recipients, Channels: v.channels, Routines: v.routines }, by: actorId(req) });
    await tx.commit();
    res.json({ success: true, requiresPreview: true });
  } catch (e) { if (tx) await tx.rollback().catch(() => {}); fail(res, e, "POST /rules/:id/restore/:auditId"); }
});

router.patch("/rules/:id/active", requirePageRight(PAGE, "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const enabling = !!req.body?.IsActive;
    const pool = getPool();
    if (enabling) {
      const current = await pool.request().input("id", sql.Int, id).query("SELECT CreatedAt, UpdatedAt, LastPreviewedAt FROM dbo.CrmReminderRule WHERE Id = @id");
      if (!current.recordset.length) return res.status(404).json({ error: "Reminder not found" });
      const rule = current.recordset[0];
      const changedAt = rule.UpdatedAt || rule.CreatedAt;
      if (!rule.LastPreviewedAt || new Date(rule.LastPreviewedAt) < new Date(changedAt)) {
        return res.status(409).json({ error: "Check this saved reminder first. Review its live booking and message preview, then switch it on." });
      }
    }
    // Activation is not a configuration change: do not invalidate the preview
    // timestamp merely by turning the same saved plan off/on.
    const r = await pool.request().input("id", sql.Int, id).input("on", sql.Bit, enabling ? 1 : 0).input("by", sql.Int, actorId(req))
      .query("UPDATE dbo.CrmReminderRule SET IsActive = @on, UpdatedBy = @by WHERE Id = @id");
    if (!r.rowsAffected[0]) return res.status(404).json({ error: "Reminder not found" });
    await audit(pool, { ruleId: id, action: enabling ? "Enabled" : "Disabled", detail: enabling ? "Enabled after saved-plan preview" : "Switched off", by: actorId(req) });
    res.json({ success: true });
  } catch (e) { fail(res, e, "PATCH /rules/:id/active"); }
});

// Runs every active rule now (or one), as the hourly run would. Sends whatever is due.
router.post("/run", requirePageRight(PAGE, "edit"), async (req, res) => {
  try {
    const ruleId = req.body?.ruleId ? parseId(String(req.body.ruleId)) : null;
    if (req.body?.ruleId && ruleId === null) return res.status(400).json({ error: "Invalid reminder id" });
    // A project-scoped user must never start the all-project scheduler.  For a
    // single rule, confirm its project before handing it to the engine.
    if (req.projectScope && ruleId == null) return res.status(403).json({ error: "Choose one of your project's reminders to run." });
    if (ruleId != null) {
      const found = await getPool().request().input("id", sql.Int, ruleId)
        .query("SELECT ProjectId FROM dbo.CrmReminderRule WHERE Id = @id");
      if (!found.recordset.length) return res.status(404).json({ error: "Reminder not found" });
      if (req.projectScope && !assertProjectAllowed(req, res, found.recordset[0].ProjectId)) return;
    }
    const bypassHours = req.body?.bypassHours === true;
    res.json({ success: true, summary: await runReminders({ ruleId, bypassHours }) });
  } catch (e) { fail(res, e, "POST /run"); }
});

// Check first: what a rule would send if it ran now — saved ({ ruleId }) or as typed in the dialog (the rule body,
// with Id when editing so sends already made are not counted). Sends and logs nothing.
router.post("/check", requirePageRight(PAGE, "view"), async (req, res) => {
  try {
    const pool = getPool();
    const problem = await schemaProblem(pool);
    if (problem) return res.status(503).json({ error: problem });
    let rule, recipients, channels, routines = null, savedRuleId = null;
    if (req.body?.ruleId != null) {
      const id = parseId(String(req.body.ruleId));
      if (id === null) return res.status(400).json({ error: "Invalid reminder id" });
      const [r, rc, ch] = await Promise.all([
        pool.request().input("id", sql.Int, id).query("SELECT * FROM dbo.CrmReminderRule WHERE Id = @id"),
        pool.request().input("id", sql.Int, id).query("SELECT * FROM dbo.CrmReminderRecipient WHERE RuleId = @id"),
        pool.request().input("id", sql.Int, id).query("SELECT * FROM dbo.CrmReminderChannel WHERE RuleId = @id"),
      ]);
      rule = r.recordset[0];
      if (!rule) return res.status(404).json({ error: "Reminder not found" });
      if (req.projectScope && !assertProjectAllowed(req, res, rule.ProjectId)) return;
      recipients = rc.recordset; channels = ch.recordset;
      savedRuleId = id;
    } else {
      const [situations, sysCfg] = await Promise.all([
        loadSituations(pool),
        typeof loadSystemConfig === "function" ? loadSystemConfig(pool) : Promise.resolve(null),
      ]);
      const v = readRule(req.body || {}, situations, sysCfg);
      if (v.error) return res.status(400).json({ error: v.error });
      if (!ruleProjectAllowed(req, res, v.rule.ProjectId)) return;
      const id = req.body?.Id != null && req.body.Id !== "" ? parseId(String(req.body.Id)) : null;
      rule = { ...v.rule, Id: id, SendFromTime: v.rule.SendFrom, SendUntilTime: v.rule.SendUntil };
      recipients = v.recipients; channels = v.channels; routines = v.routines;
    }
    let preview;
    try { preview = await checkRule(rule, recipients, channels, { routines }); }
    catch (e) { if (e.status === 400) return res.status(400).json({ error: e.message }); throw e; }
    // Only the switch-on check of the saved rule ({ ruleId, authorize: true }) authorizes activation and is recorded.
    // A typed/unsaved preview, or the plan card's status line, only reads.
    const authorize = savedRuleId != null && req.body?.authorize === true;
    if (authorize) await pool.request().input("id", sql.Int, savedRuleId)
      .query("UPDATE dbo.CrmReminderRule SET LastPreviewedAt = SYSDATETIME() WHERE Id = @id");
    if (authorize) await audit(pool, { ruleId: savedRuleId, action: "Previewed", detail: `${preview.toSend} delivery(s) currently due`, by: actorId(req) });
    if (!authorize) {
      res.locals.noChange = true;
      res.setHeader("X-Changes-Nothing", "1");
    }
    res.json(preview);
  } catch (e) { fail(res, e, "POST /check"); }
});

// Send a failed or not-sent reminder again (from the log).
router.post("/log/:id/resend", requirePageRight(PAGE, "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const out = await resendLog(id);
    if (out.error) return res.status(out.status).json({ error: out.error });
    const row = (await getPool().request().input("id", sql.BigInt, id).query("SELECT RuleId, BookingId, Channel FROM dbo.CrmReminderLog WHERE Id = @id")).recordset[0];
    if (row) {
      await audit(getPool(), {
        ruleId: row.RuleId,
        bookingId: row.BookingId,
        action: "Resent",
        detail: `${row.Channel}: ${out.result.status}${out.result.detail ? ` — ${out.result.detail}` : ""}`.slice(0, 500),
        by: actorId(req),
      }).catch(() => {});
    }
    res.json({ success: true, ...out.result });
  } catch (e) { fail(res, e, "POST /log/:id/resend"); }
});

// Retry open failed/not-sent log entries matching optional ruleId / channel / search / date filters.
router.post("/log/resend-failed", requirePageRight(PAGE, "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const b = req.body || {};
    const ruleId = b.ruleId ? parseId(String(b.ruleId)) : null;
    if (b.ruleId && ruleId === null) return res.status(400).json({ error: "Invalid reminder id" });
    if (ruleId != null && req.projectScope) {
      const found = (await pool.request().input("rid", sql.Int, ruleId).query("SELECT ProjectId FROM dbo.CrmReminderRule WHERE Id = @rid")).recordset[0];
      if (found && !assertProjectAllowed(req, res, found.ProjectId)) return;
    }
    const channel = b.channel ? String(b.channel).trim() : null;
    const rq = withBiz(pool.request());
    const where = [
      "l.ClearedAt IS NULL",
      "l.Status IN (N'Failed', N'NotSent')",
      `b.IsActive = 1 AND b.Status NOT IN ${DEAD_BOOKING_SQL}`,
    ];
    const fromD = isoDate(b.from), toD = isoDate(b.to);
    const pid = posInt(b.projectId);
    if (b.projectId && pid == null) return res.status(400).json({ error: "Invalid project id" });
    if (b.from && !fromD) return res.status(400).json({ error: "Invalid from date" });
    if (b.to && !toD) return res.status(400).json({ error: "Invalid to date" });
    if (ruleId != null) { rq.input("rule", sql.Int, ruleId); where.push("l.RuleId = @rule"); }
    if (pid != null) { rq.input("pid", sql.Int, pid); where.push("b.ProjectId = @pid"); }
    if (channel) { rq.input("ch", sql.NVarChar(20), channel); where.push("l.Channel = @ch"); }
    if (fromD) { rq.input("from", sql.Date, fromD); where.push(`${bizDay("l.SentAt")} >= @from`); }
    if (toD) { rq.input("to", sql.Date, toD); where.push(`${bizDay("l.SentAt")} <= @to`); }
    const search = String(b.q || "").trim();
    if (search) {
      rq.input("q", sql.NVarChar(100), `%${search.replace(/[\\%_[]/g, (c) => `\\${c}`)}%`);
      where.push("(b.BookingNo LIKE @q ESCAPE '\\' OR a.ApplicantName LIKE @q ESCAPE '\\' OR l.Recipient LIKE @q ESCAPE '\\' OR l.Title LIKE @q ESCAPE '\\' OR l.Body LIKE @q ESCAPE '\\')");
    }
    const scopeWhere = req.projectScope ? projectPredicate(req.projectScope, "b.ProjectId") : "";
    const rows = (await rq.query(`${SHIFT_SQL}
      SELECT TOP 100 l.Id, l.RuleId, l.BookingId, l.Channel
      FROM dbo.CrmReminderLog l
      JOIN dbo.CrmBooking b ON b.Id = l.BookingId
      LEFT JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      WHERE ${where.join(" AND ")}${scopeWhere}
      ORDER BY l.SentAt DESC, l.Id DESC`)).recordset;
    let sent = 0, skipped = 0, failed = 0;
    for (const row of rows) {
      const out = await resendLog(row.Id);
      if (out.error) { skipped++; continue; }
      if (out.result?.status === "Sent") sent++;
      else failed++;
    }
    if (rows.length) {
      await audit(pool, {
        ruleId,
        action: "Resent batch",
        detail: `${rows.length} checked: ${sent} sent, ${failed} failed, ${skipped} skipped`,
        by: actorId(req),
      }).catch(() => {});
    }
    res.json({ success: true, attempted: rows.length, sent, failed, skipped });
  } catch (e) { fail(res, e, "POST /log/resend-failed"); }
});

// ── Paused bookings ──────────────────────────────────────────────────────────────────────────────────────────────
router.get("/pauses", requireAnyPageRight(BOOKING_PAGES, "view"), async (req, res) => {
  try {
    const bookingId = req.query.bookingId ? parseInt(req.query.bookingId, 10) : null;
    const q = String(req.query.q || "").trim();
    const rq = withBiz(getPool().request()).input("bid", sql.Int, Number.isInteger(bookingId) ? bookingId : null);
    let qWhere = "";
    if (q) {
      rq.input("q", sql.NVarChar(100), `%${q.replace(/[\\%_[]/g, (c) => `\\${c}`)}%`);
      qWhere = " AND (b.BookingNo LIKE @q ESCAPE '\\' OR a.ApplicantName LIKE @q ESCAPE '\\' OR p.Reason LIKE @q ESCAPE '\\' OR r.Name LIKE @q ESCAPE '\\')";
    }
    const r = await rq.query(`
      SELECT p.*, b.BookingNo, b.ProjectId, b.ProjectName, b.UnitNo, a.ApplicantName, r.Name AS RuleName, pu.name AS PausedByName, eu.name AS EndedByName,
             CAST(CASE WHEN p.EndedAt IS NULL AND (p.PausedUntil IS NULL OR p.PausedUntil >= @today) THEN 1 ELSE 0 END AS BIT) AS IsLive
      FROM dbo.CrmReminderPause p
      JOIN dbo.CrmBooking b ON b.Id = p.BookingId
      JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      LEFT JOIN dbo.CrmReminderRule r ON r.Id = p.RuleId
      LEFT JOIN dbo.users pu ON pu.id = p.PausedBy LEFT JOIN dbo.users eu ON eu.id = p.EndedBy
      WHERE (@bid IS NULL OR p.BookingId = @bid)${projectPredicate(req.projectScope, "b.ProjectId")}${qWhere}
      ORDER BY IsLive DESC, p.PausedAt DESC`);
    res.json({ rows: r.recordset });
  } catch (e) { fail(res, e, "GET /pauses"); }
});

// Live bookings to pause, by booking no. or customer name.
router.get("/bookings", requirePageRight(PAGE, "view"), async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    const pid = posInt(req.query.projectId);
    if (req.query.projectId && pid == null) return res.status(400).json({ error: "Invalid project id" });
    const rq = getPool().request().input("q", sql.NVarChar(100), `%${q.replace(/[\\%_[]/g, (c) => `\\${c}`)}%`);
    if (pid != null) rq.input("filterPid", sql.Int, pid);
    const r = await rq.query(`
      SELECT TOP 20 b.Id, b.BookingNo, a.ApplicantName, b.ProjectId, b.ProjectName, b.UnitNo
      FROM dbo.CrmBooking b JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      WHERE b.IsActive = 1 AND b.Status NOT IN ${DEAD_BOOKING_SQL}
        AND (b.BookingNo LIKE @q ESCAPE '\\' OR a.ApplicantName LIKE @q ESCAPE '\\')${pid != null ? " AND b.ProjectId = @filterPid" : ""}${projectPredicate(req.projectScope, "b.ProjectId")}
      ORDER BY b.BookingDate DESC`);
    res.json({ rows: r.recordset });
  } catch (e) { fail(res, e, "GET /bookings"); }
});

router.post("/pauses", requireAnyPageRight(BOOKING_PAGES, "edit"), async (req, res) => {
  const b = req.body || {};
  const bookingId = parseId(String(b.BookingId ?? ""));
  const ruleId = b.RuleId ? parseId(String(b.RuleId)) : null;
  const reason = String(b.Reason || "").trim();
  if (bookingId === null) return res.status(400).json({ error: "Choose the booking." });
  if (!reason) return res.status(400).json({ error: "Say why the reminders are paused." });
  if (b.PausedUntil && !/^\d{4}-\d{2}-\d{2}$/.test(String(b.PausedUntil))) return res.status(400).json({ error: "Invalid date" });
  if (b.PausedUntil && String(b.PausedUntil) < businessDate()) return res.status(400).json({ error: "Pause end date cannot be in the past." });
  try {
    if (!(await assertBookingAllowed(req, res, bookingId))) return;
    // A rule-specific pause must belong to the same project as the booking
    // (or be a deliberately all-project rule).  Otherwise a stale/selectable
    // rule id could make a pause that will never affect the booking.
    if (ruleId != null) {
      const owner = await getPool().request().input("rule", sql.Int, ruleId).input("booking", sql.Int, bookingId).query(`
        SELECT r.Id FROM dbo.CrmReminderRule r
        JOIN dbo.CrmBooking b ON b.Id = @booking
        WHERE r.Id = @rule AND (r.ProjectId IS NULL OR r.ProjectId = b.ProjectId)`);
      if (!owner.recordset.length) return res.status(400).json({ error: "Choose a reminder for this booking's project." });
    }
    const overlap = await getPool().request().input("bid", sql.Int, bookingId).input("rule", sql.Int, ruleId).input("today", sql.Date, businessDate()).query(`
      SELECT TOP 1 p.Id FROM dbo.CrmReminderPause p
      WHERE p.BookingId = @bid AND p.EndedAt IS NULL AND (p.PausedUntil IS NULL OR p.PausedUntil >= @today)
        AND (p.RuleId IS NULL OR @rule IS NULL OR p.RuleId = @rule)`);
    if (overlap.recordset.length) {
      return res.status(409).json({ error: "This booking already has an active pause covering these reminders — edit or resume it instead." });
    }
    const r = await getPool().request().input("bid", sql.Int, bookingId).input("rule", sql.Int, ruleId).input("why", sql.NVarChar(500), reason.slice(0, 500))
      .input("until", sql.Date, b.PausedUntil || null).input("by", sql.Int, actorId(req))
      .query(`INSERT INTO dbo.CrmReminderPause (BookingId, RuleId, Reason, PausedUntil, PausedBy) OUTPUT INSERTED.Id
              SELECT @bid, @rule, @why, @until, @by WHERE EXISTS (SELECT 1 FROM dbo.CrmBooking WHERE Id = @bid)`);
    if (!r.recordset.length) return res.status(404).json({ error: "Booking not found" });
    await audit(getPool(), { ruleId, bookingId, action: "Paused", detail: reason.slice(0, 500), by: actorId(req) });
    res.status(201).json({ success: true, id: r.recordset[0].Id });
  } catch (e) { fail(res, e, "POST /pauses"); }
});

// ── Send a reminder by hand (Bookings list row, a booking's Reminders section) ──────────────────────────────────────
const SEND_PAGES = [...BOOKING_PAGES, "crm-bookings"];
router.get("/compose", requireAnyPageRight(SEND_PAGES, "view"), async (req, res) => {
  const bookingId = parseId(String(req.query.bookingId ?? ""));
  if (bookingId === null) return res.status(400).json({ error: "Choose the booking." });
  const includeRuleId = req.query.ruleId ? parseId(String(req.query.ruleId)) : null;
  if (req.query.ruleId && includeRuleId === null) return res.status(400).json({ error: "Invalid reminder id" });
  try {
    if (!(await assertBookingAllowed(req, res, bookingId))) return;
    const c = await composeForBooking(bookingId, { includeRuleId });
    if (!c) return res.status(404).json({ error: "Booking not found" });
    let ready = {};
    try {
      const status = await messagingStatus();
      ready = Object.fromEntries(Object.entries(PROVIDER_CHANNEL).map(([ch, key]) => [ch, !!status.find((x) => x.channel === key)?.ready]));
    } catch (e) { console.error("[crm-reminders] messaging status:", e.message); }
    res.json({ ...c, ready: { App: true, ...ready } });
  } catch (e) { fail(res, e, "GET /compose"); }
});

router.get("/recent", requireAnyPageRight(SEND_PAGES, "view"), async (req, res) => {
  const bookingId = parseId(String(req.query.bookingId ?? ""));
  if (bookingId === null) return res.status(400).json({ error: "Choose the booking." });
  try {
    if (!(await assertBookingAllowed(req, res, bookingId))) return;
    res.json({ rows: await recentCustomerReminders(getPool(), bookingId, 3) });
  } catch (e) { fail(res, e, "GET /recent"); }
});

router.post("/send", requireAnyPageRight(SEND_PAGES, "edit"), async (req, res) => {
  const b = req.body || {};
  const bookingId = parseId(String(b.bookingId ?? ""));
  const channels = [...new Set(Array.isArray(b.channels) ? b.channels : [])];
  const title = String(b.title || "").trim(), body = String(b.body || "").trim();
  if (bookingId === null) return res.status(400).json({ error: "Choose the booking." });
  if (!channels.length || channels.some((c) => !HAND_CHANNELS.includes(c))) return res.status(400).json({ error: `Choose where to send it: ${HAND_CHANNELS.join(", ")}.` });
  const needsTitle = channels.some((c) => c === "App" || c === "Email");
  if ((needsTitle && !title) || !body) return res.status(400).json({ error: needsTitle ? "Write the title and the message." : "Write the message." });
  const effectiveTitle = title || "Payment reminder";
  if (effectiveTitle.length > 200 || body.length > 1000) return res.status(400).json({ error: "The title is at most 200 characters and the message 1000." });
  try {
    if (!(await assertBookingAllowed(req, res, bookingId))) return;
    const ruleId = b.ruleId ? parseId(String(b.ruleId)) : null;
    const out = await sendByHand({ bookingId, channels, title: effectiveTitle, body, ruleId });
    if (out.error) return res.status(out.status).json({ error: out.error });
    const detail = out.result.results.map((r) => `${r.channel}: ${r.status === "NotSent" ? "Not sent" : r.status}`).join(" · ");
    await audit(getPool(), { ruleId, bookingId, action: "Sent by hand", detail: `${out.result.title} — ${detail}`.slice(0, 500),
      snapshot: out.result, by: actorId(req) });
    res.json({ success: true, ...out.result });
  } catch (e) { fail(res, e, "POST /send"); }
});

router.put("/pauses/:id/end", requireAnyPageRight(BOOKING_PAGES, "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  try {
    const r = await getPool().request().input("id", sql.Int, id).input("by", sql.Int, actorId(req))
      .query("UPDATE dbo.CrmReminderPause SET EndedAt = SYSDATETIME(), EndedBy = @by OUTPUT INSERTED.BookingId, INSERTED.RuleId WHERE Id = @id AND EndedAt IS NULL");
    if (!r.recordset.length) return res.status(400).json({ error: "This pause has already ended." });
    await audit(getPool(), { ruleId: r.recordset[0].RuleId, bookingId: r.recordset[0].BookingId, action: "Resumed", by: actorId(req) });
    res.json({ success: true });
  } catch (e) { fail(res, e, "PUT /pauses/:id/end"); }
});

router.put("/pauses/:id", requireAnyPageRight(BOOKING_PAGES, "edit"), async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: "Invalid id" });
  const b = req.body || {};
  const reason = String(b.Reason || "").trim();
  if (!reason) return res.status(400).json({ error: "Say why the reminders are paused." });
  if (b.PausedUntil && !/^\d{4}-\d{2}-\d{2}$/.test(String(b.PausedUntil))) return res.status(400).json({ error: "Invalid date" });
  if (b.PausedUntil && String(b.PausedUntil) < businessDate()) return res.status(400).json({ error: "Pause end date cannot be in the past." });
  const ruleId = b.RuleId ? parseId(String(b.RuleId)) : null;
  if (b.RuleId && ruleId === null) return res.status(400).json({ error: "Invalid reminder id" });
  try {
    const pool = getPool();
    const cur = (await pool.request().input("id", sql.Int, id).query("SELECT BookingId, EndedAt FROM dbo.CrmReminderPause WHERE Id = @id")).recordset[0];
    if (!cur) return res.status(404).json({ error: "Pause not found" });
    if (cur.EndedAt) return res.status(400).json({ error: "Ended pauses cannot be edited." });
    if (ruleId != null) {
      const owner = await pool.request().input("rule", sql.Int, ruleId).input("booking", sql.Int, cur.BookingId).query(`
        SELECT r.Id FROM dbo.CrmReminderRule r
        JOIN dbo.CrmBooking b ON b.Id = @booking
        WHERE r.Id = @rule AND (r.ProjectId IS NULL OR r.ProjectId = b.ProjectId)`);
      if (!owner.recordset.length) return res.status(400).json({ error: "Choose a reminder for this booking's project." });
    }
    await pool.request().input("id", sql.Int, id).input("rule", sql.Int, ruleId).input("why", sql.NVarChar(500), reason.slice(0, 500))
      .input("until", sql.Date, b.PausedUntil || null)
      .query("UPDATE dbo.CrmReminderPause SET RuleId = @rule, Reason = @why, PausedUntil = @until WHERE Id = @id");
    await audit(pool, { ruleId, bookingId: cur.BookingId, action: "Pause updated", detail: `${reason.slice(0, 400)}${b.PausedUntil ? ` (until ${b.PausedUntil})` : " (until resumed)"}`, by: actorId(req) });
    res.json({ success: true });
  } catch (e) { fail(res, e, "PUT /pauses/:id"); }
});

// Send a sample test reminder to the signed-in admin (never writes to CrmReminderLog or CrmCommunicationLog).
const TEST_FACTS = {
  CustomerName: "Rajesh Sharma (Test)",
  BookingNo: "BKG-TEST-0001",
  Project: "Sunrise Residency",
  Unit: "A-402",
  StartDate: "01 Dec 2026",
  DaysSinceStart: 7,
  ReminderNo: 1,
  Milestone: "Booking Amount",
  Amount: "₹2,50,000",
  DueDate: "10 Dec 2026",
  MilestoneCount: 2,
};
router.post("/test-send", requirePageRight(PAGE, "edit"), async (req, res) => {
  try {
    const pool = getPool();
    const uid = actorId(req);
    if (!uid) return res.status(401).json({ error: "Unauthorized" });
    const b = req.body || {};
    const channels = Array.isArray(b.channels) ? b.channels.filter((c) => c && c.IsActive !== false && c.IsActive !== 0) : [];
    if (!channels.length) return res.status(400).json({ error: "Switch on at least one channel to test." });
    const [hasWa, sysCfg, situations] = await Promise.all([
      usersHaveWhatsApp(pool).catch(() => false),
      typeof loadSystemConfig === "function" ? loadSystemConfig(pool) : Promise.resolve(null),
      typeof loadSituations === "function" ? loadSituations(pool, { includeInactive: true }) : Promise.resolve({}),
    ]);
    const me = (await pool.request().input("uid", sql.Int, uid).query(`SELECT id, name, email${hasWa ? ", WhatsAppNo" : ""} FROM dbo.users WHERE id = @uid`)).recordset[0];
    const testEmail = String(b.testEmail || me?.email || "").trim() || null;
    const testMobile = String(b.testMobile || me?.WhatsAppNo || "").trim() || null;
    const sitFacts = situations?.[b.situation]?.sampleFacts || {};
    const facts = { ...(sysCfg?.sampleFacts || TEST_FACTS), ...sitFacts, CustomerName: `${me?.name || "Sample Customer"} (Test)` };

    const results = [];
    for (const ch of channels) {
      const subject = render(ch.Title || b.name || "Reminder test", facts);
      const body = render(ch.Body || "", facts);
      if (!body.trim()) {
        results.push({ channel: ch.Channel, audience: ch.Audience, status: "Skipped", detail: "Message wording is empty" });
        continue;
      }
      try {
        if (ch.Channel === "Bell") {
          await emitNotification(pool, uid, "crm_reminder_test", `[TEST] ${subject}`, body, null, "crm_reminder_setup");
          results.push({ channel: "Bell", audience: ch.Audience, status: "Sent", detail: `Sent to ${me?.name || "your bell"}` });
        } else if (ch.Channel === "App" || ch.Channel === "Portal") {
          results.push({ channel: ch.Channel, audience: ch.Audience, status: "Previewed", detail: "Customer App/Portal messages are delivered to signed-in customer devices only." });
        } else if (ch.Channel === "Email") {
          if (!testEmail) { results.push({ channel: "Email", audience: ch.Audience, status: "Skipped", detail: "Enter a test e-mail address" }); continue; }
          const out = await sendViaProvider(PROVIDER_CHANNEL.Email, { to: testEmail, subject: `[TEST] ${subject}`, text: body });
          results.push({ channel: "Email", audience: ch.Audience, status: out.ok ? "Sent" : out.skipped ? "NotSent" : "Failed", detail: out.ok ? `Sent to ${testEmail}` : out.error });
        } else if (ch.Channel === "SMS" || ch.Channel === "WhatsApp") {
          if (!testMobile) { results.push({ channel: ch.Channel, audience: ch.Audience, status: "Skipped", detail: "Enter a test mobile number" }); continue; }
          const template = ch.Channel === "WhatsApp" && ch.TemplateName
            ? { name: ch.TemplateName, language: ch.TemplateLanguage || "en", params: [...String(ch.Body || "").matchAll(/\{(\w+)\}/g)].map((m) => String(facts[m[1]] ?? "")) }
            : null;
          const out = await sendViaProvider(PROVIDER_CHANNEL[ch.Channel], { to: testMobile, text: body, template });
          results.push({ channel: ch.Channel, audience: ch.Audience, status: out.ok ? "Sent" : out.skipped ? "NotSent" : "Failed", detail: out.ok ? `Sent to ${testMobile}` : out.error });
        }
      } catch (err) {
        results.push({ channel: ch.Channel, audience: ch.Audience, status: "Failed", detail: err.message || "Delivery failed" });
      }
    }
    res.locals.noChange = true;
    res.setHeader("X-Changes-Nothing", "1");
    res.json({ success: true, results });
  } catch (e) { fail(res, e, "POST /test-send"); }
});

module.exports = router;
