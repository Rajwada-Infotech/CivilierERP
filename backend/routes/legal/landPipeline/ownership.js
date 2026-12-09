"use strict";

const { getPool, sql } = require("../../../db");
const { requirePageRight } = require("../../../middleware/requirePageRight");
const { canAct } = require("../approvalAuthority");
const { writeAudit } = require("../legalAudit");
const { FINAL_CHECKS } = require("../masterConfig");
const express = require("express");
const projectGuard = require("../projectGuard");
const { LAND_PAGE, idParam, text, loadLand } = require("./shared");

// Ownership chain (step 5, and step 23 from the registered deed) and the final verification list.
const router = express.Router();
router.param("id", projectGuard.landParam("auto"));

// ── Phase 6 ──────────────────────────────────────────────────────────────────────────────────────

// ── Ownership chain (step 5, and step 23 from the registered deed) ───────────────────────────────
// One change of ownership at a time, the way a chain of title is read: the land's current owners give
// (all or part of) their shares to new owners on a date. The giving owners' records end the day before,
// anyone giving only part keeps the rest in a new record from that date, and every new owner gets a record
// starting on that date. A transfer event is written per new owner (From = the giving owners), plus the
// inheritance (with heirs) or partition record when the type calls for it. Nothing earlier is overwritten.

