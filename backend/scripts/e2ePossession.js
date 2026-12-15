// End-to-end test of Possession & Handover: the full under-construction track on BKG-2026-00125, then a parking-only
// sale and a plot sale taken from application, through the money and the agreement, to handover, through scripts/e2eHarness.js (real
// routes, real SQL, the DEVELOPMENT database, one transaction rolled back at the end).
//   node scripts/e2ePossession.js
const { openHarness } = require("./e2eHarness");

const BOOKING = 205; // BKG-2026-00125
const COUNT = `SELECT (SELECT COUNT(*) FROM dbo.CrmPrePossession) P, (SELECT COUNT(*) FROM dbo.CrmPossessionNotice) N, (SELECT COUNT(*) FROM dbo.CrmHandover) H,
  (SELECT COUNT(*) FROM dbo.CrmOccupancyCertificate) C, (SELECT COUNT(*) FROM dbo.CrmSnagItem) S, (SELECT COUNT(*) FROM dbo.CrmBookingDocument) D,
  (SELECT COUNT(*) FROM dbo.CrmApplication) AP, (SELECT COUNT(*) FROM dbo.CrmBooking) B, (SELECT COUNT(*) FROM dbo.ReceivedPayment) RP,
  (SELECT COUNT(*) FROM dbo.GeneralLedgerEntry) GL, (SELECT COUNT(*) FROM dbo.CrmAgreement) AG,
  (SELECT Status FROM dbo.CrmAgreement WHERE BookingId = ${BOOKING} AND Status <> 'Cancelled') A`;

