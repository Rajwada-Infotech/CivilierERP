import React, { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileText,
  History,
  Info,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Upload,
  Users,
  XCircle,
} from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { useCanApprove } from "@/hooks/useCanApprove";
import { useUrlParam } from "@/hooks/useUrlParam";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { translateError } from "@/lib/translateError";
import { useSheetAsk } from "@/components/sheet/SheetAsk";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DateInput } from "@/components/ui/date-input";
import { SearchableSelect } from "@/components/SearchableSelect";
import { fmtRupees } from "@/components/crm/FinancialStatusBar";
import {
  CrmGrid,
  CrmRowMenu,
  GridColumnChooser,
  GridSearch,
  GridStatusPill,
  GridTabs,
  exportGrid,
  useGridPrefs,
  GRID_BTN,
  GRID_BTN_BRAND,
  GRID_CARD,
  GRID_INPUT,
  GRID_LABEL,
  type GridCol,
} from "@/components/crm/CrmDataTable";
import type { CrmSort } from "@/hooks/useCrmListState";
import { BAND_DOT, CollectionBar, MoneyBand } from "./payments/parts";
import { localDay } from "./salesDeed/config";

// Ownership Changes — after a property's sale deed is registered it is its
// owner's; if they sell it on, the sale is between owners and we only RECORD
// the new owner from their own registered sale deed. Once approved, the booking
// moves to the new owner, so maintenance, service tickets and the portal
// follow them.

const API = "/api/crm/ownership-changes";
const fmtMoney = (n: any) => (n == null ? "—" : fmtRupees(Number(n)));
const fmtDate = (d: any) =>
  d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";

const STATUS_LABEL: Record<string, string> = {
  Draft: "Being prepared",
  Pending: "Waiting for approval",
  Rejected: "Sent back",
  Approved: "Owner changed",
  Cancelled: "Cancelled",
};

const BTN_DANGER =
  "inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-lg border border-destructive/40 bg-destructive/10 text-xs font-medium text-destructive hover:bg-destructive/15 disabled:opacity-45 whitespace-nowrap";

const SECTION_CARD = "rounded-xl border border-border bg-card p-4 sm:p-5 space-y-3.5";
const SECTION_TITLE = "text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-2";

function OwnershipPill({ status }: { status: string }) {
  const label = STATUS_LABEL[status] || status;
  if (status === "Approved") return <GridStatusPill status="Completed" label={label} />;
  if (status === "Rejected" || status === "Cancelled") return <GridStatusPill status="Cancelled" label={label} />;
  if (status === "Pending") return <GridStatusPill status="Pending" label={label} />;
  return <GridStatusPill status="Draft" label={label} />;
}

async function send(method: string, url: string, body?: any) {
  const r = await fetchWithAuth(
    url,
    body instanceof FormData
      ? { method, body }
      : { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined },
  );
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "The request could not be completed. Please try again.");
  return j;
}

