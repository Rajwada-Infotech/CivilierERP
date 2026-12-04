"use strict";

const { getPool, sql } = require("../../../db");
const { requirePageRight } = require("../../../middleware/requirePageRight");
const { writeAudit, nextCodeSql, codePrefix } = require("../legalAudit");
const express = require("express");
const projectGuard = require("../projectGuard");
const { LAND_PAGE, ENQUIRY_PAGE, idParam, text, currentOwners } = require("./shared");

// Purchase and approvals from the current owners, the dossier, enquiry status and conversion.
const router = express.Router();
router.param("id", projectGuard.landParam("auto"));


// Step 8: start the purchase from what the land already holds — sellers = every current owner with their share,
// area = the land's area. One purchase covers the whole land however many owners share the Dag.
router.post("/:id/purchase/from-owners", requirePageRight(LAND_PAGE, "create"), async (req, res) => {
  const id = idParam(req.params.id);
  const buyer = text(req.body?.buyerName, 200);
  const value = Number(req.body?.totalValue);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  if (!buyer) return res.status(400).json({ error: "Enter the buyer (company)" });
  if (!(value > 0)) return res.status(400).json({ error: "Enter the total land value" });
  try {
    const pool = getPool();
    const owners = await currentOwners(pool, id);
    if (!owners.length) return res.status(409).json({ error: "Record the land's current owners first (step 5)" });
    const land = (await pool.request().input("Id", sql.Int, id).query("SELECT Area, AreaUnitId FROM dbo.LegalLand WHERE LandId = @Id")).recordset[0];
    if (!land?.Area || !land.AreaUnitId) return res.status(409).json({ error: "Enter the land's total area and unit first (step 2)" });
    const exists = (await pool.request().input("Id", sql.Int, id).query("SELECT TOP 1 TransactionNo FROM dbo.LegalLandTransaction WHERE LandId = @Id AND IsActive = 1 AND TxnType = N'Purchase' AND TxnStatus <> N'Cancelled'")).recordset[0];
    if (exists) return res.status(409).json({ error: `A purchase (${exists.TransactionNo}) is already recorded for this land` });
    const sellers = owners.map((o) => `${o.OwnerName} (${Number(o.SharePct.toFixed(4))}%)`).join(", ").slice(0, 500);
    const r = await pool.request()
      .input("Prefix", sql.NVarChar(20), codePrefix("TXN")).input("Land", sql.Int, id).input("Buyer", sql.NVarChar(200), buyer)
      .input("BuyerId", sql.Int, idParam(req.body?.buyerId)).input("Sellers", sql.NVarChar(500), sellers)
      .input("Area", sql.Decimal(18, 6), land.Area).input("Unit", sql.Int, land.AreaUnitId).input("Value", sql.Decimal(18, 2), value)
      .input("Rate", sql.Decimal(18, 2), Number(land.Area) ? value / Number(land.Area) : null)
      .input("Advance", sql.Decimal(18, 2), Number(req.body?.advanceAmount) > 0 ? Number(req.body.advanceAmount) : null)
      .input("UserId", sql.Int, req.user?.userId || null)
      .query(`
        INSERT INTO dbo.LegalLandTransaction (TransactionNo, LandId, TxnType, BuyerName, BuyerId, SellerNames, TxnArea, AreaUnitId, RatePerUnit, TotalValue, AdvanceAmount, TxnStatus, CreatedBy)
        OUTPUT INSERTED.TransactionNo AS no
        SELECT ${nextCodeSql("LegalLandTransaction", "TransactionNo", "@Prefix")}, @Land, N'Purchase', @Buyer, @BuyerId, @Sellers, @Area, @Unit, @Rate, @Value, @Advance, N'Draft', @UserId`);
    await writeAudit(pool, req, { action: "Purchase started", entityType: "Land Property", entityId: id, landId: id, newValue: { no: r.recordset[0].no, buyer, sellers, value } });
    res.status(201).json({ message: `Purchase ${r.recordset[0].no}: ${buyer} buys the whole land from ${owners.length} owner(s)` });
  } catch (err) {
    console.error("[legal-land] purchase from owners:", err.message);
    res.status(500).json({ error: "Couldn't start the purchase" });
  }
});

