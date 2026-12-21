// One maintenance bill — formatted Tax Invoice Hero, itemized charges with HSN & GST badges, and PDF export.
import { useState } from "react";
import { Text, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useQuery } from "@tanstack/react-query";
import * as Print from "expo-print";
import * as Sharing from "expo-sharing";
import { Building2, FileDown, ListChecks } from "lucide-react-native";
import { portal, isPastDue, type MaintenanceBill } from "@/api/customerPortalApi";
import { useCustomer } from "@/customer/CustomerContext";
import { Button, Divider, ErrorText, HeroSurface, ListRow, Loading, Page, Panel, Pill, Row, fmtDate, money, useOnHero } from "@/customer/ui";
import { toast } from "@/components/Toast";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import type { CustomerStackParamList } from "@/navigation/CustomerStack";

function escHtml(v: string | null | undefined) {
  return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function buildBillHtml(bill: MaintenanceBill, accentColor: string): string {
  const rows = (bill.items || [])
    .map(
      (it, idx) => `
      <tr>
        <td>${idx + 1}</td>
        <td>${escHtml(it.ChargeHeadName)}${it.HsnCode ? `<div class="sub">HSN ${escHtml(it.HsnCode)}</div>` : ""}</td>
        <td class="num">${escHtml(money(it.Rate))}</td>
        <td class="num">${Number(it.TaxPct) > 0 ? `${Number(it.TaxPct)}% (${escHtml(money(it.TaxAmount))})` : "—"}</td>
        <td class="num"><strong>${escHtml(money(it.TotalAmount))}</strong></td>
      </tr>`,
    )
    .join("");
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #111; padding: 28px; font-size: 13px; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #111; padding-bottom: 14px; margin-bottom: 18px; }
  h1 { margin: 0; font-size: 20px; letter-spacing: -0.3px; }
  .sub { font-size: 11px; color: #555; margin-top: 2px; }
  .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 20px; background: #f6f7f9; padding: 14px; border-radius: 8px; }
  .meta div span { display: block; font-size: 11px; color: #666; text-transform: uppercase; letter-spacing: 0.4px; }
  .meta div strong { font-size: 13px; color: #111; }
  table { width: 100%; border-collapse: collapse; margin-top: 10px; }
  th { text-align: left; font-size: 11px; text-transform: uppercase; color: #555; border-bottom: 1px solid #ccc; padding: 8px 6px; }
  td { border-bottom: 1px solid #eee; padding: 10px 6px; vertical-align: top; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .totals { margin-top: 18px; margin-left: auto; width: 260px; }
  .totals .trow { display: flex; justify-content: space-between; padding: 5px 0; }
  .totals .grand { border-top: 2px solid #111; margin-top: 6px; padding-top: 8px; font-size: 15px; font-weight: 700; }
  .notes { margin-top: 20px; padding: 12px; background: #f8fafc; border-left: 3px solid ${escHtml(accentColor)}; font-size: 12px; color: #333; }
</style>
</head>
<body>
  <div class="head">
    <div>
      <h1>${escHtml(bill.CompanyName || "Maintenance Bill")}</h1>
      ${bill.CompanyGstNo ? `<div class="sub">GSTIN: ${escHtml(bill.CompanyGstNo)}</div>` : ""}
    </div>
    <div style="text-align:right">
      <div style="font-size:16px;font-weight:700">${escHtml(bill.BillNo)}</div>
      <div class="sub">Bill date: ${escHtml(fmtDate(bill.BillDate))}</div>
    </div>
  </div>
  <div class="meta">
    <div><span>Unit / Block</span><strong>${escHtml([bill.UnitNo, bill.BlockName].filter(Boolean).join(" · ") || "—")}</strong></div>
    <div><span>Status</span><strong>${escHtml(bill.Status)}</strong></div>
    <div><span>Billing Period</span><strong>${bill.PeriodFrom ? `${escHtml(fmtDate(bill.PeriodFrom))} – ${escHtml(fmtDate(bill.PeriodTo))}` : "—"}</strong></div>
    <div><span>Due Date</span><strong>${escHtml(fmtDate(bill.DueDate))}</strong></div>
  </div>
  <table>
    <thead><tr><th>#</th><th>Charge Head</th><th class="num">Rate</th><th class="num">GST</th><th class="num">Amount</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div class="totals">
    <div class="trow"><span>Subtotal</span><span>${escHtml(money(bill.Subtotal))}</span></div>
    <div class="trow"><span>Total GST</span><span>${escHtml(money(bill.TotalTax))}</span></div>
    <div class="trow grand"><span>Grand Total</span><span>${escHtml(money(bill.GrandTotal))}</span></div>
  </div>
  ${bill.Notes ? `<div class="notes"><strong>Notes:</strong> ${escHtml(bill.Notes)}</div>` : ""}
</body>
</html>`;
}

export default function CustomerBillScreen({ route }: NativeStackScreenProps<CustomerStackParamList, "CustomerBill">) {
  const brand = useBrand();
  const hero = useOnHero();
  const { appId } = useCustomer();
  const [exporting, setExporting] = useState(false);
  const q = useQuery({
    queryKey: ["portal-maint-bill", appId, route.params.billId],
    queryFn: () => portal.maintenanceBill(appId as number, route.params.billId),
    enabled: appId != null,
  });
  const bill = q.data;

  const exportPdf = async () => {
    if (!bill || exporting) return;
    setExporting(true);
    try {
      const html = buildBillHtml(bill, brand.accent);
      const { uri } = await Print.printToFileAsync({ html });
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(uri, { mimeType: "application/pdf", UTI: "com.adobe.pdf", dialogTitle: bill.BillNo });
      } else {
        await Print.printAsync({ html });
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't export PDF");
    } finally {
      setExporting(false);
    }
  };

  if (q.isLoading) return <Page><Loading /></Page>;
  if (q.error || !bill) return <Page><ErrorText error={q.error} /></Page>;

  const overdue = bill.Status === "Active" && isPastDue(bill.DueDate);

  return (
    <Page onRefresh={() => q.refetch()}>
      <HeroSurface>
        <View style={{ gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: hero.secondary }}>{bill.BillNo}</Text>
            <Pill label={overdue ? "Overdue" : bill.Status} />
          </View>
          <Text adjustsFontSizeToFit numberOfLines={1} style={{ fontSize: 30, fontFamily: fonts.heading.bold, color: overdue ? brand.danger : hero.primary, fontVariant: ["tabular-nums"], letterSpacing: -0.7 }}>
            {money(bill.GrandTotal)}
          </Text>
          <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: hero.secondary }}>
            {[bill.PeriodFrom ? `${fmtDate(bill.PeriodFrom)} – ${fmtDate(bill.PeriodTo)}` : fmtDate(bill.BillDate), bill.DueDate ? `Due ${fmtDate(bill.DueDate)}` : null].filter(Boolean).join(" · ")}
          </Text>
        </View>
      </HeroSurface>

      <Panel title="Billing details" icon={Building2}>
        {bill.CompanyName  ? <Row label="From"  value={bill.CompanyName}  /> : null}
        {bill.CompanyGstNo ? <Row label="GSTIN" value={bill.CompanyGstNo} /> : null}
        <Row label="Unit"      value={[bill.UnitNo, bill.BlockName].filter(Boolean).join(" · ") || "—"} />
        <Row label="Bill date" value={fmtDate(bill.BillDate)} />
        {bill.PeriodFrom ? <Row label="Period"   value={`${fmtDate(bill.PeriodFrom)} – ${fmtDate(bill.PeriodTo)}`} /> : null}
        {bill.DueDate    ? <Row label="Due date" value={fmtDate(bill.DueDate)} tone={overdue ? brand.danger : undefined} /> : null}
      </Panel>

      <Panel title="Charges" icon={ListChecks}>
        {(bill.items || []).map((it, i) => (
          <View key={it.Id}>
            {i ? <Divider /> : null}
            <ListRow
              title={it.ChargeHeadName}
              right={money(it.TotalAmount)}
              sub={`${money(it.Rate)}${Number(it.TaxPct) > 0 ? ` + GST ${Number(it.TaxPct)}% (${money(it.TaxAmount)})` : ""}${it.HsnCode ? ` · HSN ${it.HsnCode}` : ""}`}
            />
          </View>
        ))}
        <Divider />
        <Row label="Subtotal" value={money(bill.Subtotal)} />
        <Row label="GST"      value={money(bill.TotalTax)} />
        <View style={{ height: 1, backgroundColor: brand.accentBorder }} />
        <Row label="Total"    value={money(bill.GrandTotal)} strong tone={overdue ? brand.danger : brand.accent} />
        {bill.Notes ? (
          <View style={{ padding: 12, borderRadius: 12, backgroundColor: brand.accentSoft, borderWidth: 1, borderColor: brand.accentBorder, gap: 2 }}>
            <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: brand.accent }}>NOTES</Text>
            <Text style={{ fontSize: 13.5, fontFamily: fonts.body.regular, color: brand.textPrimary }}>{bill.Notes}</Text>
          </View>
        ) : null}
      </Panel>

      <Button label={exporting ? "Preparing PDF…" : "Download / Share Bill PDF"} icon={FileDown} busy={exporting} onPress={exportPdf} />
    </Page>
  );
}
