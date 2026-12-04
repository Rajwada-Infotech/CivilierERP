"use strict";

// Legal module masters: one config entry per master drives the table it reads and writes,
// server-side validation, and the form the Setup page renders (served by GET /api/legal/masters/meta).
//
// Field types: text, textarea, url, int, decimal, date, bit, select (options), ref (another master,
// or "project" / "role" / "user"). `filterBy` on a ref narrows its choices to the chosen parent
// (RS Khatian by Mouza); the server also checks the pair matches. `blankOk` also allows rows whose parent
// is blank (a checklist meant for any deed type). `fill` copies columns of the picked row into empty fields
// of the form ({ FormField: "ColumnOfPickedRow" }): picking an RS plot fills its area and land class.
// `label` on a master is the SQL expression shown wherever another master picks a row from it.
// `file` is an uploaded document (POST /api/legal/masters/files), stored as its LegalMasterFile id.
// `mask: "aadhaar"` keeps the number out of lists and exports (XXXX XXXX 1234); saving the masked value
// back leaves the stored number as it was. `scope` lets several masters share one table, each seeing
// only its own rows (Buyer, Seller, Owner, Customer and Witness are all rows of LegalPerson).
//
// Operational records (Land Management) use the same engine:
//   `auto: "LND"` on a text field generates the next number on add (LND-2026-00001) and is never edited;
//   `parent: "LandId"` lets GET /:master?parent=ID return one land property's rows (its RS / LR records, parties);
//   `derived` keeps an older text column in step with a picked row ({ name: "District", from: "DistrictId", column: "DistrictName" });
//   `noDelete` records are never physically deleted (mark them inactive or cancel them instead);
//   `guard(pool, id, values)` returns an error message to refuse an update (a converted enquiry is read-only);
//   `lookupOnly` masters only feed pickers (no page of their own);
//   `review: { field, by, at, free }` — setting `field` outside `free` (default ["Pending"]) needs the approve
//   right and stamps who / when; `requiredWhen: { field, values }` makes a field required for those values;
//   `afterWrite(pool, req, row, before)` runs after a successful add / update (a clearance putting the land on hold).
//   `where` narrows a master with SQL ({t} = the row's table or alias), e.g. lands already acquired;
//   `system: true` on a field: a workflow status (verification / L1 / L2) — listed, never in the form, never saved from it;
//   `extras: [{ name, label, sql, whatsapp? }]` adds read-only computed columns to the list (alias t is the row); `whatsapp` is
//   SQL for a phone number (users.WhatsAppNo, migration 626) shown as a WhatsApp chat link beside the value;
//   `check(pool, values, id)` returns a message to refuse an add / update on a business rule (id null on add).
// A `label` is evaluated with the master's table aliased as r.
// Decimal fields take `min`, `maxValue` and `signed` (GPS coordinates).


/**
 * The same land entered twice: a plot is the same land when its Mouza and RS Dag (or LR Dag) match — whatever the project.
 * Looks in every land (its main Dag and its RS / LR records) and every open enquiry (not rejected, not converted), in all
 * projects, and returns a message naming the existing one and its project — or null. `self` leaves out the record being
 * saved: { enquiryId } and/or { landId }. Dag fields may hold a list ("433, 434").
 */
// The lists are kept by domain in ./masterConfig/*.js and the shared helpers in ./masterConfig/shared.js (same definitions,
// same order); this file assembles them, then adds the purchase / sale views and the core-ERP pickers.
const { DUPLICATE, dagClash, LAND_CLASSES, SOURCE_METHODS, RECORD_STATUSES, ASSESS_COLS, parcelAssessmentReset, preRegConversionCheck, OWNER_KINDS, FAMILY_RELATIONS, INHERITANCE_FRAMEWORKS, eventLocked, inheritanceLocked, parcelClash, ACTIVE, PAN, EMAIL, PHONE, LAND_DOC, lookup, VERIFICATION, REVIEW, LAND_ID, landChild, postRegAssigned, enquiryOpen, syncEnquiryPlots, MORTGAGE_STATUSES, VERIFICATION_CHECKS, DUE_DILIGENCE_CHECKS, DEED_STATUSES, DRAFT_CHECKS, MUTATION_STATUSES, FINAL_CHECKS, OWNERSHIP_CHECKS, person, finYears } = require("./masterConfig/shared");