// Step 13: list every current owner (Seller, with share) and the buyer on an agreement, once each.
router.post("/:id/approvals/from-owners", requirePageRight(LAND_PAGE, "create"), async (req, res) => {
  const id = idParam(req.params.id);
  const agreementId = idParam(req.body?.agreementId);
  if (!id || !agreementId) return res.status(400).json({ error: "Choose the agreement" });
  try {
    const pool = getPool();
    const agr = (await pool.request().input("A", sql.Int, agreementId).input("Land", sql.Int, id).query(`
      SELECT a.AgreementId, t.BuyerName, t.BuyerId FROM dbo.LegalAgreement a JOIN dbo.LegalLandTransaction t ON t.TransactionId = a.TransactionId
      WHERE a.AgreementId = @A AND a.LandId = @Land AND a.IsActive = 1`)).recordset[0];
    if (!agr) return res.status(404).json({ error: "Agreement not found on this land" });
    const owners = await currentOwners(pool, id);
    const rows = [...owners.map((o) => ({ name: o.OwnerName, person: o.PersonId, role: owners.length > 1 ? "Co-owner" : "Seller", share: o.SharePct })),
      { name: agr.BuyerName, person: agr.BuyerId, role: "Buyer", share: null }];
    let added = 0;
    for (const x of rows) {
      const r = await pool.request().input("Land", sql.Int, id).input("A", sql.Int, agreementId).input("Name", sql.NVarChar(200), x.name)
        .input("Person", sql.Int, x.person).input("Role", sql.NVarChar(30), x.role).input("Share", sql.Decimal(7, 4), x.share).input("UserId", sql.Int, req.user?.userId || null)
        .query(`
          IF NOT EXISTS (SELECT 1 FROM dbo.LegalPartyApproval WHERE AgreementId = @A AND PartyName = @Name AND IsActive = 1)
            INSERT INTO dbo.LegalPartyApproval (LandId, AgreementId, PartyName, PersonId, PartyRole, OwnershipSharePct, ConsentStatus, IdVerification, CreatedBy)
            OUTPUT INSERTED.ApprovalId VALUES (@Land, @A, @Name, @Person, @Role, @Share, N'Pending', N'Pending', @UserId);`);
      added += r.recordset?.length ? 1 : 0;
    }
    res.json({ message: added ? `${added} part${added > 1 ? "ies" : "y"} added — record each one's consent` : "Every owner and the buyer are already listed" });
  } catch (err) {
    console.error("[legal-land] approvals from owners:", err.message);
    res.status(500).json({ error: "Couldn't add the parties" });
  }
});

