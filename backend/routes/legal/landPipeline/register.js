"use strict";

const { getPool, sql } = require("../../../db");
const { requirePageRight } = require("../../../middleware/requirePageRight");
const { writeAudit } = require("../legalAudit");
const express = require("express");
const projectGuard = require("../projectGuard");
const { LAND_PAGE, idParam, text, requireApprove } = require("./shared");

// Current land register and snapshots, delete and cancel.
const router = express.Router();
router.param("id", projectGuard.landParam("auto"));

/** Step 29: the land's current register — owners and shares, area and unsold area, record references, deed, mutation, status. */
async function currentRegister(conn, id) {
  const r = await conn.request().input("Id", sql.Int, id).query(`
    SELECT l.LandCode, l.LandName, l.Area, u.UnitName, l.Area * u.SqFtFactor AS AreaSqft, l.LandStatus, l.WorkflowStatus, l.IsOnHold, l.IsCancelled,
           m.MouzaName, m.JLNo
      FROM dbo.LegalLand l LEFT JOIN dbo.LegalAreaUnit u ON u.AreaUnitId = l.AreaUnitId LEFT JOIN dbo.LegalMouza m ON m.MouzaId = l.MouzaId WHERE l.LandId = @Id;
    SELECT OwnerName, OwnerGuardian, SharePct, ValidFrom, VerificationStatus FROM dbo.LegalOwnershipRecord WHERE LandId = @Id AND IsActive = 1 AND ValidTo IS NULL ORDER BY SharePct DESC;
    SELECT ISNULL(SUM(t.TxnArea * tu.SqFtFactor), 0) AS SoldSqft FROM dbo.LegalLandTransaction t JOIN dbo.LegalAreaUnit tu ON tu.AreaUnitId = t.AreaUnitId
      WHERE t.LandId = @Id AND t.TxnType = N'Sale' AND t.TxnStatus IN (N'Registered', N'Completed') AND t.IsActive = 1;
    SELECT RsKhatianNo + ' / ' + RsDagNo AS Ref FROM dbo.LegalLandRsRecord WHERE LandId = @Id AND IsActive = 1;
    SELECT LrKhatianNo + ' / ' + LrDagNo AS Ref, 'Original' AS Kind FROM dbo.LegalLandLrRecord WHERE LandId = @Id AND IsActive = 1
    UNION ALL SELECT NewLrKhatianNo + ' / ' + NewLrDagNo, 'After mutation' FROM dbo.LegalMutationRecord WHERE LandId = @Id AND IsActive = 1;
    SELECT TOP 1 RegisteredDeedNo, RegistrationDate, ApprovalStatus FROM dbo.LegalRegisteredDeed WHERE LandId = @Id AND IsActive = 1 ORDER BY RegistrationDate DESC;
    SELECT TOP 1 ApplicationStatus, OrderNo FROM dbo.LegalMutation WHERE LandId = @Id AND IsActive = 1 AND Kind = N'Mutation' ORDER BY MutationId DESC;
    SELECT TOP 1 Decision FROM dbo.LegalClearance WHERE LandId = @Id AND IsActive = 1 ORDER BY ClearanceId DESC;
    SELECT TOP 1 SettlementStatus FROM dbo.LegalSettlement WHERE LandId = @Id AND IsActive = 1 ORDER BY SettlementId DESC;`);
  const [land, owners, sold, rs, lr, deed, mutation, clearance, settlement] = r.recordsets;
  if (!land[0]) return null;
  const L = land[0];
  const remainingSqft = L.AreaSqft != null ? Number(L.AreaSqft) - Number(sold[0].SoldSqft) : null;
  return {
    landCode: L.LandCode, landName: L.LandName, mouza: L.MouzaName ? `${L.MouzaName} (J.L. ${L.JLNo ?? "-"})` : null,
    area: L.Area != null ? `${Number(L.Area)} ${L.UnitName ?? ""}`.trim() : null,
    remainingArea: remainingSqft != null ? `${Number(remainingSqft.toFixed(2))} sq ft` : null,
    owners: owners.map((o) => ({ name: o.OwnerName, guardian: o.OwnerGuardian, sharePct: Number(o.SharePct), since: o.ValidFrom, verification: o.VerificationStatus })),
    rsReferences: rs.map((x) => x.Ref), lrReferences: lr.map((x) => `${x.Ref} (${x.Kind})`),
    latestDeed: deed[0] ? { number: deed[0].RegisteredDeedNo, date: deed[0].RegistrationDate, approval: deed[0].ApprovalStatus } : null,
    mutationStatus: mutation[0] ? `${mutation[0].ApplicationStatus}${mutation[0].OrderNo ? ` (order ${mutation[0].OrderNo})` : ""}` : "Not applied",
    legalStatus: clearance[0]?.Decision ?? "No clearance yet",
    settlementStatus: settlement[0]?.SettlementStatus ?? "Not settled",
    workflowStatus: L.IsCancelled ? "Cancelled" : L.IsOnHold ? "On hold" : L.WorkflowStatus,
  };
}

