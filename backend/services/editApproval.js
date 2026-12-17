// What an edit does to a document's approval, in one place. Every approval document's PUT used to write these steps
// out itself (16 routes); they differ only in the document's approval key, how its number is read, and who acts.
//
//   const was = statusFlags(currentStatus);             // before the save
//   ... save the edit (setting Status='Pending' when was.approved, reversing postings etc. stays in the route) ...
//   const r = await afterEditSaved({ ...was, module: "journal-voucher", id, before, actor, req, tag: "journal-voucher",
//     amendment: { refDocType: "journal-voucher", table: "dbo.JournalVoucher", idCol: "JVID", docNo: (s) => s?.JVNo } });
//   if (r.resubmitError) return res.status(207).json({ message: "… could not be re-submitted …", resubmitError: r.resubmitError });
//
// Edited while Approved: the change is logged (before/after) as an amendment. Edited while Pending: earlier
// sign-offs were given to the old figures, so approval restarts from level 1. Edited while Rejected: it goes back
// into the queue on save (transition()'s Pending branch writes a fresh Level=0 marker, which restarts approval at
// level 1 regardless of what was approved before the rejection; see approvalService.js's currentCycleCutoffSql).
const { getPool } = require("../db");
const { transition, restartApprovalCycle } = require("./approvalService");
const { snapshotRow, recordAmendment } = require("./amendmentLog");

/** The status a document had before an edit, as flags. */
function statusFlags(status) {
  return { wasApproved: status === "Approved", wasRejected: status === "Rejected", wasPending: status === "Pending" };
}

/**
 * The approval steps after an edit is saved. Each step logs its own failure and the rest still run; only a failed
 * resubmit is reported back (resubmitError), so the route can answer 207.
 *
 * @param {object} o
 * @param {string} o.module        approvalService key ("journal-voucher", "goods-receipt" …)
 * @param {number|string} o.id
 * @param {boolean} [o.wasApproved] / [o.wasPending] / [o.wasRejected]
 * @param {object|null} [o.before]  snapshotRow of the record before the edit (needed for the amendment)
 * @param {string|null} o.actor     who is recorded on the restart / resubmit (each route keeps its own choice)
 * @param {object} o.req
 * @param {string} o.tag            prefix for logged failures
 * @param {object} [o.amendment]    { refDocType, table, idCol, docNo(snapshot), names?(after, before) -> {projectName, companyName},
 *                                   changedBy? (default the user's email, else name) }
 * @param {boolean} [o.restartOnPending=true]  false where the route restarts the cycle its own way
 * @param {object} [o.pool]
 * @returns {Promise<{ resubmitted: boolean, resubmitError: string|null }>}
 */
async function afterEditSaved(o) {
  const { module, id, req, tag, actor = null } = o;
  const pool = o.pool || getPool();

  if (o.wasApproved && o.before && o.amendment) {
    const a = o.amendment;
    try {
      const after = await snapshotRow(pool, a.table, a.idCol, id);
      const names = a.names ? await a.names(after, o.before) : {};
      await recordAmendment({
        refDocType: a.refDocType,
        refDocId: id,
        refDocNo: a.docNo(after) || a.docNo(o.before),
        projectName: names.projectName ?? null,
        companyName: names.companyName ?? null,
        changedBy: a.changedBy !== undefined ? a.changedBy : req.user?.email || req.user?.name || null,
        before: o.before,
        after,
      });
    } catch (err) {
      console.error(`Amendment log error (${tag}):`, err.message);
    }
  }

  if (o.wasPending && o.restartOnPending !== false) {
    try {
      await restartApprovalCycle(module, id, actor, req.user?.role, null, null, req.user?.userId ?? req.user?.id ?? null);
    } catch (err) {
      console.error(`[${tag}] could not restart approval cycle after pending edit:`, err.message);
    }
  }

  if (o.wasRejected) {
    try {
      await transition(module, id, "Pending", actor, req.user?.role);
      return { resubmitted: true, resubmitError: null };
    } catch (err) {
      console.error(`[${tag}] auto-resubmit after edit failed:`, err.message);
      return { resubmitted: false, resubmitError: err.message };
    }
  }
  return { resubmitted: false, resubmitError: null };
}

module.exports = { statusFlags, afterEditSaved };