// Everything recorded on one land, section by section — for the full-details page and its PDF.
router.get("/:id/dossier", requirePageRight(LAND_PAGE, "view"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  try {
    const r = await getPool().request().input("Id", sql.Int, id).query(`
      SELECT l.LandCode, l.LandName, l.LocationAddress, l.Area, u.UnitName, lt.LandTypeName, l.LandStatus, l.WorkflowStatus, l.IsOnHold, l.IsCancelled,
             d.DistrictName, sd.SubDivisionName, b.BlockName, v.VillageName, ps.StationName, mu.BodyName AS Municipality, m.MouzaName, m.JLNo,
             l.NorthBoundary, l.SouthBoundary, l.EastBoundary, l.WestBoundary, l.GpsLatitude, l.GpsLongitude, e.EnquiryNo, e.EnquiryId, l.CreatedAt,
             l.EntryType, l.PossessionStatus, l.AcquisitionDate, l.AcquisitionDateApprox, l.RsDagNo, l.LrDagNo, l.RsKhatianNo, l.LrKhatianNo
        FROM dbo.LegalLand l
        LEFT JOIN dbo.LegalAreaUnit u ON u.AreaUnitId = l.AreaUnitId LEFT JOIN dbo.LegalLandType lt ON lt.LandTypeId = l.LandTypeId
        LEFT JOIN dbo.LegalDistrict d ON d.DistrictId = l.DistrictId LEFT JOIN dbo.LegalSubDivision sd ON sd.SubDivisionId = l.SubDivisionId
        LEFT JOIN dbo.LegalBlock b ON b.BlockId = l.BlockId LEFT JOIN dbo.LegalVillage v ON v.VillageId = l.VillageId
        LEFT JOIN dbo.LegalPoliceStation ps ON ps.PoliceStationId = l.PoliceStationId LEFT JOIN dbo.LegalMunicipality mu ON mu.MunicipalityId = l.MunicipalityId
        LEFT JOIN dbo.LegalMouza m ON m.MouzaId = l.MouzaId LEFT JOIN dbo.LegalLandEnquiry e ON e.EnquiryId = l.EnquiryId
        WHERE l.LandId = @Id;
      SELECT OwnerName, OwnerGuardian, CAST(SharePct AS FLOAT) AS SharePct, ValidFrom, ValidTo, VerificationStatus FROM dbo.LegalOwnershipRecord WHERE LandId = @Id AND IsActive = 1 ORDER BY ValidFrom, RecordId;
      SELECT e.EventDate, t.Name AS TransferType, e.PreviousOwnerName, e.NewOwnerName, CAST(e.TransferSharePct AS FLOAT) AS SharePct, ISNULL(e.DocumentNo, e.DeedNo) AS DocumentNo, e.DocFileId, f.FileName AS DocFileName, e.VerificationStatus
        FROM dbo.LegalOwnershipEvent e LEFT JOIN dbo.LegalMasterFile f ON f.FileId = e.DocFileId LEFT JOIN dbo.LegalLookupValue t ON t.LookupId = e.TransferTypeId WHERE e.LandId = @Id AND e.IsActive = 1 ORDER BY e.EventDate, e.EventId;
      SELECT 'RS' AS Kind, RsKhatianNo AS Khatian, RsDagNo AS Dag, RecordedHolder, CAST(Area AS FLOAT) AS Area, Share, VerificationStatus, DocFileId,
             (SELECT FileName FROM dbo.LegalMasterFile WHERE FileId = DocFileId) AS DocFileName FROM dbo.LegalLandRsRecord WHERE LandId = @Id AND IsActive = 1
      UNION ALL SELECT 'LR', LrKhatianNo, LrDagNo, RecordedHolder, CAST(Area AS FLOAT), Share, VerificationStatus, DocFileId,
             (SELECT FileName FROM dbo.LegalMasterFile WHERE FileId = DocFileId) FROM dbo.LegalLandLrRecord WHERE LandId = @Id AND IsActive = 1
      UNION ALL SELECT 'LR (after mutation)', NewLrKhatianNo, NewLrDagNo, RecordedHolder, CAST(UpdatedArea AS FLOAT), CAST(CAST(NewSharePct AS DECIMAL(7,2)) AS NVARCHAR(20)) + '%', VerificationStatus, RorFileId,
             (SELECT FileName FROM dbo.LegalMasterFile WHERE FileId = RorFileId) FROM dbo.LegalMutationRecord WHERE LandId = @Id AND IsActive = 1;
      SELECT d.DocumentCode, d.Title, t.DocTypeName, d.DocumentNo, d.CurrentVersionNo, v.ReviewStatus, v.FileId AS DocFileId,
             (SELECT FileName FROM dbo.LegalMasterFile WHERE FileId = v.FileId) AS DocFileName FROM dbo.LegalLandDocument d
        JOIN dbo.LegalDocumentType t ON t.DocTypeId = d.DocTypeId JOIN dbo.LegalLandDocumentVersion v ON v.DocumentId = d.DocumentId AND v.VersionNo = d.CurrentVersionNo
        WHERE d.LandId = @Id AND d.IsActive = 1 ORDER BY d.DocumentCode;
      SELECT 'Court case' AS Kind, CaseNumber + ' — ' + CourtName AS Detail, (SELECT Name FROM dbo.LegalLookupValue WHERE LookupId = LegalStatusId) AS Status FROM dbo.LegalCase WHERE LandId = @Id AND IsActive = 1
      UNION ALL SELECT 'Mortgage', LenderName, MortgageStatus FROM dbo.LegalMortgage WHERE LandId = @Id AND IsActive = 1
      UNION ALL SELECT 'Search: ' + CheckType, ISNULL(SearchSource, ''), Result FROM dbo.LegalVerificationCheck WHERE LandId = @Id AND IsActive = 1
      UNION ALL SELECT 'Legal opinion', OpinionNo + ' — ' + FinalOpinion, OpinionStatus FROM dbo.LegalOpinion WHERE LandId = @Id AND IsActive = 1
      UNION ALL SELECT 'Legal clearance', ClearanceNo, Decision FROM dbo.LegalClearance WHERE LandId = @Id AND IsActive = 1;
      SELECT t.TransactionNo, t.TxnType, t.BuyerName, t.SellerNames, CAST(t.TxnArea AS FLOAT) AS Area, au.UnitName, t.TotalValue, t.TxnStatus,
             ISNULL((SELECT SUM(Amount) FROM dbo.LegalPayment p WHERE p.TransactionId = t.TransactionId AND p.IsActive = 1), 0) AS Paid
        FROM dbo.LegalLandTransaction t LEFT JOIN dbo.LegalAreaUnit au ON au.AreaUnitId = t.AreaUnitId WHERE t.LandId = @Id AND t.IsActive = 1 ORDER BY t.TransactionId;
      SELECT d.DeedCode, dt.DeedTypeName, d.ConsiderationAmount, o.OfficeName, d.RegistrationStatus, d.RegisteredDeedNo,
             (SELECT TOP 1 RegistrationDate FROM dbo.LegalRegisteredDeed r WHERE r.DeedId = d.DeedId AND r.IsActive = 1) AS RegistrationDate
        FROM dbo.LegalLandDeed d LEFT JOIN dbo.LegalDeedType dt ON dt.DeedTypeId = d.DeedTypeId LEFT JOIN dbo.LegalRegistrationOffice o ON o.OfficeId = d.RegistrationOfficeId
        WHERE d.LandId = @Id AND d.IsActive = 1;
      SELECT ApplicationNo, OfficeName, ApplicationStatus, OrderNo, OrderDate FROM dbo.LegalMutation WHERE LandId = @Id AND IsActive = 1 AND Kind = N'Mutation';
      SELECT s.StepNo, s.StepCode, s.StepName, ISNULL(st.Status, N'Not Started') AS Status, st.UpdatedAt,
             (SELECT name FROM dbo.users WHERE id = st.UpdatedBy) AS UpdatedByName
        FROM dbo.LegalWorkflowStep s LEFT JOIN dbo.LegalWorkflowStepState st ON st.StepCode = s.StepCode AND st.LandId = @Id
        WHERE s.IsActive = 1 ORDER BY s.StepNo;
      SELECT RecordType, CaseNumber, CourtAuthority, FilingDate, OrderDate, RecordStatus, DocFileId, VerificationStatus,
             (SELECT FileName FROM dbo.LegalMasterFile WHERE FileId = DocFileId) AS DocFileName FROM dbo.LegalLandLegalRecord WHERE LandId = @Id AND IsActive = 1 ORDER BY FilingDate, LegalRecordId;
      SELECT LenderName, ISNULL(LoanType, (SELECT Name FROM dbo.LegalLookupValue WHERE LookupId = MortgageTypeId)) AS LoanType, LoanAmount, OutstandingAmount, LoanStartDate,
             LoanClosureDate, ISNULL(LoanStatus, MortgageStatus) AS LoanStatus, MortgageDeedNo, VerificationStatus FROM dbo.LegalMortgage WHERE LandId = @Id AND IsActive = 1 ORDER BY LoanStartDate, MortgageId;
      SELECT p.PaymentDate, (SELECT Name FROM dbo.LegalLookupValue WHERE LookupId = p.TxnTypeId) AS TxnType, p.Amount, p.Payer, p.Payee,
             (SELECT Name FROM dbo.LegalLookupValue WHERE LookupId = p.PaymentModeId) AS PaymentMode, ISNULL(p.TransactionRef, p.BankRef) AS Ref, p.ReceiptNo, p.ReceiptFileId AS DocFileId,
             (SELECT FileName FROM dbo.LegalMasterFile WHERE FileId = p.ReceiptFileId) AS DocFileName, p.VerificationStatus
        FROM dbo.LegalPayment p WHERE p.LandId = @Id AND p.IsActive = 1 ORDER BY p.PaymentDate, p.PaymentId;
      SELECT TaxYear, PaymentDate, Amount, ReceiptNo, RelatedOwner, ReceiptFileId AS DocFileId,
             (SELECT FileName FROM dbo.LegalMasterFile WHERE FileId = ReceiptFileId) AS DocFileName, VerificationStatus FROM dbo.LegalLandTax WHERE LandId = @Id AND IsActive = 1 ORDER BY TaxYear;
      SELECT ValuationDate, EstimatedMarketValue, GovernmentValuation, ValuationSource, Surveyor, SurveyDate, ValuationFileId AS DocFileId,
             (SELECT FileName FROM dbo.LegalMasterFile WHERE FileId = ValuationFileId) AS DocFileName, VerificationStatus FROM dbo.LegalValuation WHERE LandId = @Id AND IsActive = 1 ORDER BY ValuationDate;`);
    const [land, owners, chain, records, documents, legal, transactions, deeds, mutations, steps, legalRecords, loans, payments, taxes, valuations] = r.recordsets;
    if (!land[0]) return res.status(404).json({ error: "Land property not found" });
    res.json({ land: land[0], owners, chain, records, documents, legal, transactions, deeds, mutations, steps, legalRecords, loans, payments, taxes, valuations });
  } catch (err) {
    console.error("[legal-land] dossier:", err.message);
    res.status(500).json({ error: "Couldn't load the land details" });
  }
});