const MASTERS = {
  ...require("./masterConfig/landRecords"),
  ...require("./masterConfig/recordsSearch"),
  ...require("./masterConfig/ownership"),
  ...require("./masterConfig/verification"),
  ...require("./masterConfig/purchaseSale"),
  ...require("./masterConfig/deedRegistration"),
  ...require("./masterConfig/mutationClosure"),
  ...require("./masterConfig/locations"),
  ...require("./masterConfig/registration"),
  ...require("./masterConfig/documents"),
  ...require("./masterConfig/workflow"),
  ...require("./masterConfig/lists"),
  ...require("./masterConfig/parties"),
};

// Buying and selling are two views of LegalLandTransaction, kept apart by TxnType:
//   land-purchase — the company acquiring the land (pipeline step 8); sellers are the land's current owners;
//   land-sale     — the company selling an acquired land later (the land's Sales section).
// "land-transaction" stays as the picker over both (payments, agreements, deeds and settlements point at it).
{
  const txn = MASTERS["land-transaction"];
  const base = txn.fields.filter((f) => f.name !== "TxnType");
  MASTERS["land-purchase"] = {
    ...txn, title: "Purchase", scope: { column: "TxnType", value: "Purchase" }, check: undefined,
    desc: "The company acquiring this land. Sellers are the land's current owners; the whole land (all owners' shares) can be bought in one purchase.",
    // The company buys: the buyer is one of our companies; the sellers come from (or are added to) the Seller list.
    fields: base.map((f) => (f.name === "BuyerName" ? { ...f, label: "Buyer (our company)", suggest: "company" }
      : f.name === "SellerNames" ? { ...f, label: "Seller(s) — the land's owners, comma-separated", suggest: "seller", party: "Seller" }
      : f.name === "TxnArea" ? { ...f, label: "Area bought" } : f.name === "TotalValue" ? { ...f, label: "Purchase price (₹)" } : f)),
  };
  MASTERS["land-sale"] = {
    ...txn, title: "Sale", scope: { column: "TxnType", value: "Sale" },
    desc: "The company selling land it owns, in full or in part. The same area cannot be sold twice.",
    // Money received (verified payments against this sale) and what is still due.
    extras: [
      { name: "Received", label: "Received ₹", sql: "ISNULL((SELECT SUM(p.Amount) FROM dbo.LegalPayment p WHERE p.TransactionId = t.TransactionId AND p.IsActive = 1), 0)" },
      { name: "BalanceDue", label: "Balance due ₹", sql: "t.TotalValue - ISNULL((SELECT SUM(p.Amount) FROM dbo.LegalPayment p WHERE p.TransactionId = t.TransactionId AND p.IsActive = 1), 0)" },
    ],
    // Once the sold area (registered / completed sales) covers the whole land, the land is marked disposed;
    // cancelling such a sale puts it back to Owned.
    afterWrite: async (pool, _req, row) => {
      await pool.request().input("Land", row.LandId).query(`
        DECLARE @land FLOAT = (SELECT l.Area * u.SqFtFactor FROM dbo.LegalLand l JOIN dbo.LegalAreaUnit u ON u.AreaUnitId = l.AreaUnitId WHERE l.LandId = @Land);
        DECLARE @sold FLOAT = ISNULL((SELECT SUM(t.TxnArea * u.SqFtFactor) FROM dbo.LegalLandTransaction t JOIN dbo.LegalAreaUnit u ON u.AreaUnitId = t.AreaUnitId
                                      WHERE t.LandId = @Land AND t.TxnType = N'Sale' AND t.IsActive = 1 AND t.TxnStatus IN (N'Registered', N'Completed')), 0);
        IF @land > 0 AND @sold >= @land * 0.999
          UPDATE dbo.LegalLand SET LandStatus = N'Disposed / Transferred' WHERE LandId = @Land AND LandStatus <> N'Disposed / Transferred';
        ELSE
          UPDATE dbo.LegalLand SET LandStatus = N'Owned' WHERE LandId = @Land AND LandStatus = N'Disposed / Transferred';`);
    },
    // Only land the company owns can be sold, and never more than its unsold area.
    check: async (pool, values, id) => {
      const acquired = (await pool.request().input("Land", values.LandId).query(`
        SELECT TOP 1 1 AS ok FROM dbo.LegalLand l WHERE l.LandId = @Land AND (l.EntryType = N'Existing / Backlog'
          OR l.LandStatus IN (N'Owned', N'Active', N'Registered', N'Mutated', N'In Dispute')
          OR EXISTS (SELECT 1 FROM dbo.LegalWorkflowStepState s WHERE s.LandId = l.LandId AND s.StepCode = N'OWNERSHIP_TRANSFER' AND s.Status = N'Completed'))`)).recordset[0];
      if (!acquired) return "This land is not owned by the company yet — set its Land status to Owned (or Registered / Mutated) once the purchase is registered";
      return txn.check(pool, { ...values, TxnType: "Sale" }, id);
    },
    // The company sells: the seller is one of our companies; the buyer comes from (or is added to) the Buyer list.
    fields: base.map((f) => (f.name === "SellerNames" ? { ...f, label: "Seller (our company)", suggest: "company" }
      : f.name === "BuyerName" ? { ...f, label: "Buyer", suggest: "buyer", party: "Buyer", partyId: "BuyerId" }
      : f.name === "TxnArea" ? { ...f, label: "Area sold" } : f.name === "TotalValue" ? { ...f, label: "Sale price (₹)" } : f)),
  };
  txn.lookupOnly = true;

  // Only land the company owns can be sold: acquired through the pipeline (step 23) or already owned (backlog).
  MASTERS["acquired-land"] = {
    ...MASTERS.land, title: "Land the company owns", lookupOnly: true, check: undefined,
    where: "({t}EntryType = N'Existing / Backlog' OR {t}LandStatus IN (N'Owned', N'Active', N'Registered', N'Mutated', N'In Dispute') OR EXISTS (SELECT 1 FROM dbo.LegalWorkflowStepState s WHERE s.LandId = {t}LandId AND s.StepCode = N'OWNERSHIP_TRANSFER' AND s.Status = N'Completed'))",
  };
  MASTERS["land-sale"].fields = MASTERS["land-sale"].fields.map((f) =>
    (f.name === "LandId" ? { ...f, ref: "acquired-land", label: "Land property (owned by the company)" } : f));
}