router.get("/:id/register", requirePageRight(LAND_PAGE, "view"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const current = await currentRegister(pool, id);
    if (!current) return res.status(404).json({ error: "Land property not found" });
    const snaps = await pool.request().input("Id", sql.Int, id).query(`
      SELECT TOP 20 s.SnapshotId, s.CreatedAt, s.Remarks, s.SnapshotJson, (SELECT name FROM dbo.users WHERE id = s.CreatedBy) AS CreatedByName
      FROM dbo.LegalLandRegisterSnapshot s WHERE s.LandId = @Id ORDER BY s.SnapshotId DESC`);
    res.json({ current, snapshots: snaps.recordset.map((x) => ({ ...x, SnapshotJson: undefined, snapshot: JSON.parse(x.SnapshotJson) })) });
  } catch (err) {
    console.error("[legal-land] register:", err.message);
    res.status(500).json({ error: "Couldn't load the land register" });
  }
});

// Updating the register keeps a dated snapshot; earlier snapshots stay, so the history remains readable.
router.post("/:id/register/snapshot", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const pool = getPool();
    const current = await currentRegister(pool, id);
    if (!current) return res.status(404).json({ error: "Land property not found" });
    await pool.request().input("Id", sql.Int, id).input("Json", sql.NVarChar(sql.MAX), JSON.stringify(current))
      .input("Remarks", sql.NVarChar(500), text(req.body?.remarks, 500)).input("UserId", sql.Int, req.user?.userId || null)
      .query("INSERT INTO dbo.LegalLandRegisterSnapshot (LandId, SnapshotJson, Remarks, CreatedBy) VALUES (@Id, @Json, @Remarks, @UserId)");
    await writeAudit(pool, req, { action: "Land register updated", entityType: "Land Property", entityId: id, landId: id, newValue: { owners: current.owners.length, mutation: current.mutationStatus } });
    res.status(201).json({ message: "Land register updated" });
  } catch (err) {
    console.error("[legal-land] snapshot:", err.message);
    res.status(500).json({ error: "Couldn't update the land register" });
  }
});