router.post("/enquiries/:id/status", requirePageRight(ENQUIRY_PAGE, "edit"), async (req, res) => {
  const id = idParam(req.params.id);
  const status = req.body?.status;
  const reason = text(req.body?.reason, 500);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  if (!["Rejected", "On Hold", "Under Review"].includes(status)) return res.status(400).json({ error: "Status must be Rejected, On Hold or Under Review" });
  if (status !== "Under Review" && !reason) return res.status(400).json({ error: "Give the reason" });
  try {
    const pool = getPool();
    const r = await pool.request().input("Id", sql.Int, id).input("Status", sql.NVarChar(40), status).input("UserId", sql.Int, req.user?.userId || null)
      .input("Reason", sql.NVarChar(500), status === "Under Review" ? null : reason)
      .input("Note", sql.NVarChar(600), `[${new Date().toISOString().slice(0, 10)}] ${status}${reason ? `: ${reason}` : ""}`)
      .query(`
        UPDATE dbo.LegalLandEnquiry
        SET EnquiryStatus = @Status,
            InitialNotes = LEFT(ISNULL(InitialNotes + CHAR(10), N'') + @Note, 2000),
            StatusReason = @Reason,
            UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME()
        OUTPUT DELETED.EnquiryStatus AS prev, INSERTED.EnquiryNo AS no
        WHERE EnquiryId = @Id AND EnquiryStatus <> N'Converted to Land Record'`);
    if (!r.recordset.length) return res.status(409).json({ error: "This enquiry is already converted, or does not exist" });
    await writeAudit(pool, req, { action: "Enquiry status changed", entityType: "Land Enquiry", entityId: id, oldValue: { status: r.recordset[0].prev }, newValue: { status }, remarks: reason });
    res.json({ message: `${r.recordset[0].no}: ${status}` });
  } catch (err) {
    console.error("[legal-land] enquiry status:", err.message);
    res.status(500).json({ error: "Couldn't change the status" });
  }
});

