// End-to-end test of the CRM money chain: Demand -> Payment (Finance) -> adjustment -> Invoice -> ledger, both invoice
// ways (per milestone, one Final), then undo, bounce, delete and void. The real routes and real SQL on the DEVELOPMENT
// database, inside one transaction that is rolled back.   node scripts/e2eDemandToInvoice.js
const { openHarness } = require("./e2eHarness");

const COUNT = `SELECT (SELECT COUNT(*) FROM dbo.CrmInvoice) I, (SELECT COUNT(*) FROM dbo.CrmPaymentReceipt) R, (SELECT COUNT(*) FROM dbo.CrmOnAccountPayment) O,
  (SELECT COUNT(*) FROM dbo.ReceivedPayment) RP, (SELECT COUNT(*) FROM dbo.GeneralLedgerEntry) G, (SELECT COUNT(*) FROM dbo.CrmPaymentMilestone WHERE DemandStatus = 'Demanded') D`;

(async () => {
  const h = await openHarness({ mounts: { "/p": "crmPayments", "/i": "crmInvoices", "/b": "crmBookings", "/rp": "receivedPayment", "/brs": "brs" }, count: COUNT });
  const { call, q, check, expectCall, section } = h;
  const ok = (name, r) => { check(name, r.status >= 200 && r.status < 300, `got ${r.status} ${JSON.stringify(r.json)?.slice(0, 300)}`); return r; };
  const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
  try {
    const u = (await q("SELECT TOP 1 id, RoleId FROM dbo.Users WHERE RoleId IS NOT NULL ORDER BY id"))[0];
    h.setActor({ userId: u.id, id: u.id, role: "super_admin", roleId: u.RoleId });
    const bank = (await q("SELECT TOP 1 RPDepositBankId Id FROM dbo.ReceivedPayment WHERE CrmBookingId IS NOT NULL AND RPStatus = 'Approved' AND RPDepositBankId IS NOT NULL ORDER BY RPPaymentID DESC"))[0].Id;
    // Two ZZTEST bookings with a plan, nothing paid and no money waiting.
    const free = await q(`
      SELECT TOP 2 b.Id, b.BookingNo, b.GrandTotal, a.CustomerId FROM dbo.CrmBooking b JOIN dbo.CrmApplication a ON a.Id = b.ApplicationId
      WHERE b.IsActive = 1 AND b.Status = 'Approved' AND a.ApplicantName LIKE 'ZZTEST%'
        AND EXISTS (SELECT 1 FROM dbo.CrmPaymentMilestone m WHERE m.BookingId = b.Id HAVING COUNT(*) > 2 AND SUM(ISNULL(m.AmountPaid, 0)) = 0)
        AND NOT EXISTS (SELECT 1 FROM dbo.CrmInvoice i WHERE i.BookingId = b.Id AND i.Status <> 'Void')
      ORDER BY b.Id DESC`);
    if (free.length < 2) throw new Error("needs two unpaid ZZTEST bookings on dev");
    const [A, B] = free;
    for (const x of free) {
      await q(`UPDATE dbo.ReceivedPayment SET RPStatus = 'Rejected' WHERE CrmBookingId = ${x.Id} AND RPStatus = 'Pending'`);
      await q(`UPDATE dbo.CrmOnAccountPayment SET Status = 'Void' WHERE BookingId = ${x.Id}`);
    }
    const mode = (bk, m) => q(`UPDATE dbo.CrmCustomer SET InvoiceMode = '${m}' WHERE Id = ${bk.CustomerId}`);
    const plan = (bk) => q(`SELECT Id, MilestoneNo, AmountDue, ISNULL(AmountPaid, 0) AmountPaid, Status, DemandStatus, DemandNo, DemandUndoneAt FROM dbo.CrmPaymentMilestone WHERE BookingId = ${bk.Id} ORDER BY MilestoneNo, Id`);
    const demandRows = async (bk) => (await call("GET", `/p/demands?view=all&page=1&pageSize=100&search=${bk.BookingNo}`)).json.demands;
    const invoices = async (bk) => (await call("GET", `/i?page=1&pageSize=100&search=${bk.BookingNo}`)).json.rows;
    const gl = async (type, id) => (await q(`SELECT ISNULL(SUM(DebitAmount), 0) Dr, ISNULL(SUM(CreditAmount), 0) Cr, COUNT(*) N FROM dbo.GeneralLedgerEntry WHERE SourceType = '${type}' AND SourceId = ${id} AND ISNULL(IsReversed, 0) = 0 AND ReversalOfEntryId IS NULL`))[0];
    // Money set aside above stays in the ledger: measured from where each booking started.
    const startAdvance = {};
    const advanceNow = async (bk) => r2((await q(`
      SELECT SUM(g.CreditAmount - g.DebitAmount) S FROM dbo.GeneralLedgerEntry g JOIN dbo.AccountHeadMaster h ON h.LHeadId = g.LHeadId
      WHERE h.LHeadName LIKE '%Advance from Customer%' AND ISNULL(g.IsReversed, 0) = 0 AND g.ReversalOfEntryId IS NULL AND ((g.SourceType = 'CrmInvoice' AND g.SourceId IN (SELECT Id FROM dbo.CrmInvoice WHERE BookingId = ${bk.Id}))
        OR (g.SourceType = 'CrmOnAccountPayment' AND g.SourceId IN (SELECT Id FROM dbo.CrmOnAccountPayment WHERE BookingId = ${bk.Id})))`))[0].S);
    for (const x of free) startAdvance[x.Id] = await advanceNow(x);
    const advance = async (bk) => r2((await advanceNow(bk)) - startAdvance[bk.Id]);
    const pay = async (bk, amount, label) => {
      const day = new Date().toISOString().slice(0, 10);
      const r = ok(`${label}: payment entered`, await call("POST", `/p/booking/${bk.Id}/on-account`, { Amount: amount, PaymentMode: "NEFT", TransactionRef: `E2E-${Date.now()}`, ReceivedDate: day }));
      const id = (await q(`SELECT TOP 1 RPPaymentID Id FROM dbo.ReceivedPayment WHERE CrmBookingId = ${bk.Id} ORDER BY RPPaymentID DESC`))[0]?.Id;
      ok(`${label}: deposit bank`, await call("PATCH", `/rp/${id}/deposit-bank`, { RPDepositBankId: bank }));
      const a = ok(`${label}: Finance approves`, await call("PUT", `/rp/${id}/approve`));
      check(`${label}: no CRM warning`, !a.json?.crmWarning, a.json?.crmWarning);
      return id;
    };

    section("1. Demand");
    await mode(A, "Invoice");
    let ms = await plan(A);
    const total = r2(ms.reduce((n, m) => n + Number(m.AmountDue), 0));
    if (ms[0].DemandStatus === "Pending") ok("Raise the first demand", await call("POST", `/p/${ms[0].Id}/demand`, {}));
    ok("Undo it", await call("PATCH", `/p/${ms[0].Id}/demand/undo`));
    await require("../services/crmDemandScheduler").runDueDemandCheck();
    check("The hourly run leaves it undone", (await plan(A))[0].DemandStatus === "Pending");
    ok("Raise it again by hand", await call("POST", `/p/${ms[0].Id}/demand`, {}));
    check("Its undone mark is cleared", (await plan(A))[0].DemandUndoneAt == null);

    section("2. Part payment stays on account");
    const first = r2(Number(ms[0].AmountDue) + 1000);
    await pay(A, first, "Part");
    ms = await plan(A);
    check("No milestone is marked paid yet", ms.every((m) => Number(m.AmountPaid) === 0));
    let rows = await demandRows(A);
    check("The first demand has nothing left to pay, the second 1,000 less", Number(rows[0].Missing) === 0 && r2(Number(rows[1].AmountDue) - Number(rows[1].Missing)) === 1000, rows.map((x) => x.Missing).join());
    expectCall("A demand whose money is in is locked", await call("PATCH", `/p/${ms[0].Id}/demand/undo`), 400, "locked");
    let g = await call("POST", "/b/invoices/bulk-generate", { items: [{ bookingId: A.Id, milestoneId: ms[0].Id }] });
    check("No invoice before the whole price is in", g.json.succeeded.length === 0 && /fully paid/.test(g.json.skipped[0].reason), JSON.stringify(g.json));

    section("3. Full payment");
    const fullRp = await pay(A, r2(total - first), "Balance");
    ms = await plan(A);
    check("The raised demand is paid by the sweep", ms[0].Status === "Paid" && ms[0].DemandStatus === "Paid", `${ms[0].Status}/${ms[0].DemandStatus}`);
    check("Milestones not yet due wait for their date", ms.filter((m) => m.Status === "Pending").length > 0, ms.map((m) => m.Status).join());
    for (const m of ms.filter((x) => x.Status === "Pending")) {
      const r = await call("POST", `/p/${m.Id}/demand`, {});
      if (r.status !== 200) check(`Raise ${m.MilestoneNo}`, false, r.json?.error);
    }
    ms = await plan(A);
    check("Raising each remaining demand settles it at once", ms.every((m) => m.Status === "Paid" && Number(m.AmountPaid) === Number(m.AmountDue)), ms.map((m) => m.Status).join());
    rows = await demandRows(A);
    check("Every demand shows its receipt", rows.every((r) => r.ReceiptNos), rows.map((r) => r.ReceiptNos).join(" | "));

    section("4. Milestone invoices");
    await q(`UPDATE dbo.CrmPaymentMilestone SET DemandRaisedOn = DATEADD(MONTH, -3, DemandRaisedOn) WHERE Id = ${ms[0].Id}`);
    g = await call("POST", "/b/invoices/bulk-generate", { items: ms.map((m) => ({ bookingId: A.Id, milestoneId: m.Id })) });
    check("One invoice per milestone", g.json.succeeded.length === ms.length, JSON.stringify(g.json.skipped));
    let inv = await invoices(A);
    const today = String((await q("SELECT CONVERT(CHAR(10), SYSDATETIME(), 23) D"))[0].D);
    check("Dated the day they are generated, not the demand's", inv.every((i) => String(i.InvoiceDate).slice(0, 10) === today), inv.map((i) => i.InvoiceDate).join());
    check("They add up to the plan", r2(inv.reduce((n, i) => n + Number(i.Amount), 0)) === total);
    check("Each names its own demand and receipt", inv.every((i) => i.DemandNos && !i.DemandNos.includes(",") && i.ReceiptNos));
    rows = await demandRows(A);
    check("Each demand names its own invoice", new Set(rows.map((r) => r.InvoiceNo)).size === ms.length && rows.every((r) => r.InvoiceType === "Milestone"));
    for (const i of inv) { const l = await gl("CrmInvoice", i.Id); if (!(l.N && r2(l.Dr) === r2(l.Cr))) check(`${i.InvoiceNo} posted and balanced`, false, JSON.stringify(l)); }
    check("All the advance is released to income, to the paisa", (await advance(A)) === 0, String(await advance(A)));
    g = await call("POST", "/b/invoices/bulk-generate", { items: [{ bookingId: A.Id, milestoneId: ms[0].Id }] });
    check("Not invoiced twice", g.json.succeeded.length === 0);
    await mode(A, "NonInvoice");
    expectCall("No Final invoice on top of milestone invoices", await call("POST", `/b/${A.Id}/invoices/final`), 409, "milestone invoice");
    await mode(A, "Invoice");
    expectCall("A paid demand is locked", await call("PATCH", `/p/${ms[0].Id}/demand/undo`), 400, "locked");
    for (const body of [{ AmountDue: Number(ms[0].AmountDue) + 5 }, { DueDate: "2030-01-01" }, { MilestoneName: "E2E" }]) {
      expectCall(`Paid: ${Object.keys(body)[0]} is locked`, await call("PUT", `/p/${ms[0].Id}`, body), 400, "locked");
    }
    ok("Paid: remarks can still be written", await call("PUT", `/p/${ms[0].Id}`, { Remarks: "E2E" }));

    section("5. Void and invoice again");
    const v = inv[0];
    ok("Void one", await call("PUT", `/b/${A.Id}/invoices/${v.Id}/void`, { reason: "E2E" }));
    check("Its demand shows no invoice", !(await demandRows(A)).find((r) => r.Id === v.MilestoneId).InvoiceNo);
    g = await call("POST", "/b/invoices/bulk-generate", { items: [{ bookingId: A.Id, milestoneId: v.MilestoneId }] });
    check("Invoice it again", g.json.succeeded.length === 1, JSON.stringify(g.json));
    check("The advance is still exactly released", (await advance(A)) === 0, String(await advance(A)));

    section("6. One Final invoice");
    await mode(B, "NonInvoice");
    const bms = await plan(B);
    await pay(B, r2(bms.reduce((n, m) => n + Number(m.AmountDue), 0)), "Whole price");
    for (const m of (await plan(B)).filter((x) => x.Status === "Pending" && x.DemandStatus === "Pending")) await call("POST", `/p/${m.Id}/demand`, {});
    check("All milestones paid", (await plan(B)).every((m) => m.Status === "Paid"));
    g = await call("POST", "/b/invoices/bulk-generate", { items: [{ bookingId: B.Id, milestoneId: bms[0].Id }] });
    check("A Non-Invoice customer gets no milestone invoice", g.json.succeeded.length === 0, JSON.stringify(g.json.succeeded));
    for (const s of g.json.succeeded) await call("PUT", `/b/${B.Id}/invoices/${s.id}/void`, { reason: "E2E" });
    check("Demands say who gets one final invoice", (await demandRows(B)).every((r) => r.NonInvoice === 1 && !r.InvoiceNo) && (await demandRows(A)).every((r) => r.NonInvoice === 0));
    ok("Final invoice", await call("POST", `/b/${B.Id}/invoices/final`));
    rows = await demandRows(B);
    check("Every demand shows the one Final invoice", new Set(rows.map((r) => r.InvoiceNo)).size === 1 && rows[0].InvoiceType === "Final");
    inv = (await invoices(B)).filter((i) => i.Status !== "Void");
    check("It names every demand", inv.length === 1 && inv[0].DemandNos.split(", ").length === bms.length, inv[0]?.DemandNos);
    check("All the advance is released", (await advance(B)) === 0, String(await advance(B)));
    await mode(B, "Invoice");
    g = await call("POST", "/b/invoices/bulk-generate", { items: [{ bookingId: B.Id, milestoneId: bms[0].Id }] });
    check("No milestone invoice on top of the Final one", g.json.succeeded.length === 0, JSON.stringify(g.json.succeeded));

    section("7. The payment bounces");
    const b = ok("Bounce the balance payment", await call("PUT", `/brs/RECEIVED/${fullRp}/bounce`, { reason: "E2E", remarks: "E2E", bounceReason: "E2E", bounceDate: new Date().toISOString().slice(0, 10) }));
    ms = await plan(A);
    check("Milestones are open again, demands still raised", ms.every((m) => m.Status === "Pending" && m.DemandStatus === "Demanded" && Number(m.AmountPaid) === 0), ms.map((m) => `${m.Status}/${m.DemandStatus}/${m.AmountPaid}`).join());
    check("The invoices stay, and are named", b.json?.crm?.invoicesToReview?.length === ms.length, JSON.stringify(b.json));
    const open = ms[ms.length - 1]; // the first part payment still covers the first milestone
    expectCall("Undo is refused while its invoice stands", await call("PATCH", `/p/${open.Id}/demand/undo`), 409, "Void it first");
    const standing = (await invoices(A)).find((i) => i.Status !== "Void" && i.MilestoneId === open.Id);
    ok("Void that invoice", await call("PUT", `/b/${A.Id}/invoices/${standing.Id}/void`, { reason: "E2E" }));
    ok("Then undo works", await call("PATCH", `/p/${open.Id}/demand/undo`));

    section("8. A payment is deleted in Finance");
    const bRp = (await q(`SELECT TOP 1 RPPaymentID Id FROM dbo.ReceivedPayment WHERE CrmBookingId = ${B.Id} AND RPStatus = 'Approved' ORDER BY RPPaymentID DESC`))[0].Id;
    const oaId = (await q(`SELECT Id FROM dbo.CrmOnAccountPayment WHERE SourceReceivedPaymentId = ${bRp}`))[0]?.Id;
    const d = await call("DELETE", `/rp/${bRp}`);
    check("Delete answers", d.status === 200 || d.status === 409 || d.status === 400, `${d.status} ${d.json?.error}`);
    const left = (await q(`SELECT Amount, AppliedAmount, Status FROM dbo.CrmOnAccountPayment WHERE Id = ${oaId}`))[0];
    const bPlan = await plan(B);
    check("Its deposit counts for nothing", left.Status === "Void" && Number(left.Amount) === Number(left.AppliedAmount), JSON.stringify(left));
    check("The milestones are open again", bPlan.every((m) => m.Status === "Pending" && m.DemandStatus === "Demanded" && Number(m.AmountPaid) === 0), bPlan.map((m) => `${m.Status}/${m.DemandStatus}/${m.AmountPaid}`).join());
    check("Its ledger entry is reversed", (await gl("CrmOnAccountPayment", oaId)).N === 0);
    check("The invoices to look at are named", d.json?.crm?.invoicesToReview?.length === 1, JSON.stringify(d.json));
    rows = await demandRows(B);
    check("Demands show the whole price to pay again", r2(rows.reduce((n, r) => n + Number(r.Missing), 0)) === r2(bms.reduce((n, m) => n + Number(m.AmountDue), 0)));
    await mode(B, "NonInvoice");
    await pay(B, r2(bms.reduce((n, m) => n + Number(m.AmountDue), 0)), "Entered again");
    check("Entered again, everything settles", (await plan(B)).every((m) => m.Status === "Paid"));
    check("The advance is released exactly once", (await advance(B)) === 0, String(await advance(B)));
    const pend = await call("POST", `/p/booking/${A.Id}/on-account`, { Amount: 500, PaymentMode: "NEFT", TransactionRef: "E2E-PEND", ReceivedDate: new Date().toISOString().slice(0, 10) });
    const pid = (await q(`SELECT TOP 1 RPPaymentID Id FROM dbo.ReceivedPayment WHERE CrmBookingId = ${A.Id} ORDER BY RPPaymentID DESC`))[0].Id;
    ok("A payment still waiting can be deleted too", pend.status < 300 ? await call("DELETE", `/rp/${pid}`) : pend);
  } catch (e) { check("Ran to the end", false, e.stack); }
  await h.finish();
})();