(async () => {
  const h = await openHarness({
    mounts: { "/c": "crmPrePossession", "/n": "crmPossessionNotice", "/h": "crmHandover", "/oc": "crmOcCc", "/ag": "crmAgreements", "/d": "crmBookingDocuments", "/p": "crmPortal",
      "/app": "crmApplications", "/b": "crmBookings", "/pk": "crmParking", "/pay": "crmPayments", "/rp": "receivedPayment", "/w": "crmWelcomeCalls",
      "/aqp": "crmAfsQueryPayment", "/areg": "crmAfsRegistry", "/m": "crmMutation", "/sd": "crmSalesDeed", "/lm": "crmLegalMilestones" },
    count: COUNT,
  });
  const { base, call, q, request, check, expectCall, section } = h;
  const row = async (id = BOOKING) => (await call("GET", `/c/board?page=1&pageSize=1&bookingId=${id}`)).json.rows[0];

  try {
    const user = (await q("SELECT TOP 1 id FROM dbo.Users WHERE id IS NOT NULL ORDER BY id"))[0].id;
    const admin = (await q("SELECT TOP 1 RId FROM dbo.Role WHERE LOWER(RName) = 'super_admin'"))[0].RId;
    h.setActor({ userId: user, id: user, roleId: admin });
    const b = (await q(`SELECT b.ApplicationId, b.ProjectId, a.CustomerId FROM dbo.CrmBooking b JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId WHERE b.Id = ${BOOKING}`))[0];
    const pu = (await q("SELECT TOP 1 Id FROM dbo.CrmCustomerPortalUser WHERE IsActive = 1 AND ISNULL(MustChangePassword, 0) = 0 ORDER BY Id"))[0];
    const stranger = (await q(`SELECT TOP 1 Id FROM dbo.CrmCustomer WHERE Id <> ${b.CustomerId} ORDER BY Id`))[0];
    h.setPortal({ portalUserId: pu.Id, customerId: b.CustomerId });
    const P = `applicationId=${b.ApplicationId}`;
    const asStranger = async (fn) => { h.setPortal({ portalUserId: pu.Id, customerId: stranger.Id }); try { return await fn(); } finally { h.setPortal({ portalUserId: pu.Id, customerId: b.CustomerId }); } };

    // Start state, whatever dev data says now: agreement signed, not yet registered.
    await q(`UPDATE dbo.CrmAgreement SET Status = 'Executed' WHERE BookingId = ${BOOKING} AND Status = 'Registered'`);

    section("Board: what each kind of booking shows");
    const PENDING = (await q("SELECT TOP 1 Id FROM dbo.CrmBooking WHERE Status = 'Pending' AND IsActive = 1 ORDER BY Id DESC"))[0].Id;
    const NO_AGREEMENT = (await q(`SELECT TOP 1 Id FROM dbo.CrmBooking b WHERE Status = 'Approved' AND IsActive = 1 AND UnitId IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM dbo.CrmAgreement a WHERE a.BookingId = b.Id) ORDER BY Id DESC`))[0].Id;
    const pending = await row(PENDING);
    check("Pending booking is Not Ready", pending.Stage === "NotReady", pending.Stage);
    check("Pending booking reports its status and approval stage", pending.BookingStatus === "Pending" && !!pending.WorkflowStage, JSON.stringify(pending.WorkflowStage));
    check("Pending booking has no agreement to open", pending.AgreementId == null);
    const noAg = await row(NO_AGREEMENT);
    check("Approved booking with no agreement reports what blocks it", Array.isArray(noAg.AgreementBlocks), JSON.stringify(noAg.AgreementBlocks));
    let r0 = await row();
    check("Executed agreement is found, so Create is never offered", !!r0.AgreementId && r0.Gate0_AgreementExecuted === 1);
    expectCall("Unknown sort is ignored safely", await call("GET", "/c/board?page=1&pageSize=5&sortKey=constructor"), 200);
    expectCall("Filter by a stage", await call("GET", "/c/board?page=1&pageSize=5&status=NotReady"), 200);
    expectCall("Search", await call("GET", "/c/board?page=1&pageSize=5&search=BKG-2026-00133"), 200);

    section("Agreement: duplicates and eligibility");
    expectCall("Second agreement on a booking that has one is refused", await call("POST", "/ag", { BookingId: BOOKING }), 409);
    const dup = await call("POST", "/ag", { BookingId: PENDING });
    check("Agreement on an unapproved booking is refused", dup.status >= 400 && dup.status < 500, `got ${dup.status} ${dup.json?.error}`);

    section("Order: nothing can jump ahead");
    expectCall("Checklist before the agreement is registered", await call("POST", "/c", { BookingId: BOOKING }), 400, "regist");
    expectCall("Notice before any checklist", await call("POST", "/n", { BookingId: BOOKING, OfferedDate: "2026-11-10", ResponseDeadline: "2026-11-25", DeliveryMode: "Portal" }), 400);
    expectCall("Handover before any notice", await call("POST", "/h", { BookingId: BOOKING }), 400);
    expectCall("Cancelled booking cannot start a checklist", await call("POST", "/c", { BookingId: 212 }), 400);

    await request().query(`UPDATE dbo.CrmAgreement SET Status = 'Registered' WHERE BookingId = ${BOOKING} AND Status <> 'Cancelled'`);
    expectCall("Checklist without a certificate", await call("POST", "/c", { BookingId: BOOKING }), 400, "certificate");
    r0 = await row();
    check("Registered but uncertified stays Not Ready", r0.Stage === "NotReady" && r0.Gate2_OcCcReceived === 0, r0.Stage);

    section("Certificate");
    const applied = (await q(`SELECT TOP 1 Id, CertType FROM dbo.CrmOccupancyCertificate WHERE ProjectId = ${b.ProjectId} AND Status = 'Applied' AND BlockId IS NULL`))[0];
    check("The project has an application filed", !!applied);
    expectCall("Filing the same certificate type again is a duplicate", await call("POST", "/oc", { ProjectId: b.ProjectId, CertType: applied.CertType, Status: "Applied" }), 409);
    expectCall("Mark as Issued", await call("PUT", `/oc/${applied.Id}`, { Status: "Received", ReceivedDate: "2026-11-01", CertificateNo: "E2E-1", IssuedBy: "E2E Authority" }), 200);
    r0 = await row();
    check("Certified and registered moves to Checklist", r0.Stage === "Checklist" && r0.Gate2_OcCcReceived === 1, `${r0.Stage} ${r0.Gate2_OcCcReceived}`);

    section("Checklist");
    expectCall("Start the checklist", await call("POST", "/c", { BookingId: BOOKING, ScheduledInspectionDate: "2026-11-05" }), 201);
    expectCall("Second checklist is a duplicate", await call("POST", "/c", { BookingId: BOOKING }), 409);
    r0 = await row();
    const chk = r0.CheckId;
    expectCall("Notice while checklist is not Ready", await call("POST", "/n", { BookingId: BOOKING, OfferedDate: "2026-11-10", ResponseDeadline: "2026-11-25", DeliveryMode: "Portal" }), 400);
    for (const k of ["DocumentationCheck", "QualityInspectionCheck"]) expectCall(`Tick ${k}`, await call("PUT", `/c/${chk}`, { [k]: true }), 200);
    check("Two of three ticks: still In Progress", (await row()).CheckStatus === "InProgress");
    const last = await call("PUT", `/c/${chk}`, { UtilityReadinessCheck: true });
    check("Last tick with dues cleared: Ready", last.json?.status === "Ready", JSON.stringify(last.json));
    expectCall("Inspection date saves", await call("PUT", `/c/${chk}`, { ScheduledInspectionDate: "2026-11-06" }), 200);
    check("The date is stored", String((await call("GET", `/c/${chk}`)).json.ScheduledInspectionDate).startsWith("2026-11-06"));
    expectCall("Notes save", await call("PUT", `/c/${chk}`, { Notes: "E2E note" }), 200);
    expectCall("A dues tick cannot be forged", await call("PUT", `/c/${chk}`, { DuesClearedCheck: true }), 200);
    check("Still driven by real money", (await row()).FullyFunded === 1);

    section("Dues reopening after Ready");
    const m = (await q(`SELECT TOP 1 Id, AmountPaid, Status FROM dbo.CrmPaymentMilestone WHERE BookingId = ${BOOKING} AND AmountPaid > 1000 ORDER BY MilestoneNo DESC`))[0];
    const collected = Number((await row()).Collected), required = Number((await row()).RequiredAmount);
    const cut = Math.round(collected - required + 1000);
    await request().query(`UPDATE dbo.CrmPaymentMilestone SET AmountPaid = AmountPaid - ${cut}, Status = 'Pending' WHERE Id = ${m.Id}`);
    r0 = await row();
    check("Short by Rs 1,000 shows the balance", Math.abs(Number(r0.Balance) - 1000) < 1 && r0.FullyFunded === 0, `${r0.Balance} ${r0.FullyFunded}`);
    expectCall("Notice refused while dues are open", await call("POST", "/n", { BookingId: BOOKING, OfferedDate: "2026-11-10", ResponseDeadline: "2026-11-25", DeliveryMode: "Portal" }), 400);
    check("Checklist fell back from Ready", (await row()).CheckStatus !== "Ready", (await row()).CheckStatus);
    await request().query(`UPDATE dbo.CrmPaymentMilestone SET AmountPaid = AmountPaid + ${cut}, Status = '${m.Status}' WHERE Id = ${m.Id}`);
    await call("PUT", `/c/${chk}`, { Notes: "E2E note 2" });
    check("Paid again: Ready again", (await row()).CheckStatus === "Ready", (await row()).CheckStatus);

    section("Notice");
    const created = await call("POST", "/n", { BookingId: BOOKING, OfferedDate: "2026-11-10", ResponseDeadline: "2026-11-25", DeliveryMode: "Courier", Notes: "E2E" });
    check("Create the notice", created.status === 201, `got ${created.status} ${created.json?.error}`);
    expectCall("Second active notice is a duplicate", await call("POST", "/n", { BookingId: BOOKING, OfferedDate: "2026-11-10", ResponseDeadline: "2026-11-25", DeliveryMode: "Courier" }), 409);
    r0 = await row();
    const nid = r0.NoticeId;
    check("Stage moves to Notice", r0.Stage === "Notice" && r0.NoticeStatus === "Draft", r0.Stage);
    expectCall("Edit a draft", await call("PUT", `/n/${nid}`, { Notes: "Edited" }), 200);
    const pdf = await call("GET", `/n/${nid}/pdf`);
    check("Staff can open the draft letter", pdf.status === 200 && pdf.type.includes("pdf"), `${pdf.status}`);
    const hidden = await call("GET", `/p/possession-notice/${nid}/pdf?${P}`);
    check("Customer cannot see a draft letter", hidden.status === 404, `${hidden.status}`);
    expectCall("Cannot acknowledge a draft", await call("PUT", `/n/${nid}/mark-acknowledged`), 400);
    expectCall("Customer cannot respond to a draft", await call("POST", `/p/possession-notice/respond?${P}`, { decision: "Acknowledge" }), 404);
    expectCall("Mark as sent through the portal", await call("PUT", `/n/${nid}/mark-sent`, { DeliveryMode: "Portal" }), 200);
    check("Delivery mode is stored", (await call("GET", `/n/${nid}`)).json.DeliveryMode === "Portal");
    expectCall("Cannot send twice", await call("PUT", `/n/${nid}/mark-sent`, { DeliveryMode: "Portal" }), 400);
    const delSent = await call("DELETE", `/n/${nid}`);
    check("A sent notice cannot be deleted", delSent.status === 400 || delSent.status === 409, `got ${delSent.status}`);
    const owner = await call("GET", `/p/possession-notice/${nid}/pdf?${P}`);
    check("Customer can open the sent letter", owner.status === 200 && owner.type.includes("pdf"), `${owner.status}`);
    const other = await asStranger(() => call("GET", `/p/possession-notice/${nid}/pdf?${P}`));
    check("Another customer is refused the letter", other.status === 403, `${other.status}`);
    const tl = await call("GET", `/p/timeline?${P}`);
    check("Sent notice is on the customer's timeline", tl.json?.possessionNotice?.Status === "Sent", `${tl.status} ${tl.json?.error || ""}`);

    section("Customer response");
    expectCall("Dispute needs a reason", await call("POST", `/p/possession-notice/respond?${P}`, { decision: "Dispute" }), 400);
    expectCall("Unknown decision refused", await call("POST", `/p/possession-notice/respond?${P}`, { decision: "Maybe" }), 400);
    const strangerDisp = await asStranger(() => call("POST", `/p/possession-notice/respond?${P}`, { decision: "Acknowledge" }));
    check("Another customer cannot respond", strangerDisp.status === 403, `${strangerDisp.status}`);
    expectCall("Customer disputes", await call("POST", `/p/possession-notice/respond?${P}`, { decision: "Dispute", reason: "E2E snag" }), 200);
    r0 = await row();
    check("Disputed is counted on the board", r0.NoticeStatus === "Disputed");
    expectCall("Cannot acknowledge a disputed notice", await call("PUT", `/n/${nid}/mark-acknowledged`), 400);
    expectCall("Withdrawing needs a reason", await call("PUT", `/n/${nid}/retract-dispute`, {}), 400);
    expectCall("Withdraw the dispute", await call("PUT", `/n/${nid}/retract-dispute`, { RetractReason: "Settled" }), 200);
    check("Back to Draft", (await row()).NoticeStatus === "Draft");
    expectCall("Resend", await call("PUT", `/n/${nid}/mark-sent`, { DeliveryMode: "Portal" }), 200);
    expectCall("Staff records a dispute needs remarks", await call("PUT", `/n/${nid}/proxy-dispute`, { ProxyMethod: "Phone" }), 400);
    expectCall("Staff records an off-portal acknowledgement needs remarks", await call("PUT", `/n/${nid}/proxy-acknowledge`, { ProxyMethod: "Phone" }), 400);
    expectCall("Customer acknowledges", await call("POST", `/p/possession-notice/respond?${P}`, { decision: "Acknowledge" }), 200);
    expectCall("Cannot respond twice", await call("POST", `/p/possession-notice/respond?${P}`, { decision: "Dispute", reason: "x" }), 400);
    r0 = await row();
    check("Stage moves to Handover", r0.Stage === "Handover" && r0.NoticeStatus === "Acknowledged", r0.Stage);
    const delAck = await call("DELETE", `/n/${nid}`);
    check("An acknowledged notice cannot be deleted", delAck.status === 400 || delAck.status === 409, `got ${delAck.status}`);

    section("Signed copies");
    const up = async (type) => { const f = new FormData(); f.append("files", new Blob(["%PDF-1.4\n%E2E"], { type: "application/pdf" }), "e2e.pdf"); f.append("DocumentType", type); const res = await fetch(`${base}/d/booking/${BOOKING}/possession-upload`, { method: "POST", body: f }); return { status: res.status, json: await res.json() }; };
    expectCall("An identity document cannot be uploaded here", await up("IdentityProof"), 400);
    const good = await up("Signed Possession Notice");
    expectCall("Upload the signed notice", good, 201);
    const docs = await call("GET", `/d/booking/${BOOKING}/possession`);
    check("It is listed on the booking", docs.json.documents.some((d) => d.Id === good.json.ids[0]));
    check("It opens", (await fetch(`${base}/d/possession-file/${good.json.ids[0]}`)).status === 200);
    const kyc = (await request().query(`INSERT INTO dbo.CrmBookingDocument (BookingId, DocumentType, FileName, FileBase64, MimeType) OUTPUT INSERTED.Id VALUES (${BOOKING}, 'IdentityProof', 'e2e.pdf', 'JVBERg==', 'application/pdf')`)).recordset[0].Id;
    check("An identity document cannot be read through this route", (await fetch(`${base}/d/possession-file/${kyc}`)).status === 404);

    section("Handover: what blocks it");
    await call("PUT", `/c/${chk}`, { QualityInspectionCheck: false });
    expectCall("Unticked checklist blocks scheduling", await call("POST", "/h", { BookingId: BOOKING }), 400, "Pre-Possession");
    await call("PUT", `/c/${chk}`, { QualityInspectionCheck: true });
    await request().query(`UPDATE dbo.CrmPaymentMilestone SET AmountPaid = AmountPaid - ${cut}, Status = 'Pending' WHERE Id = ${m.Id}`);
    expectCall("Open balance blocks scheduling", await call("POST", "/h", { BookingId: BOOKING }), 400);
    await request().query(`UPDATE dbo.CrmPaymentMilestone SET AmountPaid = AmountPaid + ${cut}, Status = '${m.Status}' WHERE Id = ${m.Id}`);
    await call("PUT", `/c/${chk}`, { Notes: "E2E note 3" });
    let nocInserted = false;
    try { await request().query(`INSERT INTO dbo.CrmNoc (BookingId, NocType, Status) VALUES (${BOOKING}, 'Org', 'Pending')`); nocInserted = true; } catch (e) { console.log(`SKIP  Open NOC case: ${e.message.slice(0, 90)}`); }
    if (nocInserted) {
      r0 = await row();
      check("Open NOC shows on the board", r0.NocPending === 1);
      expectCall("Open NOC blocks scheduling", await call("POST", "/h", { BookingId: BOOKING }), 400, "NOC");
      await request().query(`DELETE FROM dbo.CrmNoc WHERE BookingId = ${BOOKING} AND Status = 'Pending'`);
    }

    section("Handover: the run");
    const sch = await call("POST", "/h", { BookingId: BOOKING, ScheduledDate: "2026-11-20" });
    check("Schedule (an earlier cancelled one does not stop it)", sch.status === 201, `got ${sch.status} ${sch.json?.error}`);
    expectCall("Second live handover is a duplicate", await call("POST", "/h", { BookingId: BOOKING }), 409);
    let hid = sch.json.id;
    expectCall("Cannot jump from Scheduled to Completed", await call("PUT", `/h/${hid}`, { Status: "Completed" }), 400);
    expectCall("Cancel", await call("PUT", `/h/${hid}`, { Status: "Cancelled" }), 200);
    check("Cancelled is not live on the board", (await row()).Stage === "Handover");
    expectCall("Cancelled cannot be resumed", await call("PUT", `/h/${hid}`, { Status: "SnagInspection" }), 400);
    const again = await call("POST", "/h", { BookingId: BOOKING, ScheduledDate: "2026-11-21" });
    check("A new one can be scheduled after cancelling", again.status === 201, `got ${again.status} ${again.json?.error}`);
    hid = again.json.id;
    expectCall("Start inspection", await call("PUT", `/h/${hid}`, { Status: "SnagInspection" }), 200);
    expectCall("A snag needs a description", await call("POST", `/h/${hid}/snags`, { Category: "Paint" }), 400);
    const snag = await call("POST", `/h/${hid}/snags`, { Category: "Paint", Description: "E2E" });
    check("Raise a snag", snag.status === 201, `got ${snag.status} ${snag.json?.error}`);
    check("Open snag shows on the board", (await row()).OpenSnags === 1);
    const complete = { Status: "Completed", ActualHandoverDate: "2026-11-09", KeyHandoverBy: user, FinalDuesCleared: true, CustomerAcknowledged: true };
    expectCall("Inspection done", await call("PUT", `/h/${hid}`, { Status: "SnagPending" }), 200);
    expectCall("Cannot complete with an open snag", await call("PUT", `/h/${hid}`, complete), 400);
    const sid = (await q(`SELECT TOP 1 Id FROM dbo.CrmSnagItem WHERE HandoverId = ${hid}`))[0].Id;
    expectCall("Resolve the snag", await call("PUT", `/h/${hid}/snags/${sid}`, { Status: "Resolved" }), 200);
    check("No open snags left", (await row()).OpenSnags === 0);
    for (const [k, v] of [["ActualHandoverDate", null], ["KeyHandoverBy", null], ["FinalDuesCleared", false], ["CustomerAcknowledged", false]]) {
      const res = await call("PUT", `/h/${hid}`, { ...complete, [k]: v });
      check(`Complete refused without ${k}`, res.status === 400, `got ${res.status} ${res.json?.error}`);
    }
    // The two attestations are yes/no: the text "false" must not be taken as a yes.
    for (const k of ["FinalDuesCleared", "CustomerAcknowledged"]) {
      expectCall(`${k} sent as text "false" is refused`, await call("PUT", `/h/${hid}`, { ...complete, [k]: "false" }), 400, "boolean");
    }
    check("Nothing was recorded by those", (await q(`SELECT Status FROM dbo.CrmHandover WHERE Id = ${hid}`))[0].Status === "SnagPending");
    expectCall("Complete the handover", await call("PUT", `/h/${hid}`, complete), 200);
    expectCall("A snag can't be raised on a completed handover (after handover it is a service ticket)",
      await call("POST", `/h/${hid}/snags`, { Category: "Civil", Description: "E2E late snag" }), 409, "Completed");
    check("The handover stays Completed", (await q(`SELECT Status FROM dbo.CrmHandover WHERE Id = ${hid}`))[0].Status === "Completed");
    r0 = await row();
    check("Board shows Completed", r0.Stage === "Completed" && r0.HandoverStatus === "Completed", r0.Stage);
    expectCall("Completed cannot be cancelled", await call("PUT", `/h/${hid}`, { Status: "Cancelled" }), 400);
    expectCall("No second handover after completion", await call("POST", "/h", { BookingId: BOOKING }), 409);

    // ── The shorter tracks: no possession check or notice ─────────────────────
    const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    const money = (x) => Math.round(Number(x || 0) * 100) / 100;
    const bank = (await q(`SELECT TOP 1 RPDepositBankId Id FROM dbo.ReceivedPayment WHERE CrmBookingId IS NOT NULL AND RPStatus = 'Approved' AND RPDepositBankId IS NOT NULL ORDER BY RPPaymentID DESC`))[0].Id;
    const ok = (name, r) => { check(name, r.status >= 200 && r.status < 300, `got ${r.status} ${JSON.stringify(r.json)?.slice(0, 300)}`); return r; };
    const agreementOf = async (bid) => (await q(`SELECT TOP 1 Id, Status FROM dbo.CrmAgreement WHERE BookingId = ${bid} AND Status <> 'Cancelled' ORDER BY Id DESC`))[0];
    const milestonesOf = (bid) => q(`SELECT MilestoneName, AmountDue, AmountPaid, Status FROM dbo.CrmPaymentMilestone WHERE BookingId = ${bid} ORDER BY MilestoneNo`);

    // Application → booking → approvals. Returns the booking id.
    const book = async (appId, label) => {
      ok(`${label}: submit the application`, await call("PUT", `/app/${appId}/submit`, {}));
      const bid = (await q(`SELECT Id FROM dbo.CrmBooking WHERE ApplicationId = ${appId} AND IsActive = 1`))[0]?.Id;
      check(`${label}: the booking is made`, !!bid);
      const items = (await call("GET", `/b/${bid}/checklist`)).json;
      for (const i of Array.isArray(items) ? items : items.items) {
        const c = await call("PUT", `/b/${bid}/checklist/${i.ItemKey}/check`, { remarks: "E2E" });
        if (c.status !== 200) check(`${label}: data review ${i.ItemKey}`, false, `${c.status} ${c.json?.error}`);
      }
      const sent = ok(`${label}: send for approval`, await call("PUT", `/b/${bid}/ready-for-approval`, {}));
      check(`${label}: no receipt warning`, !sent.json?.mrWarning, sent.json?.mrWarning);
      for (let i = 0; i < 6 && (await q(`SELECT Status FROM dbo.CrmBooking WHERE Id = ${bid}`))[0].Status !== "Approved"; i++) {
        const a = await call("PUT", `/b/${bid}/approve`, {});
        if (a.status !== 200) { check(`${label}: approve`, false, `${a.status} ${a.json?.error}`); break; }
      }
      check(`${label}: approved`, (await q(`SELECT Status FROM dbo.CrmBooking WHERE Id = ${bid}`))[0].Status === "Approved");
      return bid;
    };
    // Finance approves every payment waiting on the booking.
    const financeApproves = async (bid, label) => {
      for (const p of await q(`SELECT RPPaymentID Id FROM dbo.ReceivedPayment WHERE CrmBookingId = ${bid} AND RPStatus = 'Pending'`)) {
        ok(`${label}: deposit bank`, await call("PATCH", `/rp/${p.Id}/deposit-bank`, { RPDepositBankId: bank }));
        const a = ok(`${label}: Finance approves`, await call("PUT", `/rp/${p.Id}/approve`));
        check(`${label}: no CRM warning`, !a.json?.crmWarning, a.json?.crmWarning);
      }
    };
    // Legal executive, papers, both approvals, the date, signing.
    const executeAgreement = async (bid, label) => {
      const id = (await agreementOf(bid)).Id;
      ok(`${label}: legal executive`, await call("PUT", `/ag/${id}/assign-legal`, { LegalExecutiveId: user }));
      await q(`UPDATE dbo.CrmAgreementDocument SET FileBase64 = 'RTJF', FileName = 'e2e.pdf', Status = 'Uploaded', UploadedAt = SYSDATETIME() WHERE AgreementId = ${id} AND Status = 'Requested'`);
      ok(`${label}: senior approval`, await call("PUT", `/ag/${id}/approve`));
      if (!(await q(`SELECT SentToCustomerAt s FROM dbo.CrmAgreement WHERE Id = ${id}`))[0].s) ok(`${label}: send to the customer`, await call("PUT", `/ag/${id}/send-to-customer`, {}));
      ok(`${label}: customer approves`, await call("PUT", `/ag/${id}/proxy-customer-approve`, { ProxyMethod: "InPerson", ProxyRemarks: "E2E" }));
      ok(`${label}: propose the date`, await call("PUT", `/ag/${id}/propose-date`, { proposedDate: day(0) }));
      ok(`${label}: customer accepts it`, await call("PUT", `/ag/${id}/proxy-date-accept`, { ProxyMethod: "Phone", ProxyRemarks: "E2E" }));
      ok(`${label}: approve the date`, await call("PUT", `/ag/${id}/date/approve`));
      for (const d of await q(`SELECT Id FROM dbo.CrmAgreementDocument WHERE AgreementId = ${id} AND Status <> 'Verified'`)) ok(`${label}: verify a paper`, await call("PUT", `/ag/${id}/documents/${d.Id}`, { Status: "Verified" }));
      ok(`${label}: mark executed`, await call("PUT", `/ag/${id}/mark-executed`));
      return id;
    };
    const handOver = async (bid, label) => {
      const s = ok(`${label}: schedule the handover`, await call("POST", "/h", { BookingId: bid, ScheduledDate: day(1) }));
      for (const st of ["SnagInspection", "SnagPending"]) ok(`${label}: ${st}`, await call("PUT", `/h/${s.json.id}`, { Status: st }));
      ok(`${label}: complete`, await call("PUT", `/h/${s.json.id}`, { Status: "Completed", ActualHandoverDate: day(0), KeyHandoverBy: user, FinalDuesCleared: true, CustomerAcknowledged: true }));
      check(`${label}: board shows Completed`, (await row(bid)).Stage === "Completed", (await row(bid)).Stage);
    };
    const refusedHere = async (bid, label) => {
      expectCall(`${label}: no pre-possession check`, await call("POST", "/c", { BookingId: bid }), 400, "not applicable");
      expectCall(`${label}: no possession notice`, await call("POST", "/n", { BookingId: bid, OfferedDate: day(0), ResponseDeadline: day(15), DeliveryMode: "Portal" }), 400, "not applicable");
    };
    const buyer = { ApplicantName: "ZZE2E Track Buyer", Mobile: "9000000001", Email: "zze2e@example.invalid", Source: "WalkIn", DateOfApply: day(0) };

    section("Parking-only sale: money, agreement, slot handover");
    {
      const slot = (await q(`SELECT TOP 1 s.Id, s.SlotNo, s.ProjectId, s.ParkingType, pm.Id MasterId FROM dbo.ParkingSlot s
        JOIN dbo.ParkingMaster pm ON pm.ProjectId = s.ProjectId AND pm.ParkingType = s.ParkingType AND pm.IsActive = 1 AND (pm.BlockId IS NULL OR pm.BlockId = s.BlockId)
        WHERE s.IsActive = 1 AND pm.Charge > 100000 AND NOT EXISTS (SELECT 1 FROM dbo.CrmParkingAllotment a WHERE a.ParkingSlotId = s.Id AND a.IsActive = 1)
          AND NOT EXISTS (SELECT 1 FROM dbo.CrmInventoryHold x WHERE x.EntityType = 'Parking' AND x.EntityId = s.Id AND x.Status = 'Active') ORDER BY s.Id`))[0];
      const app = ok("Parking: application", await call("POST", "/app", { ...buyer, ProjectId: slot.ProjectId, IsParkingOnly: true, TokenType: "Amount", TokenValue: 50000, BookingAmount: 50000, PaymentMode: "NEFT" }));
      const appId = app.json.id;
      ok("Parking: slot", await call("POST", "/pk/standalone", { ApplicationId: appId, ParkingMasterId: slot.MasterId, ParkingSlotId: slot.Id, ParkingType: slot.ParkingType, Quantity: 1 }));
      const bid = await book(appId, "Parking");
      const b1 = (await q(`SELECT IsParkingOnly, UnitId, GrandTotal FROM dbo.CrmBooking WHERE Id = ${bid}`))[0];
      const total = money(b1.GrandTotal);
      check("Parking: no unit, priced from its slot", b1.IsParkingOnly && b1.UnitId == null && total > 50000, JSON.stringify(b1));
      check("Parking: the schedule adds up to the price", money((await milestonesOf(bid)).reduce((a, m) => a + Number(m.AmountDue), 0)) === total);
      ok("Parking: welcome call", await call("POST", "/w", { BookingId: bid, Outcome: "Welcomed", PaymentPlanConfirmed: true }));
      check("Parking: no agreement before the booking amount is in", !(await agreementOf(bid)));
      await financeApproves(bid, "Parking booking amount");
      if (!(await agreementOf(bid))) ok("Parking: start the agreement", await call("POST", "/ag", { BookingId: bid }));
      check("Parking: the agreement has started", !!(await agreementOf(bid)));
      await refusedHere(bid, "Parking");
      expectCall("Parking: no handover before the agreement is signed", await call("POST", "/h", { BookingId: bid }), 400, "Executed");
      await executeAgreement(bid, "Parking agreement");
      expectCall("Parking: no handover with a balance due", await call("POST", "/h", { BookingId: bid }), 400, "outstanding balance");
      ok("Parking: balance received", await call("POST", `/pay/booking/${bid}/on-account`, { Amount: money(total - 50000), ReceivedDate: day(0), PaymentMode: "NEFT", TransactionRef: "E2E-PK", BankName: "E2E" }));
      await financeApproves(bid, "Parking balance");
      check("Parking: every milestone paid", (await milestonesOf(bid)).every((m) => m.Status === "Paid" && money(m.AmountPaid) === money(m.AmountDue)), JSON.stringify(await milestonesOf(bid)));
      const pr = await row(bid);
      check("Parking: ready for slot handover, unregistered", pr.Stage === "Handover", pr.Stage);
      await handOver(bid, "Parking handover");
      check("Parking: no sale deed is started", (await q(`SELECT COUNT(*) n FROM dbo.CrmSalesDeed WHERE BookingId = ${bid}`))[0].n === 0);
      const sd = await call("POST", "/sd", { BookingId: bid });
      check("Parking: a sale deed is refused", sd.status >= 400 && sd.status < 500, `got ${sd.status}`);
      const mu = await call("POST", "/m", { BookingId: bid });
      check("Parking: mutation is refused", mu.status >= 400 && mu.status < 500, `got ${mu.status}`);
      const tl = await call("GET", `/lm/tracker?bookingId=${bid}`);
      if (tl.status !== 404) check("Parking: Legal Milestones opens", tl.status === 200, `${tl.status} ${tl.json?.error}`);
    }

    section("Plot sale: money, agreement, registration, handover, deed");
    {
      const plot = (await q(`SELECT TOP 1 p.Id, p.ProjectId, p.AreaSqFt FROM dbo.PlotMaster p WHERE p.IsActive = 1 AND p.ConvertedUnitId IS NULL AND p.AreaSqFt > 0
        AND p.ProjectId = ${b.ProjectId} AND NOT EXISTS (SELECT 1 FROM dbo.CrmBookingPlot x WHERE x.PlotId = p.Id AND x.Status = 'Active')
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmApplicationPlot x WHERE x.PlotId = p.Id AND x.Status = 'Active')
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmInventoryHold x WHERE x.EntityType = 'Plot' AND x.EntityId = p.Id AND x.Status = 'Active') ORDER BY p.Id`))[0];
      const app = ok("Plot: application", await call("POST", "/app", { ...buyer, ProjectId: plot.ProjectId, PreferredPlotIds: [plot.Id], RatePerSqFt: 1000, TokenType: "Amount", TokenValue: 100000, BookingAmount: 100000, PaymentMode: "NEFT" }));
      const bid = await book(app.json.id, "Plot");
      const total = money((await q(`SELECT GrandTotal FROM dbo.CrmBooking WHERE Id = ${bid}`))[0].GrandTotal);
      check("Plot: area times rate, no GST", total === money(plot.AreaSqFt * 1000), `${total}`);
      ok("Plot: welcome call", await call("POST", "/w", { BookingId: bid, Outcome: "Welcomed", PaymentPlanConfirmed: true }));
      await financeApproves(bid, "Plot booking amount");
      if (!(await agreementOf(bid))) ok("Plot: start the agreement", await call("POST", "/ag", { BookingId: bid }));
      check("Plot: the agreement has started", !!(await agreementOf(bid)));
      await refusedHere(bid, "Plot");
      const agId = await executeAgreement(bid, "Plot agreement");
      ok("Plot: balance received", await call("POST", `/pay/booking/${bid}/on-account`, { Amount: money(total - 100000), ReceivedDate: day(0), PaymentMode: "NEFT", TransactionRef: "E2E-PL", BankName: "E2E" }));
      await financeApproves(bid, "Plot balance");
      check("Plot: every milestone paid", (await milestonesOf(bid)).every((m) => m.Status === "Paid"), JSON.stringify(await milestonesOf(bid)));
      check("Plot: signed is not enough, it waits for registration", (await row(bid)).Stage === "NotReady", (await row(bid)).Stage);
      expectCall("Plot: no handover before registration", await call("POST", "/h", { BookingId: bid }), 400, "regist");
      if (!(await q(`SELECT Id FROM dbo.CrmAfsRegistry WHERE BookingId = ${bid}`)).length) {
        const aq = (await q(`SELECT Id FROM dbo.CrmAfsQueryPayment WHERE BookingId = ${bid}`))[0]?.Id ?? ok("Plot: registration fees", await call("POST", "/aqp", { BookingId: bid, StampDuty: 30000, RegistrationFee: 1000 })).json.id;
        const proof = { fileName: "c.pdf", mimeType: "application/pdf", base64: Buffer.from("%PDF-1.4 E2E").toString("base64") };
        ok("Plot: fee details sent", await call("POST", `/aqp/${aq}/info`, { files: [proof] }));
        ok("Plot: fees paid", await call("POST", `/aqp/${aq}/confirm`, { proof, ConfirmedAmount: 31000 }));
        if (!(await q(`SELECT Id FROM dbo.CrmAfsRegistry WHERE BookingId = ${bid}`)).length) ok("Plot: the registry can be started", await call("POST", "/areg", { BookingId: bid }));
      }
      const areg = (await q(`SELECT Id FROM dbo.CrmAfsRegistry WHERE BookingId = ${bid}`))[0].Id;
      ok("Plot: Sub-Registrar visit set", await call("PUT", `/areg/${areg}/schedule`, { ScheduledDate: day(0) }));
      ok("Plot: Sub-Registrar visit done", await call("PUT", `/areg/${areg}/complete`, { CompletedDate: day(0) }));
      ok("Plot: mark registered", await call("PUT", `/ag/${agId}/mark-registered`, { AfsRegistrationNo: "E2E/PLOT/1", AfsRegistrationDate: day(0), AfsStampDuty: "30000", AfsRegistrationFee: "1000" }));
      check("Plot: registered opens the handover", (await row(bid)).Stage === "Handover", (await row(bid)).Stage);
      await handOver(bid, "Plot handover");
      if (!(await q(`SELECT Id FROM dbo.CrmSalesDeed WHERE BookingId = ${bid}`)).length) ok("Plot: start the sale deed", await call("POST", "/sd", { BookingId: bid }));
      check("Plot: the sale deed has started", (await q(`SELECT COUNT(*) n FROM dbo.CrmSalesDeed WHERE BookingId = ${bid}`))[0].n === 1);
      expectCall("Plot: mutation waits for the deed's registry", await call("POST", "/m", { BookingId: bid }), 400, "Registry");

      section("Plot sale: the deed, its registry and the mutation");
      const sdId = (await q(`SELECT Id FROM dbo.CrmSalesDeed WHERE BookingId = ${bid}`))[0].Id;
      const proof = { fileName: "c.pdf", mimeType: "application/pdf", base64: Buffer.from("%PDF-1.4 E2E").toString("base64") };
      ok("Deed: legal executive", await call("PUT", `/sd/${sdId}/assign-legal`, { LegalExecutiveId: user }));
      for (const d of await q(`SELECT Id FROM dbo.CrmSalesDeedDocument WHERE SalesDeedId = ${sdId} AND IsMandatory = 1`)) {
        const f = new FormData(); f.append("file", new Blob(["%PDF-1.4 E2E"], { type: "application/pdf" }), "e2e.pdf");
        check("Deed: attach the draft", (await fetch(`${base}/sd/${sdId}/documents/${d.Id}/attach`, { method: "POST", body: f })).status === 200);
        ok("Deed: verify the draft", await call("PUT", `/sd/${sdId}/documents/${d.Id}`, { Status: "Verified" }));
      }
      ok("Deed: figures", await call("PUT", `/sd/${sdId}`, { DeedValue: total, StampDuty: 150000, RegistrationFee: 25000 }));
      ok("Deed: submit", await call("PUT", `/sd/${sdId}/submit`));
      ok("Deed: senior approves", await call("PUT", `/sd/${sdId}/approve`, { Remarks: "ok" }));
      ok("Deed: customer approves", await call("PUT", `/sd/${sdId}/proxy-customer-approve`, { ProxyMethod: "Phone", ProxyRemarks: "E2E" }));
      ok("Deed: director approves", await call("PUT", `/sd/${sdId}/director/approve`, { Remarks: "ok" }));
      let qp = (await q(`SELECT Id FROM dbo.CrmQueryPayment WHERE BookingId = ${bid}`))[0]?.Id;
      if (!qp) { ok("Deed: stamp duty payment", await call("POST", "/sd/query-payment", { BookingId: bid })); qp = (await q(`SELECT Id FROM dbo.CrmQueryPayment WHERE BookingId = ${bid}`))[0].Id; }
      ok("Deed: payment details sent", await call("POST", `/sd/query-payment/${qp}/info`, { files: [proof] }));
      ok("Deed: payment confirmed", await call("POST", `/sd/query-payment/${qp}/confirm`, { proof, ConfirmedAmount: 175000 }));
      ok("Deed: executed", await call("PUT", `/sd/${sdId}`, { ExecutedBy: "E2E Signatory" }));
      let rg = (await q(`SELECT Id FROM dbo.CrmRegistry WHERE BookingId = ${bid}`))[0]?.Id;
      if (!rg) { ok("Deed registry: start", await call("POST", "/sd/registry", { BookingId: bid, SalesDeedId: sdId })); rg = (await q(`SELECT Id FROM dbo.CrmRegistry WHERE BookingId = ${bid}`))[0].Id; }
      ok("Deed registry: appointment", await call("PUT", `/sd/registry/${rg}/schedule`, { ScheduledDate: day(0), AppointmentOffice: "E2E Office" }));
      for (const d of await q(`SELECT DISTINCT DocumentType t FROM dbo.CrmRegistryDocument WHERE RegistryId = ${rg} AND IsMandatory = 1 AND Status <> 'Verified'`)) ok(`Deed registry: attach ${d.t}`, await h.upload(`/sd/registry/${rg}/documents/upload`, { DocumentType: d.t }));
      for (const d of await q(`SELECT Id FROM dbo.CrmRegistryDocument WHERE RegistryId = ${rg} AND Status <> 'Verified'`)) ok("Deed registry: verify a paper", await call("PUT", `/sd/registry/${rg}/documents/${d.Id}`, { Status: "Verified" }));
      ok("Deed registry: completed", await call("PUT", `/sd/registry/${rg}/complete`, { RegistrationNo: "E2E/DEED/1", BuyerAttended: true, SellerAttended: true, WitnessNames: "E2E One, E2E Two", CompletedDate: day(0), RegistrationDate: day(0) }));
      check("Deed: registered", (await q(`SELECT Status FROM dbo.CrmSalesDeed WHERE Id = ${sdId}`))[0].Status === "Registered");

      check("Mutation: the plot is offered to start", (await call("GET", "/m/eligible-bookings")).json.some((x) => x.Id === bid) || (await q(`SELECT Id FROM dbo.CrmMutation WHERE BookingId = ${bid}`)).length === 1);
      if (!(await q(`SELECT Id FROM dbo.CrmMutation WHERE BookingId = ${bid}`)).length) ok("Mutation: start", await call("POST", "/m", { BookingId: bid, ApplicationNo: "E2E", ApplicationDate: day(0), Authority: "E2E BL&LRO" }));
      const mid = (await q(`SELECT Id FROM dbo.CrmMutation WHERE BookingId = ${bid}`))[0].Id;
      for (const d of (await call("GET", `/m/${mid}`)).json.documents.filter((x) => x.IsMandatory && x.Status !== "Verified")) {
        if (!d.HasFile) ok(`Mutation: attach ${d.Label}`, await h.upload(`/m/${mid}/documents/upload`, { DocumentType: d.DocumentType, Label: d.Label }));
        ok(`Mutation: verify ${d.Label}`, await call("PUT", `/m/${mid}/documents/${d.Id}`, { Status: "Verified" }));
      }
      ok("Mutation: approved", await call("PUT", `/m/${mid}/approve`, { NewKhataNo: "E2E-KH", ApprovedNo: "E2E-A", ApprovedDate: day(0) }));
      check("Plot: mutation is complete", (await call("GET", `/m/${mid}`)).json.mutation.Status === "Approved");
    }
  } catch (e) {
    check("Script ran to the end", false, e.stack);
  }
  await h.finish();
})().catch((e) => { console.error("Stopped:", e.stack); process.exit(1); });