/** New record: the conveyed property and its new owner. */
function NewDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: number) => void }) {
  const [bookingId, setBookingId] = useState("");
  const [toId, setToId] = useState("");
  const [busy, setBusy] = useState(false);
  const { data: bookings = [] } = useQuery<any[]>({
    queryKey: ["crm-ownership-eligible"],
    queryFn: () => send("GET", `${API}/eligible-bookings`),
    enabled: open,
  });
  const { data: customers = [] } = useQuery<any[]>({
    queryKey: ["crm-customers-dropdown"],
    queryFn: () => send("GET", "/api/crm/customers"),
    enabled: open,
    staleTime: 60_000,
  });
  const chosen = bookings.find((b) => String(b.BookingId) === bookingId);
  useEffect(() => {
    if (!open) {
      setBookingId("");
      setToId("");
    }
  }, [open]);

  const create = async () => {
    if (!bookingId) return toast.warning("Choose the property");
    if (!toId) return toast.warning("Choose the new owner");
    setBusy(true);
    try {
      const r = await send("POST", API, { BookingId: Number(bookingId), ToCustomerId: Number(toId) });
      onCreated(r.Id);
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg rounded-2xl border border-border bg-card p-6 gap-4 shadow-2xl">
        <DialogHeader>
          <DialogTitle className="text-lg font-bold">Record a New Owner</DialogTitle>
          <DialogDescription className="text-xs">
            Record post-conveyance ownership transfer from the new owner&apos;s registered sale deed.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="rounded-xl border border-border bg-muted/20 p-3 text-xs text-muted-foreground flex gap-2.5">
            <Info size={14} className="shrink-0 mt-0.5 text-primary" />
            <span>
              Only properties whose sale deed is registered are listed. Before that, a change of owner is a resale — open a case in{" "}
              <b>Resale → Resale Cases</b>.
            </span>
          </div>
          <div>
            <label className={`block mb-1 ${GRID_LABEL}`}>Property *</label>
            <SearchableSelect
              value={bookingId}
              onChange={setBookingId}
              placeholder="Choose the property"
              searchPlaceholder="Search booking, unit or owner…"
              options={bookings
                .filter((b) => !b.OpenChangeNo)
                .map((b) => ({
                  value: String(b.BookingId),
                  label: `${b.Property} · ${b.BookingNo} · ${b.CustomerName}${b.ProjectName ? ` · ${b.ProjectName}` : ""}`,
                }))}
            />
            {bookings.some((b) => b.OpenChangeNo) && (
              <p className="mt-1 text-[0.6875rem] text-muted-foreground">Properties with a record already open aren&apos;t listed.</p>
            )}
          </div>
          {chosen && (
            <div className="rounded-xl border border-border bg-muted/15 px-3 py-2.5 text-xs">
              Current owner: <b className="text-foreground">{chosen.CustomerName}</b>
              {chosen.Mobile ? <span className="text-muted-foreground"> · {chosen.Mobile}</span> : null}
            </div>
          )}
          <div>
            <label className={`block mb-1 ${GRID_LABEL}`}>New owner *</label>
            <SearchableSelect
              value={toId}
              onChange={setToId}
              placeholder="Choose the new owner"
              searchPlaceholder="Search name, mobile or customer no…"
              options={customers
                .filter((c: any) => !chosen || c.Id !== chosen.CustomerId)
                .map((c: any) => ({
                  value: String(c.Id),
                  label: [c.CustomerName, c.Mobile, c.CustomerNo].filter(Boolean).join(" · "),
                }))}
            />
            <p className="mt-1 text-[0.6875rem] text-muted-foreground">
              Not listed? Add them in{" "}
              <a href="/crm/customers" target="_blank" rel="noreferrer" className="text-primary underline underline-offset-2">
                Customers
              </a>{" "}
              first.
            </p>
          </div>
        </div>
        <DialogFooter className="gap-2 pt-2 border-t border-border">
          <button type="button" onClick={onClose} className={GRID_BTN}>
            Close
          </button>
          <button type="button" onClick={create} disabled={busy} className={GRID_BTN_BRAND}>
            {busy && <Loader2 size={13} className="animate-spin" />}
            {busy ? "Creating…" : "Create"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Detail({
  id,
  canEdit,
  onChanged,
  onBack,
}: {
  id: number;
  canEdit: boolean;
  onChanged: () => void;
  onBack: () => void;
}) {
  const ask = useSheetAsk();
  const qc = useQueryClient();
  const { data: o, isLoading, isError, error } = useQuery<any>({
    queryKey: ["crm-ownership-change", id],
    queryFn: () => send("GET", `${API}/${id}`),
  });
  const { data: customers = [] } = useQuery<any[]>({
    queryKey: ["crm-customers-dropdown"],
    queryFn: () => send("GET", "/api/crm/customers"),
    staleTime: 60_000,
  });
  const { data: log = [] } = useQuery<any[]>({
    queryKey: ["crm-ownership-change-log", id],
    queryFn: () => send("GET", `${API}/${id}/history`),
  });
  const [f, setF] = useState<any>(null);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    if (o) {
      setF({
        ToCustomerId: String(o.ToCustomerId || ""),
        DeedNo: o.DeedNo || "",
        DeedDate: o.DeedDate ? String(o.DeedDate).slice(0, 10) : "",
        RegOffice: o.RegOffice || "",
        ConsiderationValue: o.ConsiderationValue ?? "",
        Notes: o.Notes || "",
      });
    }
  }, [o]);

  const canApprove = useCanApprove("crm-ownership-changes", id, o?.Status === "Pending");

  if (isLoading) {
    return (
      <div className={`${GRID_CARD} p-12 grid place-items-center text-muted-foreground`}>
        <Loader2 className="animate-spin" />
      </div>
    );
  }
  if (isError || !o || !f) {
    return (
      <div className={`${GRID_CARD} p-8 text-center space-y-3`}>
        <p className="text-sm text-destructive">{(error as any)?.message || "Ownership change record not found"}</p>
        <button type="button" onClick={onBack} className={GRID_BTN}>
          <ArrowLeft size={13} /> Back to Ownership Changes
        </button>
      </div>
    );
  }

  const editable = canEdit && ["Draft", "Rejected"].includes(o.Status);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["crm-ownership-change", id] });
    qc.invalidateQueries({ queryKey: ["crm-ownership-change-log", id] });
    onChanged();
  };
  const run = async (key: string, fn: () => Promise<any>, ok: string) => {
    setBusy(key);
    try {
      await fn();
      toast.success(ok);
      setNote("");
      refresh();
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setBusy("");
    }
  };
  const save = () =>
    run("save", () => send("PUT", `${API}/${id}`, { ...f, ToCustomerId: f.ToCustomerId ? Number(f.ToCustomerId) : null }), "Saved");
  const uploadDeed = (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return run("upload", () => send("POST", `${API}/${id}/deed`, fd), "Sale deed copy attached");
  };
  const openDeed = async () => {
    const r = await fetchWithAuth(`${API}/${id}/deed`);
    if (!r.ok) return toast.error("Couldn't open the deed copy");
    const u = URL.createObjectURL(await r.blob());
    window.open(u, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(u), 60_000);
  };

  const dirty =
    f.ToCustomerId !== String(o.ToCustomerId || "") ||
    f.DeedNo !== (o.DeedNo || "") ||
    f.DeedDate !== (o.DeedDate ? String(o.DeedDate).slice(0, 10) : "") ||
    f.RegOffice !== (o.RegOffice || "") ||
    String(f.ConsiderationValue ?? "") !== String(o.ConsiderationValue ?? "") ||
    f.Notes !== (o.Notes || "");

  const kyc = o.ToCustomerId ? `/crm/customers?customerId=${o.ToCustomerId}` : undefined;
  const checks: [string, boolean, string?][] = [
    ["New owner chosen", !!o.ToCustomerId],
    ["New owner's PAN on file", !!o.ToPan, kyc],
    ...(!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(String(o.ToPan || "").toUpperCase()) || String(o.ToPan).toUpperCase()[3] === "P"
      ? [["New owner's Aadhaar on file", !!o.ToAadhaar, kyc] as [string, boolean, string?]]
      : []),
    ["New owner's address on file", !!o.ToAddress, kyc],
    ["New owner's application opened (co-owners go on it)", !!o.ToApplicationId],
    ["Sale deed's registration number", !!o.DeedNo],
    ["Sale deed's date", !!o.DeedDate],
    ["Registration office", !!o.RegOffice],
    ["Copy of the registered sale deed", !!o.FileName],
  ];
  const ready = checks.every(([, ok]) => ok);

  const bannerTone =
    o.Status === "Approved"
      ? "success"
      : o.Status === "Rejected" || o.Status === "Cancelled"
        ? "error"
        : "action";

  const banner =
    o.Status === "Approved"
      ? `${o.ToName} is now the owner — since ${fmtDate(o.ApprovedAt)}. Maintenance, service tickets and the portal follow them.`
      : o.Status === "Pending"
        ? "Waiting for approval — here or in the Approval Inbox."
        : o.Status === "Cancelled"
          ? `Cancelled — ${o.RejectionNote || "No remarks"}`
          : o.Status === "Rejected"
            ? `Sent back: ${o.RejectionNote || "—"}. Fix it and send it again.`
            : ready
              ? "Everything is in — send it for approval."
              : "Complete the checklist on the right — the new owner's KYC and application, the sale deed's details and its registered copy — then send it for approval.";

  return (
    <div className="space-y-4">
      {ask.node}

      {/* Workspace Header */}
      <div className="rounded-2xl border border-border bg-card p-5 space-y-4 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={onBack} className={`${GRID_BTN} h-7 px-2.5`}>
                <ArrowLeft size={12} /> Ownership Changes
              </button>
              <span className="inline-flex items-center h-5 px-2 rounded-full bg-primary/10 text-primary text-[0.6875rem] font-semibold">
                Post-Conveyance Transfer
              </span>
            </div>
            <h1 className="text-xl font-bold tracking-tight text-foreground">
              {o.Property}
              {o.ProjectName ? <span className="font-normal text-muted-foreground"> · {o.ProjectName}</span> : null}
            </h1>
            <p className="text-xs text-muted-foreground tabular-nums flex flex-wrap items-center gap-x-2">
              <span className="font-mono font-semibold text-foreground">{o.ChangeNo}</span>
              <span>·</span>
              <span className="font-mono">{o.BookingNo}</span>
              <span>·</span>
              <span>
                {o.FromName} → {o.ToName || "—"}
              </span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <OwnershipPill status={o.Status} />
            {o.BookingId && (
              <Link to={`/crm/bookings?bookingId=${o.BookingId}`} className={GRID_BTN}>
                Booking {o.BookingNo} <ExternalLink size={12} />
              </Link>
            )}
          </div>
        </div>

        <div
          className={`flex items-center gap-2.5 rounded-xl border px-4 py-3 text-xs sm:text-sm font-medium ${
            bannerTone === "error"
              ? "border-destructive/30 bg-destructive/10 text-destructive"
              : bannerTone === "success"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "border-amber-500/30 bg-amber-500/10 text-foreground"
          }`}
        >
          {bannerTone === "error" ? (
            <AlertCircle size={15} className="shrink-0" />
          ) : bannerTone === "success" ? (
            <CheckCircle2 size={15} className="shrink-0" />
          ) : (
            <ArrowRight size={15} className="shrink-0 text-amber-600 dark:text-amber-400" />
          )}
          <span>{banner}</span>
        </div>
      </div>

      {/* Main 2-column Body */}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px] items-start">
        <div className={SECTION_CARD}>
          <div className={SECTION_TITLE}>
            <FileText size={13} /> New Owner&apos;s Registered Sale Deed
          </div>

          <div>
            <label className={`block mb-1 ${GRID_LABEL}`}>New owner</label>
            {editable && !o.ToApplicationId ? (
              <SearchableSelect
                value={f.ToCustomerId}
                onChange={(v) => setF({ ...f, ToCustomerId: v })}
                placeholder="Choose the new owner"
                searchPlaceholder="Search name, mobile or customer no…"
                options={customers
                  .filter((c: any) => c.Id !== o.FromCustomerId)
                  .map((c: any) => ({
                    value: String(c.Id),
                    label: [c.CustomerName, c.Mobile, c.CustomerNo].filter(Boolean).join(" · "),
                  }))}
              />
            ) : (
              <div className="text-sm font-medium text-foreground">
                {o.ToName}
                {o.ToMobile ? <span className="text-muted-foreground font-normal"> · {o.ToMobile}</span> : ""}
              </div>
            )}
            {editable && o.ToApplicationId && (
              <p className="mt-1 text-[0.6875rem] text-muted-foreground">
                Their application is open, so the new owner is fixed — cancel this record to name someone else.
              </p>
            )}
          </div>

          <div className="rounded-xl border border-border bg-muted/15 p-3.5 flex flex-wrap items-center gap-2.5 text-xs">
            <Users size={14} className="text-muted-foreground shrink-0" />
            {o.ToApplicationId ? (
              <>
                <span className="flex-1 text-foreground">
                  Application <b className="tabular-nums font-mono">{o.ToApplicationNo}</b> ·{" "}
                  {o.CoOwnerCount ? `${o.CoOwnerCount} co-owner${o.CoOwnerCount > 1 ? "s" : ""}` : "no co-owners"}
                </span>
                <Link to={`/crm/applications?id=${o.ToApplicationId}`} target="_blank" className={GRID_BTN}>
                  Add co-owners / KYC <ExternalLink size={11} />
                </Link>
              </>
            ) : (
              <>
                <span className="flex-1 text-muted-foreground">
                  The new owner&apos;s application takes the property when approved. Open it to add any co-owners named on the sale deed.
                </span>
                {editable && (
                  <button
                    type="button"
                    disabled={!!busy || dirty}
                    title={dirty ? "Save your changes first" : undefined}
                    onClick={() => run("app", () => send("PUT", `${API}/${id}/owner-application`), "Application opened")}
                    className={GRID_BTN_BRAND}
                  >
                    {busy === "app" && <Loader2 size={12} className="animate-spin" />}
                    {busy === "app" ? "Opening…" : "Open application"}
                  </button>
                )}
              </>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={`block mb-1 ${GRID_LABEL}`}>Registration number</label>
              <input
                disabled={!editable}
                value={f.DeedNo}
                onChange={(e) => setF({ ...f, DeedNo: e.target.value })}
                placeholder="e.g. I-1902-04567/2026"
                className={`${GRID_INPUT} h-9 disabled:opacity-60`}
              />
            </div>
            <div>
              <label className={`block mb-1 ${GRID_LABEL}`}>Date registered</label>
              <DateInput
                disabled={!editable}
                max={localDay()}
                value={f.DeedDate}
                onChange={(e: any) => setF({ ...f, DeedDate: e.target.value })}
                className={`${GRID_INPUT} h-9 disabled:opacity-60`}
              />
            </div>
            <div>
              <label className={`block mb-1 ${GRID_LABEL}`}>Registration office</label>
              <input
                disabled={!editable}
                value={f.RegOffice}
                onChange={(e) => setF({ ...f, RegOffice: e.target.value })}
                placeholder="Sub-Registrar's office"
                className={`${GRID_INPUT} h-9 disabled:opacity-60`}
              />
            </div>
            <div>
              <label className={`block mb-1 ${GRID_LABEL}`}>Sale value (as on the deed, optional)</label>
              <input
                disabled={!editable}
                type="number"
                min={0}
                value={f.ConsiderationValue}
                onChange={(e) => setF({ ...f, ConsiderationValue: e.target.value })}
                className={`${GRID_INPUT} h-9 tabular-nums disabled:opacity-60`}
              />
            </div>
          </div>

          <div>
            <label className={`block mb-1 ${GRID_LABEL}`}>Notes</label>
            <textarea
              disabled={!editable}
              value={f.Notes}
              onChange={(e) => setF({ ...f, Notes: e.target.value })}
              rows={2}
              className="w-full rounded-lg border border-border bg-card px-3 py-2 text-xs text-foreground outline-none focus:border-primary disabled:opacity-60"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border">
            {o.FileName ? (
              <button type="button" onClick={openDeed} className={GRID_BTN}>
                <FileText size={13} /> {o.FileName}
              </button>
            ) : (
              <span className="text-xs text-muted-foreground">No deed copy attached yet.</span>
            )}
            {editable && (
              <label className={`${GRID_BTN} cursor-pointer`}>
                <Upload size={13} /> {busy === "upload" ? "Uploading…" : o.FileName ? "Replace copy" : "Attach registered copy"}
                <input
                  type="file"
                  accept="application/pdf,image/*"
                  className="hidden"
                  onChange={(e) => {
                    const x = e.target.files?.[0];
                    e.target.value = "";
                    if (x) uploadDeed(x);
                  }}
                />
              </label>
            )}
            {editable && (
              <button type="button" onClick={save} disabled={!dirty || !!busy} className={`${GRID_BTN_BRAND} ml-auto`}>
                {busy === "save" && <Loader2 size={13} className="animate-spin" />}
                {busy === "save" ? "Saving…" : "Save changes"}
              </button>
            )}
          </div>
        </div>

        {/* Right Sidebar: Checklist, Approval / Cancel, Audit Meta */}
        <aside className="space-y-4">
          <div className={SECTION_CARD}>
            <div className={SECTION_TITLE}>
              <ShieldCheck size={13} /> Readiness Checklist
            </div>
            <ul className="space-y-2.5">
              {checks.map(([t, ok, to]) => (
                <li key={t} className={`flex items-start gap-2 text-xs ${ok ? "text-foreground" : "text-muted-foreground"}`}>
                  {ok ? (
                    <span className="mt-0.5 w-4 h-4 shrink-0 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 grid place-items-center">
                      <Check size={10} />
                    </span>
                  ) : (
                    <span className="mt-0.5 w-4 h-4 shrink-0 rounded-full border-2 border-border" />
                  )}
                  <span className="flex-1 leading-snug">{t}</span>
                  {!ok && to && (
                    <Link to={to} target="_blank" className="text-primary hover:underline inline-flex items-center gap-0.5 shrink-0">
                      Fix <ExternalLink size={10} />
                    </Link>
                  )}
                </li>
              ))}
            </ul>
            {editable && (
              <button
                type="button"
                disabled={!ready || dirty || !!busy}
                title={dirty ? "Save your changes first" : undefined}
                onClick={() => run("submit", () => send("PUT", `${API}/${id}/submit`), "Sent for approval")}
                className={`${GRID_BTN_BRAND} w-full h-9`}
              >
                {busy === "submit" && <Loader2 size={13} className="animate-spin" />}
                {busy === "submit" ? "Sending…" : o.Status === "Rejected" ? "Send again" : "Send for approval"}
              </button>
            )}
          </div>

          {canEdit && ["Draft", "Rejected", "Pending"].includes(o.Status) && (
            <div className={SECTION_CARD}>
              <div className={SECTION_TITLE}>{o.Status === "Pending" ? "Approve or Send Back" : "Cancel Record"}</div>
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={2}
                placeholder={o.Status === "Pending" ? "Remarks (required to send back or cancel)" : "Why it is being cancelled"}
                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-xs text-foreground outline-none focus:border-primary"
              />
              {o.Status === "Pending" && canApprove && (
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={!!busy}
                    onClick={() => run("approve", () => send("PUT", `${API}/${id}/approve`, { note }), "Approved")}
                    className={`${GRID_BTN_BRAND} flex-1 h-9`}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    disabled={!!busy || !note.trim()}
                    onClick={() => run("reject", () => send("PUT", `${API}/${id}/reject`, { note }), "Sent back")}
                    className={`${GRID_BTN} flex-1 h-9`}
                  >
                    Send back
                  </button>
                </div>
              )}
              <button
                type="button"
                disabled={!!busy || !note.trim()}
                onClick={async () => {
                  if (await ask.confirm(`Cancel ${o.ChangeNo}?`, { okLabel: "Cancel record", cancelLabel: "Keep it", danger: true })) {
                    run("cancel", () => send("PUT", `${API}/${id}/cancel`, { note }), "Cancelled");
                  }
                }}
                className={`${BTN_DANGER} w-full h-8`}
              >
                <XCircle size={12} /> Cancel this record
              </button>
            </div>
          )}

          <div className={`${SECTION_CARD} text-xs space-y-2`}>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Entered by</span>
              <span className="font-medium text-foreground">{o.CreatedByName || "—"}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Created on</span>
              <span className="tabular-nums text-foreground">{fmtDate(o.CreatedAt)}</span>
            </div>
            {o.SubmittedAt && (
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Sent for approval</span>
                <span className="tabular-nums text-foreground">{fmtDate(o.SubmittedAt)}</span>
              </div>
            )}
            {o.ApprovedAt && (
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Approved by</span>
                <span className="font-medium text-foreground">{o.ApprovedByName || "—"}</span>
              </div>
            )}
            {o.ConsiderationValue != null && (
              <div className="flex justify-between gap-2 pt-2 border-t border-border">
                <span className="text-muted-foreground">Sale value</span>
                <span className="font-semibold tabular-nums text-foreground">{fmtMoney(o.ConsiderationValue)}</span>
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* History */}
      <div className={GRID_CARD}>
        <div className="px-4 py-3 border-b border-border flex items-center gap-2">
          <History size={14} className="text-muted-foreground" />
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">History</span>
        </div>
        {!log.length ? (
          <p className="p-4 text-xs text-muted-foreground">Nothing recorded yet.</p>
        ) : (
          <ol className="divide-y divide-border">
            {log.map((l) => (
              <li key={l.Id} className="flex flex-wrap items-center gap-3 text-xs px-4 py-3">
                <span className="inline-flex items-center gap-1.5 text-muted-foreground tabular-nums shrink-0 w-44">
                  <Clock size={12} />
                  {new Date(l.CreatedAt).toLocaleString("en-IN", {
                    day: "numeric",
                    month: "short",
                    year: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </span>
                <span className="flex-1 min-w-[200px] text-foreground">
                  <b className="font-medium">{l.Action}</b>
                  {l.Remarks ? <span className="text-muted-foreground"> — {l.Remarks}</span> : null}
                </span>
                <span className="text-muted-foreground shrink-0">{l.UserName || ""}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

type Filter = "all" | "prep" | "pending" | "approved" | "cancelled";

const CrmOwnershipChanges: React.FC = () => {
  const qc = useQueryClient();
  const rights = usePageRights("crm-ownership-changes");
  const [sp, setSp] = useSearchParams();
  const selected = sp.get("id") ? Number(sp.get("id")) : null;

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useUrlParam<Filter>("filter", "all", ["all", "prep", "pending", "approved", "cancelled"]);
  const [sort, setSort] = useState<CrmSort>({ key: "ChangeNo", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [creating, setCreating] = useState(false);

  const { data = [], isLoading, isError, error, isFetching } = useQuery<any[]>({
    queryKey: ["crm-ownership-changes"],
    queryFn: () => send("GET", API),
    staleTime: 30_000,
  });

  const groups = useMemo(
    () => ({
      all: data,
      prep: data.filter((d) => ["Draft", "Rejected"].includes(d.Status)),
      pending: data.filter((d) => d.Status === "Pending"),
      approved: data.filter((d) => d.Status === "Approved"),
      cancelled: data.filter((d) => d.Status === "Cancelled"),
    }),
    [data],
  );

  const filtered = useMemo(() => {
    const t = search.trim().toLowerCase();
    const rows = groups[filter];
    return t
      ? rows.filter((d) =>
          [d.ChangeNo, d.Property, d.BookingNo, d.FromName, d.ToName, d.DeedNo].some((v) =>
            String(v || "").toLowerCase().includes(t),
          ),
        )
      : rows;
  }, [groups, filter, search]);

  const sorted = useMemo(() => {
    const arr = [...filtered];
    const dir = sort.dir === "asc" ? 1 : -1;
    arr.sort((a: any, b: any) => {
      const av = String(a[sort.key] ?? "").toLowerCase();
      const bv = String(b[sort.key] ?? "").toLowerCase();
      if (av < bv) return -1 * dir;
      if (av > bv) return 1 * dir;
      return (b.Id - a.Id) * dir;
    });
    return arr;
  }, [filtered, sort]);

  const paged = useMemo(() => {
    const start = (page - 1) * pageSize;
    return sorted.slice(start, start + pageSize);
  }, [sorted, page, pageSize]);

  const pick = (id: number) =>
    setSp(
      (p) => {
        p.set("id", String(id));
        return p;
      },
      { replace: false },
    );

  const clearSelection = () =>
    setSp(
      (p) => {
        p.delete("id");
        return p;
      },
      { replace: true },
    );

  const reload = () => {
    qc.invalidateQueries({ queryKey: ["crm-ownership-changes"] });
    qc.invalidateQueries({ queryKey: ["crm-ownership-eligible"] });
    qc.invalidateQueries({ queryKey: ["crm-bookings"] });
    qc.invalidateQueries({ queryKey: ["crm-dashboard"] });
  };

  const toggleSort = (key: string) => {
    setPage(1);
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  };

  const columns: GridCol<any>[] = useMemo(
    () => [
      {
        id: "change",
        label: "Record",
        sortKey: "ChangeNo",
        csv: (d) => d.ChangeNo,
        cell: (d) => (
          <div className="py-0.5 space-y-0.5">
            <div className="font-mono text-xs font-semibold text-primary">{d.ChangeNo}</div>
            {d.BookingNo && <div className="font-mono text-[0.6875rem] text-muted-foreground">{d.BookingNo}</div>}
          </div>
        ),
      },
      {
        id: "owners",
        label: "Ownership Transfer",
        sortKey: "FromName",
        csv: (d) => `${d.FromName || ""} -> ${d.ToName || ""}`,
        cell: (d) => (
          <div className="py-0.5 text-xs font-medium text-foreground">
            {d.FromName || "—"} <span className="text-muted-foreground font-normal">→ {d.ToName || "—"}</span>
          </div>
        ),
      },
      {
        id: "property",
        label: "Property",
        sortKey: "Property",
        csv: (d) => d.Property || "",
        cell: (d) => <span className="text-xs font-medium text-foreground">{d.Property || "—"}</span>,
      },
      {
        id: "deed",
        label: "Sale Deed",
        sortKey: "DeedNo",
        csv: (d) => d.DeedNo || "Not entered",
        cell: (d) =>
          d.DeedNo ? (
            <span className="font-mono text-xs text-foreground">{d.DeedNo}</span>
          ) : (
            <span className="text-xs text-muted-foreground">Not entered</span>
          ),
      },
      {
        id: "status",
        label: "Status",
        sortKey: "Status",
        csv: (d) => STATUS_LABEL[d.Status] || d.Status,
        cell: (d) => <OwnershipPill status={d.Status} />,
      },
      {
        id: "actions",
        label: "",
        locked: true,
        align: "right",
        cell: (d) => (
          <div className="inline-flex items-center gap-1.5 justify-end" onClick={(e) => e.stopPropagation()}>
            <button type="button" onClick={() => pick(d.Id)} className={GRID_BTN}>
              Open <ArrowRight size={12} />
            </button>
            <CrmRowMenu items={[{ label: "Open record", icon: FileText, onClick: () => pick(d.Id) }]} />
          </div>
        ),
      },
    ],
    [],
  );

  const [prefs, setPrefs] = useGridPrefs("crm-ownership-changes", columns);

  if (selected) {
    return (
      <div className="p-4 sm:p-6 max-w-[1400px] mx-auto space-y-5">
        <Breadcrumbs items={[{ label: "CRM" }, { label: "Resale" }, { label: "Ownership Changes", path: "/crm/ownership-changes" }]} />
        <Detail key={selected} id={selected} canEdit={rights.canEdit} onChanged={reload} onBack={clearSelection} />
      </div>
    );
  }

  const totalCount = groups.all.length;
  const approvedPct = totalCount > 0 ? Math.round((groups.approved.length / totalCount) * 100) : 0;

  return (
    <div className="p-4 sm:p-6 max-w-[1400px] mx-auto space-y-5">
      <Breadcrumbs items={[{ label: "CRM" }, { label: "Resale" }, { label: "Ownership Changes" }]} />

      <MoneyBand
        eyebrow="CRM · Resale"
        title="Ownership Changes"
        sub="Record a new owner after conveyance from their own registered sale deed. Once approved, the booking — with maintenance, tickets and portal — moves to them."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={reload} disabled={isFetching} className={GRID_BTN} aria-label="Refresh ownership changes">
              <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} /> Refresh
            </button>
            {rights.canCreate && (
              <button type="button" onClick={() => setCreating(true)} className={GRID_BTN_BRAND}>
                <Plus size={13} /> Record a new owner
              </button>
            )}
          </div>
        }
        lead={totalCount > 0 ? `${approvedPct}%` : "0"}
        leadNote={
          totalCount > 0
            ? `${groups.approved.length} owner changed out of ${totalCount} record${totalCount === 1 ? "" : "s"}`
            : "No ownership changes yet"
        }
        bar={
          <CollectionBar
            onDark
            due={totalCount || 1}
            collected={groups.approved.length}
            finance={groups.pending.length}
            recorded={groups.prep.length}
          />
        }
        figures={[
          {
            label: "Records",
            value: isLoading ? "…" : String(groups.all.length),
            note: "New owners after conveyance",
            dot: BAND_DOT.recorded,
          },
          {
            label: "Being prepared",
            value: isLoading ? "…" : String(groups.prep.length),
            note: `${data.filter((d) => d.Status === "Rejected").length} sent back`,
            dot: BAND_DOT.notDue,
          },
          {
            label: "Waiting",
            value: isLoading ? "…" : String(groups.pending.length),
            note: "In the Approval Inbox",
            dot: BAND_DOT.finance,
          },
          {
            label: "Owner changed",
            value: isLoading ? "…" : String(groups.approved.length),
            note: `${groups.cancelled.length} cancelled`,
            dot: BAND_DOT.collected,
          },
        ]}
      />

      <div className={GRID_CARD}>
        <GridTabs
          label="Ownership change status"
          active={filter}
          onChange={(k) => {
            setFilter(k as Filter);
            setPage(1);
          }}
          tabs={[
            { key: "all", label: "All records", count: groups.all.length },
            { key: "prep", label: "Being prepared", count: groups.prep.length },
            { key: "pending", label: "Waiting", count: groups.pending.length },
            { key: "approved", label: "Owner changed", count: groups.approved.length },
            { key: "cancelled", label: "Cancelled", count: groups.cancelled.length },
          ]}
        />

        <div className="px-4 py-3 border-b border-border flex flex-wrap items-center gap-2.5">
          <GridSearch
            value={search}
            onChange={(v) => {
              setSearch(v);
              setPage(1);
            }}
            placeholder="Search property, owner, deed no…"
          />
          <div className="ml-auto flex items-center gap-2">
            <GridColumnChooser cols={columns} prefs={prefs} onChange={setPrefs} />
            <button
              type="button"
              onClick={() => exportGrid(sorted, columns, "crm-ownership-changes.csv")}
              disabled={!sorted.length}
              className={GRID_BTN}
            >
              <Download size={13} /> Export
            </button>
          </div>
        </div>

        <CrmGrid
          cols={columns}
          prefs={prefs}
          onPrefs={setPrefs}
          rows={paged}
          rowKey={(d) => d.Id}
          loading={isLoading}
          fetching={isFetching}
          error={isError ? (error as Error)?.message || "Couldn't load ownership changes" : null}
          onRetry={reload}
          sort={sort}
          onSort={toggleSort}
          onRowClick={(d) => pick(d.Id)}
          page={page}
          pageSize={pageSize}
          total={sorted.length}
          onPage={setPage}
          onPageSize={(n) => {
            setPageSize(n);
            setPage(1);
          }}
          empty={data.length ? "No record matches." : "No ownership changes yet."}
          mobileCardRenderer={(d) => (
            <div
              onClick={() => pick(d.Id)}
              className="rounded-xl border border-border bg-card p-4 space-y-2.5 cursor-pointer hover:border-primary/40 transition-colors"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-mono text-xs font-semibold text-primary">{d.ChangeNo}</div>
                  <div className="text-sm font-medium text-foreground mt-0.5">
                    {d.FromName || "—"} → {d.ToName || "—"}
                  </div>
                </div>
                <OwnershipPill status={d.Status} />
              </div>
              <div className="text-xs text-muted-foreground">
                {d.Property || "—"} · {d.DeedNo ? `Sale deed ${d.DeedNo}` : "Sale deed details not in yet"}
              </div>
            </div>
          )}
        />
      </div>

      <NewDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(id) => {
          setCreating(false);
          reload();
          pick(id);
        }}
      />
    </div>
  );
};

export default CrmOwnershipChanges;