const dateOk = (d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
const shareOk = (n) => Number.isFinite(n) && n > 0 && n <= 100;

/** Reads and checks the body of an ownership change. Returns { error } or the clean values. */
function readChange(b) {
  const first = b.first === true;
  const date = typeof b.date === "string" ? b.date.slice(0, 10) : "";
  const from = Array.isArray(b.from) ? b.from.map((x) => ({ recordId: idParam(x.recordId), share: Number(x.sharePct) })) : [];
  const to = Array.isArray(b.to)
    ? b.to.map((x) => ({ name: text(x.name, 200), guardian: text(x.guardian, 200), relationshipTypeId: idParam(x.relationshipTypeId), share: Number(x.sharePct) }))
    : [];
  if (!dateOk(date)) return { error: first ? "Enter the date the first owner's ownership starts" : "Enter the date of the change" };
  if (!first && !idParam(b.transferTypeId)) return { error: "Choose how the ownership changed (sale, inheritance, gift…)" };
  if (!to.length || to.some((x) => !x.name || !shareOk(x.share))) return { error: "Enter each new owner's name and share (%)" };
  if (first) {
    const total = to.reduce((a, x) => a + x.share, 0);
    if (total > 100.0001) return { error: `First owners' shares add up to ${total}% — more than 100%` };
  } else {
    if (!from.length || from.some((x) => !x.recordId || !shareOk(x.share))) return { error: "Choose who gives the land and the share (%) each gives" };
    const out = from.reduce((a, x) => a + x.share, 0);
    const into = to.reduce((a, x) => a + x.share, 0);
    if (Math.abs(out - into) > 0.0001) return { error: `Shares given (${out}%) and shares received (${into}%) must be equal` };
  }
  const inh = b.inheritance || {};
  if (inh.dateOfDeath && !dateOk(String(inh.dateOfDeath).slice(0, 10))) return { error: "Date of death is not valid" };
  return {
    first, date, from, to,
    transferTypeId: idParam(b.transferTypeId),
    ownershipTypeId: idParam(b.ownershipTypeId),
    doc: {
      docTypeId: idParam(b.docTypeId), documentNo: text(b.documentNo, 100), deedNo: text(b.deedNo, 60), fileId: idParam(b.fileId),
      officeId: idParam(b.registrationOfficeId), regDate: dateOk(String(b.registrationDate || "").slice(0, 10)) ? String(b.registrationDate).slice(0, 10) : null,
      value: Number.isFinite(Number(b.transferValue)) && b.transferValue !== "" && b.transferValue != null ? Number(b.transferValue) : null,
    },
    inheritance: {
      dateOfDeath: inh.dateOfDeath ? String(inh.dateOfDeath).slice(0, 10) : null,
      deathCertFileId: idParam(inh.deathCertFileId), heirCertFileId: idParam(inh.heirCertFileId),
      supportingType: ["None", "Will", "Probate", "Succession Certificate", "Court Order"].includes(inh.supportingType) ? inh.supportingType : "None",
      supportingFileId: idParam(inh.supportingFileId), mutationRecordNo: text(inh.mutationRecordNo, 60),
    },
    partitionNewReferences: text(b.partitionNewReferences, 300),
    remarks: text(b.remarks, 1000),
  };
}

/**
 * Applies one ownership change inside `tx`. Returns { error } (nothing written) or { message }.
 * `registeredDeedId` links the change to step 22's approved deed (step 23).
 */
async function applyOwnershipChange(tx, req, landId, c, { registeredDeedId = null } = {}) {
  const userId = req.user?.userId || null;
  const lk = (await tx.request().input("Type", sql.Int, c.transferTypeId).query(`
    SELECT (SELECT Name FROM dbo.LegalLookupValue WHERE LookupId = @Type AND Category = N'transfer-type') AS typeName,
           (SELECT TOP 1 LookupId FROM dbo.LegalLookupValue WHERE Category = N'ownership-type' AND Name = N'Individual') AS individual,
           (SELECT TOP 1 LookupId FROM dbo.LegalLookupValue WHERE Category = N'ownership-type' AND Name = N'Inherited') AS inherited,
           (SELECT TOP 1 LookupId FROM dbo.LegalLookupValue WHERE Category = N'ownership-type' AND Name = N'Joint') AS joint`)).recordset[0];
  if (!c.first && !lk.typeName) return { error: "Choose a valid transfer type" };
  const typeName = lk.typeName || "First owner";

  // Who gives: current owners of this land, locked for the change.
  let recs = [];
  if (!c.first) {
    recs = (await tx.request().input("Land", sql.Int, landId).input("Ids", sql.NVarChar(sql.MAX), JSON.stringify(c.from.map((x) => x.recordId))).query(`
      SELECT RecordId, OwnerName, OwnerGuardian, PersonId, OwnershipTypeId, RelationshipTypeId, SharePct, ValidFrom
      FROM dbo.LegalOwnershipRecord WITH (UPDLOCK, ROWLOCK)
      WHERE LandId = @Land AND IsActive = 1 AND ValidTo IS NULL AND RecordId IN (SELECT CAST(value AS INT) FROM OPENJSON(@Ids))`)).recordset;
    for (const g of c.from) {
      const r = recs.find((x) => x.RecordId === g.recordId);
      if (!r) return { error: "One of the giving owners is not a current owner of this land" };
      if (g.share > Number(r.SharePct) + 0.0001) return { error: `${r.OwnerName} holds ${Number(r.SharePct)}% — cannot give ${g.share}%` };
      if (new Date(c.date) <= new Date(r.ValidFrom)) return { error: `The change date must be after ${r.OwnerName}'s ownership started (${String(r.ValidFrom.toISOString?.() ?? r.ValidFrom).slice(0, 10)})` };
    }
  } else {
    const current = (await tx.request().input("Land", sql.Int, landId).query(
      "SELECT ISNULL(SUM(SharePct), 0) AS s FROM dbo.LegalOwnershipRecord WHERE LandId = @Land AND IsActive = 1 AND ValidTo IS NULL")).recordset[0].s;
    const add = c.to.reduce((a, x) => a + x.share, 0);
    if (Number(current) + add > 100.0001) return { error: `This land already has ${Number(current)}% recorded; adding ${add}% would exceed 100%` };
  }
  const fromNames = recs.map((r) => r.OwnerName).join(", ").slice(0, 200) || null;
  const fromGuardian = recs.length === 1 ? recs[0].OwnerGuardian : null;
  const isInheritance = /inherit/i.test(typeName);
  const isPartition = /partition/i.test(typeName);
  const newOwnershipType = c.ownershipTypeId || (isInheritance ? lk.inherited : c.to.length > 1 ? lk.joint || lk.individual : lk.individual);

  // Inheritance: the deceased is the (single) giving owner; heirs are the receivers.
  let inheritanceId = null;
  if (isInheritance && recs.length) {
    const ins = await tx.request().input("Land", sql.Int, landId).input("Name", sql.NVarChar(200), recs[0].OwnerName).input("G", sql.NVarChar(200), recs[0].OwnerGuardian)
      .input("Person", sql.Int, recs[0].PersonId).input("Death", sql.Date, c.inheritance.dateOfDeath)
      .input("DC", sql.Int, c.inheritance.deathCertFileId).input("HC", sql.Int, c.inheritance.heirCertFileId || c.doc.fileId)
      .input("ST", sql.NVarChar(40), c.inheritance.supportingType).input("SF", sql.Int, c.inheritance.supportingFileId)
      .input("Mut", sql.NVarChar(60), c.inheritance.mutationRecordNo || c.doc.documentNo).input("UserId", sql.Int, userId)
      .query(`INSERT INTO dbo.LegalInheritance (LandId, DeceasedName, DeceasedGuardian, DeceasedPersonId, DateOfDeath, DeathCertFileId, HeirCertFileId, SupportingType, SupportingFileId, MutationRecordNo, VerificationStatus, CreatedBy)
              OUTPUT INSERTED.InheritanceId AS id
              VALUES (@Land, @Name, @G, @Person, @Death, @DC, @HC, @ST, @SF, @Mut, N'Verified', @UserId)`);
    inheritanceId = ins.recordset[0].id;
  }
  if (isPartition) {
    await tx.request().input("Land", sql.Int, landId).input("Date", sql.Date, c.date).input("UserId", sql.Int, userId)
      .input("Parties", sql.NVarChar(1000), `${fromNames || "Co-owners"} → ${c.to.map((x) => x.name).join(", ")}`.slice(0, 1000))
      .input("Shares", sql.NVarChar(1000), c.to.map((x) => `${x.name} ${x.share}%`).join(", ").slice(0, 1000))
      .input("Refs", sql.NVarChar(300), c.partitionNewReferences).input("File", sql.Int, c.doc.fileId)
      .query(`INSERT INTO dbo.LegalPartition (LandId, PartitionType, PartitionDate, PartiesInvolved, ShareDetails, NewReferences, DeedFileId, VerificationStatus, CreatedBy)
              VALUES (@Land, N'Mutual / Amicable', @Date, @Parties, @Shares, @Refs, @File, N'Verified', @UserId)`);
  }

  for (const n of c.to) {
    let eventId = null;
    // Every new owner is in the Owner list (matched by name, added when new), so the same person is offered next time.
    const personId = await ownerPersonId(tx, n.name, n.guardian, userId);
    {  // every owner, the first one too, gets a chain entry so it can be shown, edited and verified
      const ev = await tx.request()
        .input("Land", sql.Int, landId).input("Type", sql.Int, c.transferTypeId || (await tx.request().query("SELECT TOP 1 LookupId AS id FROM dbo.LegalLookupValue WHERE Category = N'transfer-type' AND Name = N'Sale'")).recordset[0]?.id)
        .input("Date", sql.Date, c.date).input("Prev", sql.NVarChar(200), fromNames).input("PrevG", sql.NVarChar(200), fromGuardian)
        .input("New", sql.NVarChar(200), n.name).input("NewG", sql.NVarChar(200), n.guardian)
        .input("DocType", sql.Int, c.doc.docTypeId).input("DocNo", sql.NVarChar(100), c.doc.documentNo).input("DeedNo", sql.NVarChar(60), c.doc.deedNo)
        .input("Office", sql.Int, c.doc.officeId).input("RegDate", sql.Date, c.doc.regDate).input("Share", sql.Decimal(7, 4), n.share)
        .input("Value", sql.Decimal(18, 2), c.doc.value).input("File", sql.Int, c.doc.fileId).input("Deed", sql.Int, registeredDeedId)
        .input("Remarks", sql.NVarChar(1000), c.first ? (c.remarks || "Earliest documented owner") : c.remarks).input("UserId", sql.Int, userId).input("Person", sql.Int, personId)
        .query(`
          INSERT INTO dbo.LegalOwnershipEvent (LandId, TransferTypeId, EventDate, PreviousOwnerName, PreviousOwnerGuardian, NewOwnerName, NewOwnerGuardian, DocTypeId, DocumentNo, DeedNo,
            RegistrationOfficeId, RegistrationDate, TransferSharePct, TransferValue, DocFileId, RegisteredDeedId, VerificationStatus, Remarks, CreatedBy, NewOwnerId)
          OUTPUT INSERTED.EventId AS id
          VALUES (@Land, @Type, @Date, @Prev, @PrevG, @New, @NewG, @DocType, @DocNo, @DeedNo, @Office, @RegDate, @Share, @Value, @File, @Deed, N'Verified', @Remarks, @UserId, @Person)`);
      eventId = ev.recordset[0].id;
    }
    await tx.request().input("Land", sql.Int, landId).input("Name", sql.NVarChar(200), n.name).input("G", sql.NVarChar(200), n.guardian)
      .input("Type", sql.Int, newOwnershipType).input("Rel", sql.Int, n.relationshipTypeId).input("Share", sql.Decimal(7, 4), n.share)
      .input("Date", sql.Date, c.date).input("Event", sql.Int, eventId).input("Prev", sql.NVarChar(200), fromNames)
      .input("File", sql.Int, c.doc.fileId).input("UserId", sql.Int, userId).input("Person", sql.Int, personId)
      .query(`INSERT INTO dbo.LegalOwnershipRecord (LandId, OwnerName, OwnerGuardian, OwnershipTypeId, RelationshipTypeId, SharePct, ValidFrom, EventId, PreviousOwnerName, TransferDocFileId, VerificationStatus, CreatedBy, PersonId)
              VALUES (@Land, @Name, @G, @Type, @Rel, @Share, @Date, @Event, @Prev, @File, N'Verified', @UserId, @Person)`);
    if (inheritanceId) {
      await tx.request().input("Land", sql.Int, landId).input("Inh", sql.Int, inheritanceId).input("Name", sql.NVarChar(200), n.name).input("G", sql.NVarChar(200), n.guardian)
        .input("Rel", sql.Int, n.relationshipTypeId).input("Share", sql.Decimal(7, 4), n.share).input("UserId", sql.Int, userId)
        .query("INSERT INTO dbo.LegalInheritanceHeir (LandId, InheritanceId, HeirName, HeirGuardian, RelationshipTypeId, SharePct, CreatedBy) VALUES (@Land, @Inh, @Name, @G, @Rel, @Share, @UserId)");
    }
  }

  // The givers: end the day before; keep any share not given.
  for (const g of c.from) {
    const r = recs.find((x) => x.RecordId === g.recordId);
    await tx.request().input("Id", sql.Int, r.RecordId).input("Date", sql.Date, c.date).input("UserId", sql.Int, userId)
      .query("UPDATE dbo.LegalOwnershipRecord SET ValidTo = DATEADD(day, -1, @Date), UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME() WHERE RecordId = @Id");
    const rest = Number(r.SharePct) - g.share;
    if (rest > 0.0001) {
      await tx.request().input("Land", sql.Int, landId).input("Name", sql.NVarChar(200), r.OwnerName).input("G", sql.NVarChar(200), r.OwnerGuardian)
        .input("Person", sql.Int, r.PersonId).input("Type", sql.Int, r.OwnershipTypeId).input("Rel", sql.Int, r.RelationshipTypeId)
        .input("Share", sql.Decimal(7, 4), rest).input("Date", sql.Date, c.date).input("UserId", sql.Int, userId)
        .input("Note", sql.NVarChar(1000), `Keeps ${Number(rest.toFixed(4))}% after giving ${g.share}% (${typeName}, ${c.date})`)
        .query(`INSERT INTO dbo.LegalOwnershipRecord (LandId, OwnerName, OwnerGuardian, PersonId, OwnershipTypeId, RelationshipTypeId, SharePct, ValidFrom, VerificationStatus, VerificationRemarks, CreatedBy)
                VALUES (@Land, @Name, @G, @Person, @Type, @Rel, @Share, @Date, N'Verified', @Note, @UserId)`);
    }
  }

  await writeAudit(tx, req, {
    action: c.first ? "First owner recorded" : "Ownership changed", entityType: "Land Property", entityId: landId, landId,
    oldValue: recs.length ? { owners: recs.map((r) => ({ name: r.OwnerName, share: Number(r.SharePct) })) } : null,
    newValue: { type: typeName, date: c.date, given: c.from, to: c.to.map((x) => ({ name: x.name, share: x.share })), document: c.doc.documentNo || c.doc.deedNo },
    remarks: c.remarks,
  });
  return {
    message: c.first
      ? `${c.to.map((x) => x.name).join(", ")} recorded as first owner(s) from ${c.date}`
      : `${typeName}: ${fromNames} → ${c.to.map((x) => x.name).join(", ")} on ${c.date}. Previous ownership ends ${new Date(new Date(c.date).getTime() - 86400000).toISOString().slice(0, 10)}.`,
  };
}

// Step 5: add the first owner, or record one change of ownership.
/** The Owner-list person for a name (same name, and same father / husband when both are known), added when new. */
async function ownerPersonId(conn, name, guardian, userId) {
  const n = String(name || "").trim().replace(/\s+/g, " ").slice(0, 200);
  if (!n) return null;
  const g = String(guardian || "").trim().slice(0, 200) || null;
  const hit = (await conn.request().input("Name", sql.NVarChar(200), n).input("G", sql.NVarChar(200), g)
    .query(`SELECT TOP 1 PersonId FROM dbo.LegalPerson WHERE PersonRole = N'Owner' AND IsActive = 1 AND LTRIM(RTRIM(FullName)) = @Name
            AND (@G IS NULL OR GuardianName IS NULL OR GuardianName = @G) ORDER BY CASE WHEN GuardianName = @G THEN 0 ELSE 1 END`)).recordset[0];
  if (hit) return hit.PersonId;
  return (await conn.request().input("Name", sql.NVarChar(200), n).input("G", sql.NVarChar(200), g).input("UserId", sql.Int, userId || null)
    .query(`INSERT INTO dbo.LegalPerson (PersonRole, FullName, GuardianName, PartyType, IsActive, CreatedBy, CreatedAt)
            OUTPUT INSERTED.PersonId VALUES (N'Owner', @Name, @G, N'Individual', 1, @UserId, SYSUTCDATETIME())`)).recordset[0].PersonId;
}

router.post("/:id/ownership/change", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  { const amend = require("../landAmendment"); if (await amend.isLocked(getPool(), idParam(req.params.id))) return res.status(409).json({ error: amend.LOCK_MSG }); }
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  const c = readChange(req.body || {});
  if (c.error) return res.status(400).json({ error: c.error });
  const tx = new sql.Transaction(getPool());
  try {
    await tx.begin();
    const land = await loadLand(tx, id);
    if (!land) { await tx.rollback(); return res.status(404).json({ error: "Land property not found" }); }
    if (land.IsCancelled) { await tx.rollback(); return res.status(409).json({ error: "This land's transaction is cancelled" }); }
    const r = await applyOwnershipChange(tx, req, id, c);
    if (r.error) { await tx.rollback(); return res.status(409).json({ error: r.error }); }
    await tx.commit();
    res.status(201).json({ message: r.message });
  } catch (err) {
    try { await tx.rollback(); } catch { /* already rolled back */ }
    console.error("[legal-land] ownership change:", err.message);
    res.status(500).json({ error: "Couldn't record the ownership change. Please try again." });
  }
});