// Cancelling a land's transaction never deletes anything; the pipeline is frozen and the reason is kept.
// DELETE /:id — remove a land and everything recorded on it, in one transaction (all or nothing).
// Needs the delete right on Land Property; the caller confirms by sending the Land ID. The enquiry it was converted
// from goes too; the uploaded files of its documents are removed when nothing else uses them. One audit entry
// (without a land link, since the land is gone) records who deleted which land.
router.delete("/:id", requirePageRight(LAND_PAGE, "delete"), async (req, res) => {
  { const amend = require("../landAmendment"); if (await amend.isLocked(getPool(), idParam(req.params.id))) return res.status(409).json({ error: "A registered land cannot be deleted. Change it through Request amendment (Land & Projects)." }); }
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid land" });
  const pool = getPool();
  try {
    const land = (await pool.request().input("Id", sql.Int, id).query("SELECT LandId, LandCode, LandName, EnquiryId FROM dbo.LegalLand WHERE LandId = @Id")).recordset[0];
    if (!land) return res.status(404).json({ error: "Land not found" });
    if (String(req.body?.confirmCode || "").trim() !== land.LandCode) {
      return res.status(400).json({ error: `Type the Land ID ${land.LandCode} to confirm the delete` });
    }
    const r = await pool.request().input("Id", sql.Int, id).query(`
      SET XACT_ABORT OFF;
      BEGIN TRANSACTION;
      DECLARE @files TABLE (FileId INT);
      IF OBJECT_ID(N'dbo.LegalLandDocumentVersion', N'U') IS NOT NULL
        INSERT INTO @files SELECT v.FileId FROM dbo.LegalLandDocumentVersion v JOIN dbo.LegalLandDocument d ON d.DocumentId = v.DocumentId WHERE d.LandId = @Id;
      -- Child rows that hang off a land's own rows rather than the land itself.
      DELETE v FROM dbo.LegalLandDocumentVersion v JOIN dbo.LegalLandDocument d ON d.DocumentId = v.DocumentId WHERE d.LandId = @Id;
      IF OBJECT_ID(N'dbo.LegalInheritanceHeir', N'U') IS NOT NULL AND COL_LENGTH(N'dbo.LegalInheritanceHeir', N'LandId') IS NULL
        DELETE h FROM dbo.LegalInheritanceHeir h JOIN dbo.LegalInheritance i ON i.InheritanceId = h.InheritanceId WHERE i.LandId = @Id;
      UPDATE dbo.LegalLand SET EnquiryId = NULL WHERE LandId = @Id;

      -- Every other Legal table with a LandId, in repeated passes so children go before parents.
      DECLARE @work TABLE (Name SYSNAME PRIMARY KEY, Done BIT NOT NULL DEFAULT 0);
      INSERT INTO @work (Name)
      SELECT t.name FROM sys.tables t JOIN sys.columns c ON c.object_id = t.object_id AND c.name = N'LandId'
      WHERE t.schema_id = SCHEMA_ID(N'dbo') AND t.name LIKE N'Legal%' AND t.name NOT IN (N'LegalLand', N'LegalLandEnquiry');
      DECLARE @pass INT = 0, @left INT = 1, @name SYSNAME, @sql NVARCHAR(MAX);
      WHILE @pass < 15 AND @left > 0
      BEGIN
        SET @pass += 1;
        DECLARE w CURSOR LOCAL FAST_FORWARD FOR SELECT Name FROM @work WHERE Done = 0 ORDER BY Name;
        OPEN w; FETCH NEXT FROM w INTO @name;
        WHILE @@FETCH_STATUS = 0
        BEGIN
          BEGIN TRY
            SET @sql = N'DELETE FROM dbo.' + QUOTENAME(@name) + N' WHERE LandId = @Id';
            EXEC sp_executesql @sql, N'@Id INT', @Id = @Id;
            UPDATE @work SET Done = 1 WHERE Name = @name;
          END TRY
          BEGIN CATCH
          END CATCH;
          FETCH NEXT FROM w INTO @name;
        END
        CLOSE w; DEALLOCATE w;
        SET @left = (SELECT COUNT(*) FROM @work WHERE Done = 0);
      END

      DECLARE @blocked NVARCHAR(MAX) = (SELECT STRING_AGG(Name, N', ') FROM @work WHERE Done = 0);
      IF @blocked IS NULL
      BEGIN
        BEGIN TRY
          DELETE FROM dbo.LegalLandEnquiry WHERE LandId = @Id;
          DELETE FROM dbo.LegalLand WHERE LandId = @Id;
        END TRY
        BEGIN CATCH
          SET @blocked = ERROR_MESSAGE();
        END CATCH
      END

      IF @blocked IS NOT NULL
      BEGIN
        ROLLBACK TRANSACTION;
        SELECT CAST(0 AS BIT) AS ok, @blocked AS blocked;
      END
      ELSE
      BEGIN
        -- The document files, unless another record still uses one.
        DECLARE @cond NVARCHAR(MAX) = N'';
        SELECT @cond = @cond + N' AND NOT EXISTS (SELECT 1 FROM ' + QUOTENAME(SCHEMA_NAME(t.schema_id)) + N'.' + QUOTENAME(t.name)
                             + N' x WHERE x.' + QUOTENAME(c.name) + N' = f.FileId)'
        FROM sys.foreign_key_columns fkc
        JOIN sys.tables t ON t.object_id = fkc.parent_object_id
        JOIN sys.columns c ON c.object_id = fkc.parent_object_id AND c.column_id = fkc.parent_column_id
        WHERE fkc.referenced_object_id = OBJECT_ID(N'dbo.LegalMasterFile');
        CREATE TABLE #gone (FileId INT); INSERT INTO #gone SELECT DISTINCT FileId FROM @files;
        SET @sql = N'DELETE f FROM dbo.LegalMasterFile f WHERE f.FileId IN (SELECT FileId FROM #gone)' + @cond;
        EXEC sp_executesql @sql;
        DROP TABLE #gone;
        COMMIT TRANSACTION;
        SELECT CAST(1 AS BIT) AS ok, NULL AS blocked;
      END`);
    const out = r.recordsets[r.recordsets.length - 1][0];
    if (!out?.ok) {
      console.error("[legal-land] delete blocked:", out?.blocked);
      return res.status(409).json({ error: `${land.LandCode} could not be deleted — other records still refer to it (${out?.blocked}). Nothing was deleted.` });
    }
    await writeAudit(pool, req, { action: "Land deleted", entityType: "Land Property", entityId: id, landId: null, oldValue: { landCode: land.LandCode, landName: land.LandName } });
    res.json({ message: `${land.LandCode} and all its records were deleted` });
  } catch (err) {
    console.error("[legal-land] delete:", err.message);
    res.status(500).json({ error: "Couldn't delete the land. Nothing was changed." });
  }
});

router.post("/:id/cancel", requirePageRight(LAND_PAGE, "edit"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  if (!(await requireApprove(req, res))) return;
  const reason = text(req.body?.reason, 1000);
  if (!reason || reason.length < 5) return res.status(400).json({ error: "Give the cancellation reason" });
  try {
    const pool = getPool();
    const r = await pool.request().input("Id", sql.Int, id).input("Reason", sql.NVarChar(1000), reason).input("UserId", sql.Int, req.user?.userId || null)
      .query(`UPDATE dbo.LegalLand SET IsCancelled = 1, CancelReason = @Reason, CancelledBy = @UserId, CancelledAt = SYSUTCDATETIME(), UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME()
              OUTPUT INSERTED.LandId WHERE LandId = @Id AND IsCancelled = 0`);
    if (!r.recordset.length) return res.status(409).json({ error: "This land is already cancelled, or does not exist" });
    await writeAudit(pool, req, { action: "Transaction cancelled", entityType: "Land Property", entityId: id, landId: id, remarks: reason });
    res.json({ message: "Cancelled — every record is kept" });
  } catch (err) {
    console.error("[legal-land] cancel:", err.message);
    res.status(500).json({ error: "Couldn't cancel" });
  }
});

// An enquiry's status from its row: Reject / Hold (reason required) or back to Under Review. The reason is
// added to the enquiry's notes with the date; a converted enquiry cannot change.

module.exports = router;