// Pickers backed by core ERP tables rather than a Legal master.

const EXTERNAL_REFS = {
  project: { sql: "SELECT id AS value, name AS label FROM dbo.enterprise WHERE business_type = 'P' ORDER BY name", exists: "SELECT 1 FROM dbo.enterprise WHERE id = @v AND business_type = 'P'" },
  role: { sql: "SELECT RId AS value, RName AS label FROM dbo.Role ORDER BY RName", exists: "SELECT 1 FROM dbo.Role WHERE RId = @v" },
  user: { sql: "SELECT id AS value, name AS label FROM dbo.users ORDER BY name", exists: "SELECT 1 FROM dbo.users WHERE id = @v" },
  // The ERP's Financial Year master (open years only).
  "fin-year": { sql: "SELECT FId AS value, FName AS label FROM dbo.FinYear WHERE FStatus = 1 ORDER BY FStartDate DESC", exists: "SELECT 1 FROM dbo.FinYear WHERE FId = @v" },
  // Our own companies: the buyer when we buy land, the seller when we sell it.
  company: { sql: "SELECT id AS value, name AS label FROM dbo.enterprise WHERE business_type = 'C' AND (discontinue IS NULL OR discontinue = 0) ORDER BY name", exists: "SELECT 1 FROM dbo.enterprise WHERE id = @v AND business_type = 'C'" },
};

module.exports = { MASTERS, EXTERNAL_REFS, DUE_DILIGENCE_CHECKS, VERIFICATION_CHECKS, FINAL_CHECKS, dagClash, DUPLICATE };