// Step 5: undo the latest change (only while none of its records is verified). Its rows are deactivated, not
// deleted, and the owners it ended become current again.
router.post("/:id/ownership/undo", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  { const amend = require("../landAmendment"); if (await amend.isLocked(getPool(), idParam(req.params.id))) return res.status(409).json({ error: amend.LOCK_MSG }); }
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  const tx = new sql.Transaction(getPool());
  try {
    await tx.begin();
    const refuse = async (s, msg) => { await tx.rollback(); return res.status(s).json({ error: msg }); };
    const last = (await tx.request().input("Land", sql.Int, id).query(`
      SELECT TOP 1 ValidFrom AS d FROM dbo.LegalOwnershipRecord WITH (UPDLOCK) WHERE LandId = @Land AND IsActive = 1 ORDER BY ValidFrom DESC, RecordId DESC`)).recordset[0];
    if (!last) return refuse(404, "No ownership recorded yet");
    const d = last.d;
    const rows = (await tx.request().input("Land", sql.Int, id).input("D", sql.Date, d).query(`
      SELECT (SELECT COUNT(*) FROM dbo.LegalLand WHERE LandId = @Land AND WorkflowStatus IN (N'Deed Process', N'Deed Completed', N'Deed Registration', N'Registered')) AS verified,
             (SELECT COUNT(*) FROM dbo.LegalOwnershipEvent WHERE LandId = @Land AND IsActive = 1 AND EventDate = @D AND RegisteredDeedId IS NOT NULL) AS fromDeed`)).recordset[0];
    if (rows.verified) return refuse(409, "This land is verified and in Deed Process — its ownership can no longer be undone");
    if (rows.fromDeed) return refuse(409, "The latest change came from the registered deed (step 23) and cannot be undone here");
    const userId = req.user?.userId || null;
    await tx.request().input("Land", sql.Int, id).input("D", sql.Date, d).input("UserId", sql.Int, userId).query(`
      UPDATE dbo.LegalOwnershipRecord SET IsActive = 0, UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME() WHERE LandId = @Land AND IsActive = 1 AND ValidFrom = @D;
      UPDATE dbo.LegalOwnershipEvent SET IsActive = 0, UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME() WHERE LandId = @Land AND IsActive = 1 AND EventDate = @D;
      UPDATE h SET IsActive = 0, UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME() FROM dbo.LegalInheritanceHeir h JOIN dbo.LegalInheritance i ON i.InheritanceId = h.InheritanceId
        WHERE i.LandId = @Land AND i.IsActive = 1 AND i.CreatedAt >= DATEADD(day, -1, CAST(@D AS DATETIME2))
          AND EXISTS (SELECT 1 FROM dbo.LegalOwnershipRecord r WHERE r.LandId = @Land AND r.ValidTo = DATEADD(day, -1, @D) AND r.OwnerName = i.DeceasedName);
      UPDATE i SET IsActive = 0, UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME() FROM dbo.LegalInheritance i
        WHERE i.LandId = @Land AND i.IsActive = 1
          AND EXISTS (SELECT 1 FROM dbo.LegalOwnershipRecord r WHERE r.LandId = @Land AND r.ValidTo = DATEADD(day, -1, @D) AND r.OwnerName = i.DeceasedName);
      UPDATE dbo.LegalPartition SET IsActive = 0, UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME() WHERE LandId = @Land AND IsActive = 1 AND PartitionDate = @D;
      UPDATE dbo.LegalOwnershipRecord SET ValidTo = NULL, UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME() WHERE LandId = @Land AND IsActive = 1 AND ValidTo = DATEADD(day, -1, @D);`);
    await writeAudit(tx, req, { action: "Ownership change undone", entityType: "Land Property", entityId: id, landId: id, oldValue: { date: d } });
    await tx.commit();
    res.json({ message: "Latest ownership change undone — the previous owners are current again" });
  } catch (err) {
    try { await tx.rollback(); } catch { /* already rolled back */ }
    console.error("[legal-land] ownership undo:", err.message);
    res.status(500).json({ error: "Couldn't undo. Please try again." });
  }
});