router.post("/enquiries/:id/convert", requirePageRight(LAND_PAGE, "create"), requirePageRight(ENQUIRY_PAGE, "edit"), async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(400).json({ error: "Invalid id" });
  const tx = new sql.Transaction(getPool());
  try {
    await tx.begin();
    const e = (await tx.request().input("Id", sql.Int, id).query(
      "SELECT * FROM dbo.LegalLandEnquiry WITH (UPDLOCK, ROWLOCK) WHERE EnquiryId = @Id",
    )).recordset[0];
    const refuse = async (status, msg) => { await tx.rollback(); return res.status(status).json({ error: msg }); };
    if (!e) return refuse(404, "Enquiry not found");
    if (e.LandId || e.EnquiryStatus === "Converted to Land Record") return refuse(409, "This enquiry is already converted");
    if (e.EnquiryStatus === "Rejected" || e.EnquiryStatus === "On Hold") return refuse(409, `This enquiry is ${e.EnquiryStatus.toLowerCase()}; resume it before converting.`);
    // Deed Registry Search comes first: every registration office's search must be complete.
    if ((await tx.request().query("SELECT OBJECT_ID('dbo.LegalEnquiryOfficeSearch','U') AS t")).recordset[0].t) {
      const open = (await tx.request().input("Id", sql.Int, id).query(
        "SELECT STRING_AGG(OfficeType, ', ') AS t FROM dbo.LegalEnquiryOfficeSearch WHERE EnquiryId = @Id AND Status = N'Pending' AND Mandatory = 1")).recordset[0].t;
      if (open) return refuse(409, `Finish the Land Records Search first — mandatory searches still open: ${open}.`);
      // No timeline at all = no office type set up for the enquiry's state: the search cannot be skipped that way.
      const n = (await tx.request().input("Id", sql.Int, id).query("SELECT COUNT(*) AS n FROM dbo.LegalEnquiryOfficeSearch WHERE EnquiryId = @Id")).recordset[0].n;
      if (!n) return refuse(409, "No registration office type is set up for this enquiry's state (Setup → Registration Office Types), so its Deed Registry Search cannot be done yet.");
    }
    // Land Records Search review: open discrepancies / exceptions need a legal review recommending to proceed.
    const gate = await require("../landRecordsReview").gateError(tx, id);
    if (gate) return refuse(409, gate);

    // Land ID = <address prefix>/<running no>/<financial year>, e.g. KOL/00001/2026-27. The prefix is the land's
    // district code (Setup → District), else the first letters of the district name; the number runs per prefix and year.
    // The year is the enquiry's (set when it was saved); older enquiries without one use the current year.
    const pre = (await tx.request().input("D", sql.Int, e.DistrictId).query(
      "SELECT COALESCE(NULLIF(LTRIM(RTRIM(DistrictCode)), N''), LEFT(DistrictName, 3)) AS prefix FROM dbo.LegalDistrict WHERE DistrictId = @D")).recordset[0];
    const clean = (v) => String(v || "").toUpperCase().replace(/[^A-Z0-9-]/g, "");
    const addrPrefix = clean(pre?.prefix).slice(0, 10) || "LND";
    const now = new Date(); const fyStart = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
    const fy = clean(e.FinYear).slice(0, 12) || `${fyStart}-${String(fyStart + 1).slice(2)}`;

    const ins = await tx.request()
      .input("Prefix", sql.NVarChar(20), `${addrPrefix}/`).input("Fy", sql.NVarChar(20), `/${fy}`)
      .input("Name", sql.NVarChar(200), text(req.body?.landName, 200) || e.LandLocation.slice(0, 200))
      .input("DistrictId", sql.Int, e.DistrictId).input("MouzaId", sql.Int, e.MouzaId)
      .input("Area", sql.Decimal(18, 6), e.ApproxArea).input("AreaUnitId", sql.Int, e.AreaUnitId)
      .input("Address", sql.NVarChar(1000), e.LandLocation).input("EnquiryId", sql.Int, id)
      .input("Lat", sql.Decimal(10, 7), e.GpsLatitude ?? null).input("Lng", sql.Decimal(10, 7), e.GpsLongitude ?? null)
      .input("UserId", sql.Int, req.user?.userId || null)
      // The project comes from the enquiry (enquiries are raised under a project).
      .input("ProjectId", sql.Int, e.ProjectId ?? null)
      .query(`
        INSERT INTO dbo.LegalLand (LandCode, LandName, DistrictId, MouzaId, Area, AreaUnitId, LocationAddress, GpsLatitude, GpsLongitude, EnquiryId, LandStatus, IsOnHold, IsActive, CreatedBy, CreatedAt,
                                     EntryType, VerificationStatus, L1Status, L2Status, WorkflowStatus, ProjectId)
        OUTPUT INSERTED.LandId AS id, INSERTED.LandCode AS code
        SELECT @Prefix + RIGHT('00000' + CAST(ISNULL((
                 SELECT MAX(TRY_CAST(SUBSTRING(LandCode, LEN(@Prefix) + 1, LEN(LandCode) - LEN(@Prefix) - LEN(@Fy)) AS INT))
                 FROM dbo.LegalLand WITH (UPDLOCK, HOLDLOCK) WHERE LandCode LIKE @Prefix + '%' AND RIGHT(LandCode, LEN(@Fy)) = @Fy), 0) + 1 AS VARCHAR(10)), 5) + @Fy, @Name, @DistrictId, @MouzaId, @Area, @AreaUnitId, @Address, @Lat, @Lng, @EnquiryId, N'Identified', 0, 1, @UserId, SYSUTCDATETIME(),
               N'New Acquisition', N'Draft', N'Pending', N'Pending', N'Draft (Verification Pending)', @ProjectId`);
    const land = ins.recordset[0];
    // The enquiry's RS / LR records become the land's (migration 661).
    if ((await tx.request().query("SELECT OBJECT_ID('dbo.LegalEnquiryRsRecord','U') AS t")).recordset[0].t) {
      await tx.request().input("Id", sql.Int, id).input("LandId", sql.Int, land.id).input("MouzaId", sql.Int, e.MouzaId).input("UserId", sql.Int, req.user?.userId || null).query(`
        INSERT INTO dbo.LegalLandRsRecord (LandId, MouzaId, RsKhatianNo, RsDagNo, RecordedHolder, Area, AreaUnitId, Share, Remarks, IsActive, CreatedBy, ParcelId)
        SELECT @LandId, ISNULL(r.MouzaId, @MouzaId), r.RsKhatianNo, r.RsDagNo, r.RecordedHolder, r.Area, r.AreaUnitId, r.Share, r.Remarks, 1, @UserId, r.ParcelId
        FROM dbo.LegalEnquiryRsRecord r WHERE r.EnquiryId = @Id AND r.IsActive = 1;
        INSERT INTO dbo.LegalLandLrRecord (LandId, MouzaId, LrKhatianNo, LrDagNo, RecordedHolder, Area, AreaUnitId, Share, Remarks, IsActive, CreatedBy, ParcelId)
        SELECT @LandId, ISNULL(r.MouzaId, @MouzaId), r.LrKhatianNo, r.LrDagNo, r.RecordedHolder, r.Area, r.AreaUnitId, r.Share, r.Remarks, 1, @UserId, r.ParcelId
        FROM dbo.LegalEnquiryLrRecord r WHERE r.EnquiryId = @Id AND r.IsActive = 1;
        UPDATE dbo.LegalLand SET RsDagNo = LEFT((SELECT TOP 1 RsDagNo FROM dbo.LegalEnquiryRsRecord WHERE EnquiryId = @Id AND IsActive = 1 ORDER BY RsRecordId), 30),
          RsKhatianNo = LEFT((SELECT TOP 1 RsKhatianNo FROM dbo.LegalEnquiryRsRecord WHERE EnquiryId = @Id AND IsActive = 1 ORDER BY RsRecordId), 30),
          LrDagNo = LEFT((SELECT TOP 1 LrDagNo FROM dbo.LegalEnquiryLrRecord WHERE EnquiryId = @Id AND IsActive = 1 ORDER BY LrRecordId), 30),
          LrKhatianNo = LEFT((SELECT TOP 1 LrKhatianNo FROM dbo.LegalEnquiryLrRecord WHERE EnquiryId = @Id AND IsActive = 1 ORDER BY LrRecordId), 30)
        WHERE LandId = @LandId;`);
    }
    await tx.request().input("Id", sql.Int, id).input("LandId", sql.Int, land.id).input("UserId", sql.Int, req.user?.userId || null)
      .query(`UPDATE dbo.LegalLandEnquiry SET EnquiryStatus = N'Converted to Land Record', LandId = @LandId, UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME() WHERE EnquiryId = @Id;
        -- One source of truth: the enquiry's parcels, possession and alternative history become the land's (same rows).
        IF OBJECT_ID('dbo.LegalLandParcel', 'U') IS NOT NULL UPDATE dbo.LegalLandParcel SET LandId = @LandId, UpdatedBy = @UserId, UpdatedAt = SYSUTCDATETIME() WHERE EnquiryId = @Id AND IsActive = 1;
        IF COL_LENGTH('dbo.LegalLandPossession', 'LandId') IS NOT NULL UPDATE dbo.LegalLandPossession SET LandId = @LandId WHERE EnquiryId = @Id;
        IF COL_LENGTH('dbo.LegalLandAltHistory', 'LandId') IS NOT NULL UPDATE dbo.LegalLandAltHistory SET LandId = @LandId WHERE EnquiryId = @Id;`);
    // The Land Records Search is frozen as it stood at conversion (JSON + hash); the enquiry's records are read-only from now.
    await require("../landRecordsReview").snapshot(tx, id, land.id, req.user?.userId);
    await writeAudit(tx, req, { action: "Land created", entityType: "Land Property", entityId: land.id, landId: land.id, newValue: { landCode: land.code, fromEnquiry: e.EnquiryNo } });
    await writeAudit(tx, req, { action: "Enquiry converted", entityType: "Land Enquiry", entityId: id, landId: land.id, oldValue: { status: e.EnquiryStatus }, newValue: { status: "Converted to Land Record", landCode: land.code } });
    await tx.commit();
    res.status(201).json({ landId: land.id, landCode: land.code, message: `Land ${land.code} created from enquiry ${e.EnquiryNo}` });
  } catch (err) {
    try { await tx.rollback(); } catch { /* already rolled back */ }
    console.error("[legal-land] convert:", err.message);
    res.status(500).json({ error: "Couldn't convert the enquiry. Please try again." });
  }
});


module.exports = router;