// Step 5: edit one change of ownership (identified by its date). Date, document and the new owners' names /
// father's names / relationships can change; shares cannot (delete and record the change again for that).
// A new date moves the previous owners' end date and the new owners' start date with it, and must stay after
// the givers' start and not after any later change. The edited change goes back to Pending for verification;
// a verified change can only be edited by a reviewer.
router.put("/:id/ownership/change/:date", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  { const amend = require("../landAmendment"); if (await amend.isLocked(getPool(), idParam(req.params.id))) return res.status(409).json({ error: amend.LOCK_MSG }); }
  const id = idParam(req.params.id);
  const date = String(req.params.date || "").slice(0, 10);
  const b = req.body || {};
  const newDate = b.date ? String(b.date).slice(0, 10) : date;
  if (!id || !dateOk(date) || !dateOk(newDate)) return res.status(400).json({ error: "Invalid change or date" });
  const owners = Array.isArray(b.owners) ? b.owners.map((o) => ({ eventId: idParam(o.eventId), name: text(o.name, 200), guardian: text(o.guardian, 200), rel: idParam(o.relationshipTypeId) })) : [];
  if (owners.some((o) => !o.eventId || !o.name)) return res.status(400).json({ error: "Every new owner needs a name" });
  const tx = new sql.Transaction(getPool());
  try {
    await tx.begin();
    const refuse = async (s, msg) => { await tx.rollback(); return res.status(s).json({ error: msg }); };
    const evs = (await tx.request().input("Land", sql.Int, id).input("D", sql.Date, date).query(`
      SELECT EventId, VerificationStatus, RegisteredDeedId FROM dbo.LegalOwnershipEvent WITH (UPDLOCK) WHERE LandId = @Land AND IsActive = 1 AND EventDate = @D`)).recordset;
    if (!evs.length) return refuse(404, "Change not found");
    if (evs.some((e) => e.RegisteredDeedId)) return refuse(409, "This change came from the registered deed (step 23); edit the deed instead");
    const recs = (await tx.request().input("Land", sql.Int, id).input("D", sql.Date, date).query(`
      SELECT RecordId, ValidFrom, ValidTo, VerificationStatus, EventId FROM dbo.LegalOwnershipRecord WITH (UPDLOCK)
      WHERE LandId = @Land AND IsActive = 1 AND (ValidFrom = @D OR ValidTo = DATEADD(day, -1, @D))`)).recordset;
    const starting = recs.filter((r) => String(r.ValidFrom.toISOString().slice(0, 10)) === date);
    const givers = recs.filter((r) => r.ValidTo && String(r.ValidTo.toISOString().slice(0, 10)) === new Date(new Date(date).getTime() - 86400000).toISOString().slice(0, 10));
    const inDeed = (await tx.request().input("Land", sql.Int, id).query("SELECT WorkflowStatus FROM dbo.LegalLand WHERE LandId = @Land")).recordset[0];
    if (["Deed Process", "Deed Completed", "Deed Registration", "Registered"].includes(inDeed?.WorkflowStatus) && !(await canAct(req, "Verifier", LAND_PAGE))) return refuse(409, "This land is verified and in Deed Process — only a verifier can edit it");
    if (newDate !== date) {
      const giverStart = givers.map((r) => r.ValidFrom.toISOString().slice(0, 10)).sort().pop();
      if (giverStart && newDate <= giverStart) return refuse(409, `The date must be after ${giverStart}, when the previous owner's ownership started`);
      const laterEnd = starting.filter((r) => r.ValidTo).map((r) => r.ValidTo.toISOString().slice(0, 10)).sort()[0];
      if (laterEnd && newDate > laterEnd) return refuse(409, `The date cannot be after ${laterEnd}, when the next change ends these owners' ownership`);
      const clash = (await tx.request().input("Land", sql.Int, id).input("N", sql.Date, newDate).input("D", sql.Date, date)
        .query("SELECT TOP 1 1 AS x FROM dbo.LegalOwnershipEvent WHERE LandId = @Land AND IsActive = 1 AND EventDate = @N AND EventDate <> @D")).recordset[0];
      if (clash) return refuse(409, "Another change is already recorded on that date");
    }
    const userId = req.user?.userId || null;
    const r0 = tx.request().input("Land", sql.Int, id).input("D", sql.Date, date).input("N", sql.Date, newDate).input("UserId", sql.Int, userId)
      .input("DocType", sql.Int, idParam(b.docTypeId)).input("DocNo", sql.NVarChar(100), text(b.documentNo, 100)).input("DeedNo", sql.NVarChar(60), text(b.deedNo, 60))
      .input("File", sql.Int, idParam(b.fileId)).input("Value", sql.Decimal(18, 2), Number.isFinite(Number(b.transferValue)) && b.transferValue !== "" && b.transferValue != null ? Number(b.transferValue) : null)
      .input("Remarks", sql.NVarChar(1000), text(b.remarks, 1000));
    await r0.query(`
      UPDATE dbo.LegalOwnershipEvent SET EventDate = @N, DocTypeId = @DocType, DocumentNo = @DocNo, DeedNo = @DeedNo, DocFileId = @File, TransferValue = @Value, Remarks = @Remarks,
             UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME()
      WHERE LandId = @Land AND IsActive = 1 AND EventDate = @D;
      UPDATE dbo.LegalOwnershipRecord SET ValidTo = DATEADD(day, -1, @N), UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME()
      WHERE LandId = @Land AND IsActive = 1 AND ValidTo = DATEADD(day, -1, @D);
      UPDATE dbo.LegalOwnershipRecord SET ValidFrom = @N, TransferDocFileId = ISNULL(@File, TransferDocFileId),
             UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME()
      WHERE LandId = @Land AND IsActive = 1 AND ValidFrom = @D;
      UPDATE dbo.LegalPartition SET PartitionDate = @N WHERE LandId = @Land AND IsActive = 1 AND PartitionDate = @D;`);
    for (const o of owners) {
      await tx.request().input("Ev", sql.Int, o.eventId).input("Land", sql.Int, id).input("Name", sql.NVarChar(200), o.name).input("G", sql.NVarChar(200), o.guardian)
        .input("Rel", sql.Int, o.rel).query(`
          -- The heir row is found by the owner's old name, so it is renamed first.
          UPDATE dbo.LegalInheritanceHeir SET HeirName = @Name, HeirGuardian = @G, RelationshipTypeId = @Rel
          WHERE LandId = @Land AND IsActive = 1 AND HeirName = (SELECT TOP 1 NewOwnerName FROM dbo.LegalOwnershipEvent WHERE EventId = @Ev);
          UPDATE dbo.LegalOwnershipEvent SET NewOwnerName = @Name, NewOwnerGuardian = @G WHERE EventId = @Ev AND LandId = @Land;
          UPDATE dbo.LegalOwnershipRecord SET OwnerName = @Name, OwnerGuardian = @G, RelationshipTypeId = @Rel WHERE EventId = @Ev AND LandId = @Land AND IsActive = 1;`);
    }
    // Later changes name these owners as "From": keep those names in step.
    await tx.request().input("Land", sql.Int, id).input("N", sql.Date, newDate).query(`
      UPDATE later SET PreviousOwnerName = LEFT((SELECT STRING_AGG(r.OwnerName, ', ') FROM dbo.LegalOwnershipRecord r
                                                 WHERE r.LandId = @Land AND r.IsActive = 1 AND r.ValidTo = DATEADD(day, -1, later.EventDate)), 200)
      FROM dbo.LegalOwnershipEvent later
      WHERE later.LandId = @Land AND later.IsActive = 1 AND later.EventDate > @N
        AND EXISTS (SELECT 1 FROM dbo.LegalOwnershipRecord r WHERE r.LandId = @Land AND r.IsActive = 1 AND r.ValidFrom = @N AND r.ValidTo = DATEADD(day, -1, later.EventDate));`);
    await writeAudit(tx, req, { action: "Ownership change edited", entityType: "Land Property", entityId: id, landId: id, oldValue: { date }, newValue: { date: newDate, owners: owners.map((o) => o.name), document: text(b.documentNo, 100) } });
    await tx.commit();
    res.json({ message: `Change ${newDate !== date ? `moved to ${newDate} and ` : ""}updated — sent back for verification` });
  } catch (err) {
    try { await tx.rollback(); } catch { /* already rolled back */ }
    console.error("[legal-land] ownership edit:", err.message);
    res.status(500).json({ error: "Couldn't update the change. Please try again." });
  }
});

// Step 23: the same change, from an approved registered deed — Sale, with the deed as its document.
router.post("/:id/ownership-transfer", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  { const amend = require("../landAmendment"); if (await amend.isLocked(getPool(), idParam(req.params.id))) return res.status(409).json({ error: amend.LOCK_MSG }); }
  const id = idParam(req.params.id);
  const b = req.body || {};
  const deedId = idParam(b.registeredDeedId);
  if (!id || !deedId) return res.status(400).json({ error: "Choose the registered deed" });
  const tx = new sql.Transaction(getPool());
  try {
    await tx.begin();
    const refuse = async (msg) => { await tx.rollback(); return res.status(409).json({ error: msg }); };
    const land = await loadLand(tx, id);
    if (!land) return refuse("Land property not found");
    if (land.IsOnHold || land.IsCancelled) return refuse("This land is on hold or cancelled");
    const deed = (await tx.request().input("Deed", sql.Int, deedId).input("Land", sql.Int, id).query(`
      SELECT RegisteredDeedNo, RegistrationDate, RegistrationOfficeId, DeedFileId, ApprovalStatus,
             (SELECT TOP 1 LookupId FROM dbo.LegalLookupValue WHERE Category = N'transfer-type' AND Name = N'Sale') AS sale,
             (SELECT TOP 1 DocTypeId FROM dbo.LegalDocumentType WHERE DocTypeCode = N'REG-DEED') AS regDeed
      FROM dbo.LegalRegisteredDeed WHERE RegisteredId = @Deed AND LandId = @Land AND IsActive = 1`)).recordset[0];
    if (!deed) return refuse("Registered deed not found on this land");
    if (deed.ApprovalStatus !== "Approved") return refuse("Approve the registered deed before recording the ownership transfer");
    const already = (await tx.request().input("Deed", sql.Int, deedId).query("SELECT TOP 1 1 AS x FROM dbo.LegalOwnershipEvent WHERE RegisteredDeedId = @Deed AND IsActive = 1")).recordset[0];
    if (already) return refuse("The ownership transfer for this deed is already recorded");
    const c = readChange({
      date: b.transferDate, transferTypeId: deed.sale,
      from: (b.sellers || []).map((x) => ({ recordId: x.recordId, sharePct: x.sharePct })),
      to: (b.buyers || []).map((x) => ({ name: x.name, guardian: x.guardian, sharePct: x.sharePct })),
      docTypeId: deed.regDeed, documentNo: deed.RegisteredDeedNo, deedNo: deed.RegisteredDeedNo, fileId: deed.DeedFileId,
      registrationOfficeId: deed.RegistrationOfficeId, registrationDate: deed.RegistrationDate?.toISOString?.().slice(0, 10), remarks: b.remarks,
    });
    if (c.error) { await tx.rollback(); return res.status(400).json({ error: c.error }); }
    const r = await applyOwnershipChange(tx, req, id, c, { registeredDeedId: deedId });
    if (r.error) return refuse(r.error);
    await tx.commit();
    res.status(201).json({ message: `Ownership transfer recorded from deed ${deed.RegisteredDeedNo} — verify the new records` });
  } catch (err) {
    try { await tx.rollback(); } catch { /* already rolled back */ }
    console.error("[legal-land] transfer:", err.message);
    res.status(500).json({ error: "Couldn't record the transfer. Please try again." });
  }
});

// Step 27: adds the final checks this land does not have yet.
router.post("/:id/final-checks/init", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const r = await getPool().request().input("Id", sql.Int, id).input("UserId", sql.Int, req.user?.userId || null)
      .input("Items", sql.NVarChar(sql.MAX), JSON.stringify(FINAL_CHECKS))
      .query(`
        INSERT INTO dbo.LegalFinalCheck (LandId, CheckItem, Result, CreatedBy)
        OUTPUT INSERTED.CheckItem
        SELECT @Id, j.value, N'Pending', @UserId FROM OPENJSON(@Items) j
        WHERE EXISTS (SELECT 1 FROM dbo.LegalLand WHERE LandId = @Id)
          AND NOT EXISTS (SELECT 1 FROM dbo.LegalFinalCheck c WHERE c.LandId = @Id AND c.CheckItem = j.value);`);
    res.json({ message: r.recordset.length ? `${r.recordset.length} check(s) added` : "Every check is already on the list" });
  } catch (err) {
    console.error("[legal-land] final init:", err.message);
    res.status(500).json({ error: "Couldn't create the checklist" });
  }
});


module.exports = router;
