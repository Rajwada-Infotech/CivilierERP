import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Eye,
  FileText,
  Landmark,
  Loader2,
  ScrollText,
  ShieldCheck,
  Upload,
  UserCheck,
  XCircle,
} from "lucide-react";
import { useSheetAsk } from "@/components/sheet/SheetAsk";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { useCanApprove } from "@/hooks/useCanApprove";
import { DateInput } from "@/components/ui/date-input";
import { fmtRupees } from "@/components/crm/FinancialStatusBar";
import { StepBar, type StepBarState } from "@/components/crm/StepBar";
import {
  GRID_BTN,
  GRID_BTN_BRAND,
  GRID_CARD,
  GRID_INPUT,
  GRID_LABEL,
  GridStatusPill,
  GridTabs,
} from "@/components/crm/CrmDataTable";
import { localDay } from "./salesDeed/config";

const API = "/api/crm/transfer-deeds";
type Tab = "Overview" | "Documents" | "Legal & Approval" | "Stamp Duty" | "Registry" | "History";
const TABS: Tab[] = ["Overview", "Documents", "Legal & Approval", "Stamp Duty", "Registry", "History"];

const STEP_TAB: Record<string, Tab> = {
  papers: "Documents",
  legal: "Legal & Approval",
  parties: "Legal & Approval",
  date: "Legal & Approval",
  duty: "Stamp Duty",
  executed: "Legal & Approval",
  registry: "Registry",
};

const DOC_WORD: Record<string, string> = {
  Requested: "Not uploaded",
  Uploaded: "To verify",
  Verified: "Verified",
  Rejected: "Rejected",
};

const money = (n: any) => (n == null ? "—" : fmtRupees(Number(n)));
const when = (d: any) =>
  d
    ? new Date(d).toLocaleString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";

const BTN_DANGER =
  "inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-lg border border-destructive/40 bg-destructive/10 text-xs font-medium text-destructive hover:bg-destructive/15 disabled:opacity-45 whitespace-nowrap";

const SECTION_CARD = "rounded-xl border border-border bg-card p-4 sm:p-5 space-y-3.5";
const SECTION_TITLE = "text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-2";

function DeedPill({ status, label }: { status: string; label?: string }) {
  const text = label || status;
  if (status === "Registered") return <GridStatusPill status="Completed" label={text} />;
  if (status === "Cancelled") return <GridStatusPill status="Cancelled" label={text} />;
  if (["LegalApproved", "PartiesApproved", "DateApproved", "Executed"].includes(status)) {
    return <GridStatusPill status="Approved" label={text} />;
  }
  return <GridStatusPill status="Pending" label={text} />;
}

function DocPill({ s, text }: { s: string; text: string }) {
  if (s === "Verified" || s === "Approved") return <GridStatusPill status="Completed" label={text} />;
  if (s === "Rejected") return <GridStatusPill status="Cancelled" label={text} />;
  if (s === "Uploaded" || s === "Pending") return <GridStatusPill status="Pending" label={text} />;
  return <GridStatusPill status="Draft" label={text} />;
}

const Tick = ({ ok }: { ok: boolean }) =>
  ok ? (
    <span className="w-5 h-5 shrink-0 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 grid place-items-center">
      <Check size={12} />
    </span>
  ) : (
    <span className="w-5 h-5 shrink-0 rounded-full border-2 border-border bg-card" aria-label="still needed" />
  );

function ProxyFields({
  methods,
  value,
  onChange,
  who,
}: {
  methods: string[];
  value: { ProxyMethod: string; ProxyRemarks: string };
  onChange: (v: any) => void;
  who: string;
}) {
  return (
    <div className="grid sm:grid-cols-[190px_1fr] gap-2.5">
      <div>
        <label className={`block mb-1 ${GRID_LABEL}`}>How the {who} told you</label>
        <select
          className={`${GRID_INPUT} h-9`}
          value={value.ProxyMethod}
          onChange={(e) => onChange({ ...value, ProxyMethod: e.target.value })}
        >
          <option value="">Choose channel</option>
          {methods.map((m) => (
            <option key={m} value={m}>
              {m === "InPerson" ? "In person" : m}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className={`block mb-1 ${GRID_LABEL}`}>Reference / Note</label>
        <input
          className={`${GRID_INPUT} h-9`}
          value={value.ProxyRemarks}
          onChange={(e) => onChange({ ...value, ProxyRemarks: e.target.value })}
          placeholder="e.g. Confirmed via call / WhatsApp"
        />
      </div>
    </div>
  );
}

export function TransferDeedDetail({
  id,
  canEdit: canEditRight,
  initialTab,
  onBack,
}: {
  id: number;
  canEdit: boolean;
  initialTab?: Tab;
  onBack?: () => void;
}) {
  const ask = useSheetAsk();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(initialTab && TABS.includes(initialTab) ? initialTab : "Overview");
  const [expandedProxy, setExpandedProxy] = useState<Record<string, boolean>>({});
  const [proxy, setProxy] = useState<Record<string, { ProxyMethod: string; ProxyRemarks: string }>>({});
  const [remarks, setRemarks] = useState<Record<string, string>>({});
  const [f, setF] = useState<any>({
    date: "",
    dateBy: "Company",
    StampDuty: "",
    RegistrationFee: "",
    PayableBy: "",
    DutyRemarks: "",
    PaidRef: "",
    AmountPaid: "",
    PaidOn: localDay(),
    Office: "",
    ScheduledAt: "",
    Attendees: "",
    RegNo: "",
    RegDate: "",
    newDoc: "",
    newDocParty: "Company",
    exec: "",
  });
  const fileRef = useRef<HTMLInputElement>(null);
  const pending = useRef<{ url: string; fields: Record<string, string> } | null>(null);
  const P = (k: string) => proxy[k] || { ProxyMethod: "", ProxyRemarks: "" };
  const toggleProxy = (k: string) => setExpandedProxy((prev) => ({ ...prev, [k]: !prev[k] }));

  const q = useQuery<any>({
    queryKey: ["crm-transfer-deed", id],
    queryFn: async () => {
      const r = await fetchWithAuth(`${API}/${id}`);
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Couldn't load the deed");
      return r.json();
    },
  });

  const execs = useQuery<any[]>({
    queryKey: ["crm-transfer-deed-execs"],
    queryFn: async () => {
      const r = await fetchWithAuth(`${API}/legal-executives`);
      const j = await r.json().catch(() => []);
      return r.ok && Array.isArray(j) ? j : [];
    },
    staleTime: 300_000,
  });

  const st = q.data;
  const d = st?.deed;

  useEffect(() => {
    if (st?.currentStep && !initialTab) setTab(STEP_TAB[st.currentStep] || "Overview");
  }, [id, st?.currentStep]); // eslint-disable-line react-hooks/exhaustive-deps

  const finished = !!d && ["Registered", "Cancelled"].includes(d.Status);
  const canEdit = canEditRight && !finished;
  const canApproveLegal = useCanApprove("crm-transfer-deeds", id, d?.Status === "UnderReview");
  const canApproveDate = useCanApprove("crm-transfer-deed-date", id, d?.DateApprovalStatus === "Pending");

  const apply = (out: any) => {
    if (out?.steps) qc.setQueryData(["crm-transfer-deed", id], out);
    else qc.invalidateQueries({ queryKey: ["crm-transfer-deed", id] });
    qc.invalidateQueries({ queryKey: ["crm-transfer-deeds"] });
    qc.invalidateQueries({ queryKey: ["crm-resale-case"] });
  };

  const call = async (key: string, path: string, body?: object, ok?: string, method = "PUT") => {
    setBusy(key);
    try {
      const r = await fetchWithAuth(`${API}/${id}/${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body || {}),
      });
      const out = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(out.error || "Couldn't complete this step.");
      toast.success(ok || "Done");
      apply(out);
      return true;
    } catch (e: any) {
      toast.error(translateError(e.message));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const pickFile = (url: string, fields: Record<string, string> = {}) => {
    pending.current = { url, fields };
    fileRef.current?.click();
  };

  const sendFile = async (file: File) => {
    const p = pending.current;
    if (!p) return;
    setBusy("file");
    try {
      const fd = new FormData();
      fd.append("file", file);
      for (const [k, v] of Object.entries(p.fields)) if (v) fd.append(k, v);
      const r = await fetchWithAuth(`${API}/${id}/${p.url}`, { method: "POST", body: fd });
      const out = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(out.error || `Couldn't upload ${file.name}.`);
      toast.success(`${file.name} uploaded`);
      apply(out);
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
      pending.current = null;
    }
  };

  const view = async (url: string) => {
    const r = await fetchWithAuth(`${API}/${id}/${url}`);
    if (!r.ok) {
      toast.error("Couldn't open the file");
      return;
    }
    const u = URL.createObjectURL(await r.blob());
    window.open(u, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(u), 60_000);
  };

  const reject = async (key: string, path: string, what: string) => {
    const r = (await ask.prompt(`${what} — say why (they see this).`, { title: "Send back", okLabel: "Send back", danger: true })) || "";
    if (r.trim()) call(key, path, { remarks: r, decision: "Rejected" }, "Sent back");
  };

  if (q.isLoading) {
    return (
      <div className={`${GRID_CARD} p-12 grid place-items-center text-muted-foreground`}>
        <Loader2 className="animate-spin" />
      </div>
    );
  }
  if (q.isError || !st || !d) {
    return (
      <div className={`${GRID_CARD} p-8 text-center space-y-3`}>
        <p className="text-sm text-destructive">{(q.error as any)?.message || "Transfer deed not found"}</p>
        {onBack && (
          <button type="button" onClick={onBack} className={GRID_BTN}>
            <ArrowLeft size={13} /> Back to Transfer Deeds
          </button>
        )}
      </div>
    );
  }

  const methods: string[] = st.proxyMethods || [];
  const docs: any[] = st.documents;
  const payment = st.payment;
  const registry = st.registry;
  const steps: any[] = st.steps;
  const partyName = (p: string) => (p === "Seller" ? d.SellerName : p === "Buyer" ? d.BuyerName : "Us");
  const regCopy = docs.find((x) => x.DocumentType === "RegisteredDeed");
  const papers = docs.filter((x) => x.DocumentType !== "RegisteredDeed");
  const papersEditable = canEdit && ["Draft", "UnderReview"].includes(d.Status);
  const mandatoryPapers = papers.filter((x) => x.IsMandatory);
  const verifiedPapersCount = mandatoryPapers.filter((x) => x.Status === "Verified").length;

  const stepper = [
    { label: "Legal Assigned", done: !!d.LegalExecutiveId, tab: "Overview" as Tab },
    { label: `Papers (${verifiedPapersCount}/${mandatoryPapers.length})`, done: steps[0].ok, tab: "Documents" as Tab },
    ...steps.slice(1).map((s: any) => ({
      label:
        s.key === "legal"
          ? "Legal Head"
          : s.key === "parties"
            ? st.parties.length > 1
              ? "Parties Approve"
              : "Seller Approves"
            : s.key === "date"
              ? "Signing Date"
              : s.key === "duty"
                ? "Stamp Duty"
                : s.key === "executed"
                  ? "Executed"
                  : "Registered",
      done: s.ok,
      tab: STEP_TAB[s.key],
    })),
  ];
  let blocked = false;
  const chips = stepper.map((s) => {
    const state: StepBarState = !blocked && s.done ? "done" : !blocked ? ((blocked = true), "current") : "upcoming";
    return { ...s, state };
  });

  const cur = steps.find((s: any) => s.state === "current");
  const next = cur?.checks.find((c: any) => !c.ok);
  const banner =
    d.Status === "Cancelled"
      ? { v: "error" as const, t: "This deed is cancelled (read-only). Return to Transfer Deeds or open an active Resale Case." }
      : d.Status === "Registered"
        ? { v: "success" as const, t: "Deed complete — registered at the Sub-Registrar." }
        : cur
          ? { v: "action" as const, t: `${cur.label}: ${next?.label || "ready"}`, tab: STEP_TAB[cur.key] }
          : null;

  return (
    <div className="space-y-4">
      {ask.node}
      <input
        ref={fileRef}
        type="file"
        accept="application/pdf,image/*"
        className="hidden"
        onChange={(e) => e.target.files?.[0] && sendFile(e.target.files[0])}
      />

      {/* Top Workspace Header */}
      <div className="rounded-2xl border border-border bg-card p-5 space-y-4 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              {onBack && (
                <button type="button" onClick={onBack} className={`${GRID_BTN} h-7 px-2.5`}>
                  <ArrowLeft size={12} /> Transfer Deeds
                </button>
              )}
              <span className="inline-flex items-center h-5 px-2 rounded-full bg-primary/10 text-primary text-[0.6875rem] font-semibold">
                {d.DeedType === "Assignment" ? "Deed of Assignment" : "Cancellation Deed"}
              </span>
              {(d.VersionNo ?? 1) > 1 && (
                <span className="inline-flex items-center h-5 px-2 rounded-full bg-muted text-[0.6875rem] font-medium text-muted-foreground">
                  v{d.VersionNo}
                </span>
              )}
            </div>
            <h1 className="text-xl font-bold tracking-tight text-foreground flex flex-wrap items-center gap-2">
              <ScrollText size={18} className="text-primary shrink-0" />
              <span>{d.SellerName}</span>
              <span className="font-normal text-muted-foreground">
                → {d.DeedType === "Assignment" ? d.BuyerName : "Us (buy-back)"}
              </span>
            </h1>
            <p className="text-xs text-muted-foreground tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="font-mono font-semibold text-foreground">{d.DeedNo}</span>
              <span>·</span>
              <span className="font-mono">{d.BookingNo}</span>
              <span>·</span>
              <span>{d.Property}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <DeedPill status={d.Status} label={d.StatusLabel || d.Status} />
            <Link to={`/crm/resales/${d.ResaleId}`} className={GRID_BTN}>
              Case #{d.ResaleId} <ExternalLink size={12} />
            </Link>
            {canEdit && !["Executed"].includes(d.Status) && (
              <button
                type="button"
                className={BTN_DANGER}
                onClick={async () => {
                  const r =
                    (await ask.prompt("Why is this deed cancelled?", {
                      title: "Cancel deed",
                      okLabel: "Cancel deed",
                      cancelLabel: "Keep it",
                      danger: true,
                    })) || "";
                  if (r.trim()) call("cancel", "cancel", { remarks: r }, "Cancelled");
                }}
              >
                <XCircle size={12} /> Cancel deed
              </button>
            )}
          </div>
        </div>

        <div className="pt-3.5 border-t border-border space-y-3">
          <StepBar<Tab> steps={chips} activeTab={tab} onStepClick={setTab} />

          {banner && (
            <div
              className={`flex items-center justify-between gap-3 flex-wrap rounded-xl border px-4 py-3 ${
                banner.v === "error"
                  ? "border-destructive/30 bg-destructive/10 text-destructive"
                  : banner.v === "success"
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "border-amber-500/30 bg-amber-500/10 text-foreground"
              }`}
            >
              <span className="text-xs sm:text-sm font-semibold flex items-center gap-2">
                {banner.v === "error" ? (
                  <AlertCircle size={15} />
                ) : banner.v === "success" ? (
                  <CheckCircle2 size={15} />
                ) : (
                  <ArrowRight size={15} className="text-amber-600 dark:text-amber-400" />
                )}
                {banner.t}
              </span>
              {banner.tab && banner.tab !== tab && (
                <button type="button" className={GRID_BTN_BRAND} onClick={() => setTab(banner.tab as Tab)}>
                  Go to {banner.tab}
                </button>
              )}
              {banner.v === "error" && onBack && (
                <button type="button" className={GRID_BTN} onClick={onBack}>
                  <ArrowLeft size={12} /> Back to Transfer Deeds
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Main Tabbed Workspace */}
      <div className={GRID_CARD}>
        <GridTabs
          label="Transfer deed sections"
          active={tab}
          onChange={(k) => setTab(k as Tab)}
          tabs={TABS.map((t) => ({
            key: t,
            label: t,
            count:
              t === "Documents"
                ? mandatoryPapers.length
                : t === "History"
                  ? st.history?.length
                  : undefined,
          }))}
        />

        <div className="p-4 sm:p-5 space-y-5">
          {tab === "Overview" && (
            <div className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <div className={SECTION_CARD}>
                  <div className={SECTION_TITLE}>
                    <Building2 size={13} /> Deal &amp; Parties
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <span className={`block ${GRID_LABEL}`}>Seller</span>
                      <span className="text-sm font-medium text-foreground">{d.SellerName || "—"}</span>
                    </div>
                    {d.DeedType === "Assignment" && (
                      <div>
                        <span className={`block ${GRID_LABEL}`}>Buyer</span>
                        <span className="text-sm font-medium text-foreground">{d.BuyerName || "—"}</span>
                      </div>
                    )}
                    <div>
                      <span className={`block ${GRID_LABEL}`}>Property</span>
                      <span className="font-medium text-foreground">{d.Property || "—"}</span>
                    </div>
                    <div>
                      <span className={`block ${GRID_LABEL}`}>Booking</span>
                      <span className="font-mono font-medium text-foreground">{d.BookingNo || "—"}</span>
                    </div>
                    <div className="col-span-2 pt-2 border-t border-border">
                      <span className={`block ${GRID_LABEL}`}>Developer Role</span>
                      <span className="text-foreground">
                        Us — {d.DeedType === "Assignment" ? "Consenting party (our NOC)" : "Taking the property back"}
                      </span>
                    </div>
                  </div>
                </div>

                <div className={SECTION_CARD}>
                  <div className={SECTION_TITLE}>
                    <UserCheck size={13} /> Legal Executive
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="min-w-[200px] flex-1">
                      <select
                        className={`${GRID_INPUT} h-9`}
                        disabled={
                          !canEdit ||
                          !["Draft", "UnderReview", "LegalApproved", "WithParties", "PartiesApproved", "DateApproved"].includes(d.Status)
                        }
                        value={f.exec || d.LegalExecutiveId || ""}
                        onChange={(e) => setF({ ...f, exec: e.target.value })}
                      >
                        <option value="">— Unassigned —</option>
                        {(execs.data || []).map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    {canEdit && f.exec && String(f.exec) !== String(d.LegalExecutiveId || "") && (
                      <button
                        type="button"
                        className={GRID_BTN_BRAND}
                        disabled={busy === "exec"}
                        onClick={() => call("exec", "legal-executive", { LegalExecutiveId: Number(f.exec) }, "Legal executive assigned")}
                      >
                        {busy === "exec" && <Loader2 size={12} className="animate-spin" />}
                        Assign
                      </button>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Prepares the papers and attends the Sub-Registrar visit.
                    {d.RecheckCount ? ` · ${d.RecheckCount} recheck(s) so far.` : ""}
                  </p>
                  <div className="grid grid-cols-2 gap-3 pt-2 border-t border-border text-xs tabular-nums">
                    <div>
                      <span className={`block ${GRID_LABEL}`}>Papers Verified</span>
                      <span className="font-semibold text-foreground">
                        {verifiedPapersCount} / {mandatoryPapers.length}
                      </span>
                    </div>
                    <div>
                      <span className={`block ${GRID_LABEL}`}>Signing Date</span>
                      <span className="font-semibold text-foreground">{d.DeedDate || d.ProposedDate || "Not set"}</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Stage Checklist */}
              <div className={SECTION_CARD}>
                <div className={SECTION_TITLE}>
                  <ShieldCheck size={13} /> Stage Checklist
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {steps.map((s: any) => (
                    <button
                      key={s.key}
                      type="button"
                      onClick={() => setTab(STEP_TAB[s.key] || "Overview")}
                      className={`text-left rounded-xl border p-3.5 transition-colors hover:border-primary/40 ${
                        s.state === "current"
                          ? "border-amber-500/40 bg-amber-500/5"
                          : s.ok
                            ? "border-emerald-500/25 bg-emerald-500/5"
                            : "border-border bg-muted/10"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <span className="text-xs font-semibold text-foreground">{s.label}</span>
                        {s.ok ? (
                          <GridStatusPill status="Completed" label="Done" />
                        ) : s.state === "current" ? (
                          <GridStatusPill status="Pending" label="Current" />
                        ) : (
                          <GridStatusPill status="Draft" label="Pending" />
                        )}
                      </div>
                      <ul className="space-y-1">
                        {(s.checks || []).map((c: any, idx: number) => (
                          <li key={idx} className="flex items-center gap-1.5 text-[0.6875rem] text-muted-foreground">
                            <span className={c.ok ? "text-emerald-600 dark:text-emerald-400" : ""}>{c.ok ? "✓" : "○"}</span>
                            <span className={c.ok ? "text-foreground" : ""}>{c.label}</span>
                          </li>
                        ))}
                      </ul>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {tab === "Documents" && (
            <div className="space-y-4">
              <div className="rounded-xl border border-border divide-y divide-border overflow-hidden">
                {papers.map((x) => {
                  const pk = `doc-${x.Id}`;
                  const canProxyUpload = papersEditable && x.Party !== "Company" && !["Verified", "Uploaded"].includes(x.Status);
                  const proxyOpen = !!expandedProxy[pk];
                  return (
                    <div key={x.Id} className="p-3.5 sm:p-4 space-y-2.5 bg-card">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <Tick ok={x.Status === "Verified"} />
                        <div className="flex-1 min-w-[200px]">
                          <div className="text-sm font-medium text-foreground flex items-center gap-1.5">
                            <span>{x.Label}</span>
                            {!x.IsMandatory && (
                              <span className="text-[0.6875rem] font-normal text-muted-foreground">(optional)</span>
                            )}
                          </div>
                          <div className="text-xs text-muted-foreground mt-0.5">
                            {x.Party === "Company" ? "Ours" : `${x.Party} — ${partyName(x.Party)}`}
                            {x.UploadedByType
                              ? ` · uploaded ${
                                  x.UploadedByType === "Portal"
                                    ? "by them in the portal"
                                    : x.UploadedByType === "Proxy"
                                      ? "by staff for them"
                                      : "by staff"
                                }`
                              : ""}
                            {x.Remarks ? ` · ${x.Remarks}` : ""}
                          </div>
                        </div>

                        <DocPill s={x.Status} text={DOC_WORD[x.Status] || x.Status} />

                        {x.FileName && (
                          <button type="button" className={GRID_BTN} onClick={() => view(`documents/${x.Id}/file`)}>
                            <Eye size={12} /> View
                          </button>
                        )}
                        {papersEditable && x.Status === "Uploaded" && (
                          <>
                            <button
                              type="button"
                              className={GRID_BTN_BRAND}
                              disabled={!!busy}
                              onClick={() => call(pk, `documents/${x.Id}/review`, { decision: "Verified" }, "Verified")}
                            >
                              Verify
                            </button>
                            <button
                              type="button"
                              className={GRID_BTN}
                              disabled={!!busy}
                              onClick={() => reject(pk, `documents/${x.Id}/review`, "Reject this document")}
                            >
                              Reject
                            </button>
                          </>
                        )}
                        {papersEditable && x.Party === "Company" && !["Verified", "Uploaded"].includes(x.Status) && (
                          <button
                            type="button"
                            className={GRID_BTN}
                            disabled={!!busy}
                            onClick={() => pickFile(`documents/${x.Id}/upload`)}
                          >
                            <Upload size={12} /> Upload
                          </button>
                        )}
                        {canProxyUpload && (
                          <button type="button" className={GRID_BTN} onClick={() => toggleProxy(pk)}>
                            <Upload size={12} /> Upload for {x.Party.toLowerCase()}
                            {proxyOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                          </button>
                        )}
                      </div>

                      {canProxyUpload && proxyOpen && (
                        <div className="ml-7 rounded-xl border border-border bg-muted/15 p-3.5 space-y-2.5">
                          <p className="text-xs text-muted-foreground">
                            {partyName(x.Party)} normally uploads this in their portal. Record how they sent it to upload on their behalf:
                          </p>
                          <ProxyFields methods={methods} who={x.Party.toLowerCase()} value={P(pk)} onChange={(v) => setProxy({ ...proxy, [pk]: v })} />
                          <button
                            type="button"
                            className={GRID_BTN_BRAND}
                            disabled={!P(pk).ProxyMethod || !P(pk).ProxyRemarks.trim() || !!busy}
                            onClick={() => pickFile(`documents/${x.Id}/upload`, P(pk))}
                          >
                            <Upload size={12} /> Choose file &amp; upload
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {papersEditable && (
                <div className="rounded-xl border border-border bg-muted/15 p-4 flex flex-wrap items-end gap-2.5">
                  <div className="flex-1 min-w-[220px]">
                    <label className={`block mb-1 ${GRID_LABEL}`}>Request additional paper</label>
                    <input
                      className={`${GRID_INPUT} h-9`}
                      value={f.newDoc}
                      onChange={(e) => setF({ ...f, newDoc: e.target.value })}
                      placeholder="e.g. Seller's possession letter"
                    />
                  </div>
                  <div>
                    <label className={`block mb-1 ${GRID_LABEL}`}>Whose</label>
                    <select
                      className={`${GRID_INPUT} h-9`}
                      value={f.newDocParty}
                      onChange={(e) => setF({ ...f, newDocParty: e.target.value })}
                    >
                      {["Company", ...st.parties].map((p: string) => (
                        <option key={p} value={p}>
                          {p === "Company" ? "Ours" : p}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    className={GRID_BTN_BRAND}
                    disabled={!f.newDoc.trim() || !!busy}
                    onClick={async () => {
                      if (
                        await call(
                          "req",
                          "documents/request",
                          { Label: f.newDoc, Party: f.newDocParty, DocumentType: "Other" },
                          "Requested",
                          "POST",
                        )
                      ) {
                        setF({ ...f, newDoc: "" });
                      }
                    }}
                  >
                    Request paper
                  </button>
                </div>
              )}
            </div>
          )}

          {tab === "Legal & Approval" && (
            <div className="space-y-4">
              {/* 1. Legal Head */}
              <div className={SECTION_CARD}>
                <div className="flex items-center justify-between gap-2">
                  <div className={SECTION_TITLE}>
                    <span className="w-5 h-5 rounded-full bg-primary/10 text-primary grid place-items-center text-[0.6875rem] font-bold">1</span>
                    Legal Head Approval
                  </div>
                  <DocPill
                    s={steps[1].ok ? "Approved" : d.SeniorApprovalStatus === "Pending" ? "Pending" : ""}
                    text={steps[1].ok ? "Approved" : d.SeniorApprovalStatus === "Pending" ? "Waiting for Legal Head" : "Not sent yet"}
                  />
                </div>
                {d.SeniorRemarks && <p className="text-xs text-muted-foreground">{d.SeniorRemarks}</p>}
                {canEdit && d.Status === "Draft" && (
                  <button
                    type="button"
                    className={GRID_BTN_BRAND}
                    disabled={busy === "submit"}
                    onClick={() => call("submit", "submit", {}, "Sent to the Legal Head")}
                  >
                    Send to the Legal Head
                  </button>
                )}
                {canEdit && canApproveLegal && d.Status === "UnderReview" && (
                  <div className="flex flex-wrap items-end gap-2.5 pt-1">
                    <div className="flex-1 min-w-[200px]">
                      <label className={`block mb-1 ${GRID_LABEL}`}>Remarks</label>
                      <input
                        className={`${GRID_INPUT} h-9`}
                        value={remarks.legal || ""}
                        onChange={(e) => setRemarks({ ...remarks, legal: e.target.value })}
                      />
                    </div>
                    <button
                      type="button"
                      className={GRID_BTN_BRAND}
                      disabled={!!busy}
                      onClick={() => call("legal", "legal/approve", { remarks: remarks.legal }, "Approved")}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      className={BTN_DANGER}
                      disabled={!!busy || !(remarks.legal || "").trim()}
                      title="Add what needs changing"
                      onClick={() => call("legal", "legal/reject", { remarks: remarks.legal }, "Sent back for changes")}
                    >
                      Send back
                    </button>
                  </div>
                )}
              </div>

              {/* 2. Parties */}
              <div className={SECTION_CARD}>
                <div className="flex items-center justify-between gap-2">
                  <div className={SECTION_TITLE}>
                    <span className="w-5 h-5 rounded-full bg-primary/10 text-primary grid place-items-center text-[0.6875rem] font-bold">2</span>
                    {st.parties.length > 1 ? "Seller & Buyer Review the Draft" : "Seller Reviews the Draft"}
                  </div>
                  {canEdit && d.Status === "LegalApproved" && (
                    <button
                      type="button"
                      className={GRID_BTN_BRAND}
                      disabled={busy === "send"}
                      onClick={() => call("send", "send-to-parties", {}, "Sent — they can answer in the portal")}
                    >
                      Send to the portal
                    </button>
                  )}
                </div>

                <div className="space-y-2.5">
                  {st.parties.map((p: string) => {
                    const s = d[`${p}Approval`];
                    const pk = `party-${p}`;
                    const canProxyRespond = canEdit && d.Status === "WithParties" && s === "Pending";
                    return (
                      <div key={p} className="rounded-xl border border-border bg-muted/15 p-3.5 space-y-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <UserCheck size={14} className="text-muted-foreground" />
                          <span className="text-sm font-medium flex-1">
                            {p} — {partyName(p)}
                          </span>
                          <DocPill
                            s={s || ""}
                            text={s === "Approved" ? "Approved" : s === "Pending" ? "Reviewing in portal" : "Not sent yet"}
                          />
                          {canProxyRespond && (
                            <button type="button" className={GRID_BTN} onClick={() => toggleProxy(pk)}>
                              Record response {expandedProxy[pk] ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                            </button>
                          )}
                        </div>
                        {d[`${p}Remarks`] && <p className="text-xs text-muted-foreground">{d[`${p}Remarks`]}</p>}
                        {canProxyRespond && expandedProxy[pk] && (
                          <div className="rounded-xl border border-border bg-card p-3 space-y-2.5">
                            <p className="text-xs text-muted-foreground">If {partyName(p)} answered you directly, record it for them:</p>
                            <ProxyFields methods={methods} who={p.toLowerCase()} value={P(pk)} onChange={(v) => setProxy({ ...proxy, [pk]: v })} />
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                className={GRID_BTN_BRAND}
                                disabled={!P(pk).ProxyMethod || !P(pk).ProxyRemarks.trim() || !!busy}
                                onClick={() =>
                                  call(pk, `parties/${p}/respond`, { decision: "Approved", ...P(pk) }, `${p}'s approval recorded`)
                                }
                              >
                                They approve
                              </button>
                              <button
                                type="button"
                                className={BTN_DANGER}
                                disabled={!P(pk).ProxyMethod || !P(pk).ProxyRemarks.trim() || !!busy}
                                onClick={async () => {
                                  const r =
                                    (await ask.prompt("What do they want checked?", { title: "Recheck asked for", okLabel: "Send back" })) || "";
                                  if (r.trim()) call(pk, `parties/${p}/respond`, { decision: "Recheck", ...P(pk), Remarks: r }, "Sent back for a recheck");
                                }}
                              >
                                They ask for a recheck
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 3. Signing Date */}
              <div className={SECTION_CARD}>
                <div className="flex items-center justify-between gap-2">
                  <div className={SECTION_TITLE}>
                    <span className="w-5 h-5 rounded-full bg-primary/10 text-primary grid place-items-center text-[0.6875rem] font-bold">3</span>
                    Signing Date
                  </div>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {d.DeedDate
                      ? `Approved: ${d.DeedDate}`
                      : d.ProposedDate
                        ? `Proposed ${d.ProposedDate} by ${d.ProposedBy === "Company" ? "us" : d.ProposedBy}`
                        : "Not proposed"}
                  </span>
                </div>

                {canEdit && d.Status === "PartiesApproved" && d.DateApprovalStatus !== "Pending" && (
                  <div className="rounded-xl border border-border bg-muted/15 p-3.5 space-y-2.5">
                    <div className="grid sm:grid-cols-[180px_200px] gap-2.5">
                      <div>
                        <label className={`block mb-1 ${GRID_LABEL}`}>Proposed by</label>
                        <select
                          className={`${GRID_INPUT} h-9`}
                          value={f.dateBy}
                          onChange={(e) => setF({ ...f, dateBy: e.target.value })}
                        >
                          {["Company", ...st.parties].map((p: string) => (
                            <option key={p} value={p}>
                              {p === "Company" ? "Us" : `${p} (for them)`}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className={`block mb-1 ${GRID_LABEL}`}>Date</label>
                        <DateInput
                          className={`${GRID_INPUT} h-9`}
                          min={localDay()}
                          value={f.date}
                          onChange={(e: any) => setF({ ...f, date: e.target.value })}
                        />
                      </div>
                    </div>
                    {f.dateBy !== "Company" && (
                      <ProxyFields methods={methods} who={f.dateBy.toLowerCase()} value={P("dateprop")} onChange={(v) => setProxy({ ...proxy, dateprop: v })} />
                    )}
                    <button
                      type="button"
                      className={GRID_BTN_BRAND}
                      disabled={
                        !f.date ||
                        !!busy ||
                        (f.dateBy !== "Company" && (!P("dateprop").ProxyMethod || !P("dateprop").ProxyRemarks.trim()))
                      }
                      onClick={() =>
                        call(
                          "date",
                          "date/propose",
                          { Date: f.date, ProposedBy: f.dateBy, ...(f.dateBy !== "Company" ? P("dateprop") : {}) },
                          "Proposed — the parties accept it in the portal",
                        )
                      }
                    >
                      <CalendarDays size={12} /> {d.ProposedDate ? "Propose another date" : "Propose the date"}
                    </button>
                  </div>
                )}

                {d.ProposedDate &&
                  d.Status === "PartiesApproved" &&
                  st.parties.map((p: string) => {
                    const ok = d[`${p}DateAccepted`];
                    const pk = `date-${p}`;
                    return (
                      <div key={p} className="rounded-xl border border-border bg-muted/15 p-3.5 space-y-2.5">
                        <div className="flex items-center gap-2">
                          <Tick ok={!!ok} />
                          <span className="text-sm flex-1">
                            {p} — {partyName(p)} {ok ? "accepted the date" : "hasn't accepted it yet"}
                          </span>
                          {canEdit && !ok && d.DateApprovalStatus !== "Pending" && (
                            <button type="button" className={GRID_BTN} onClick={() => toggleProxy(pk)}>
                              Record acceptance {expandedProxy[pk] ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                            </button>
                          )}
                        </div>
                        {canEdit && !ok && d.DateApprovalStatus !== "Pending" && expandedProxy[pk] && (
                          <div className="rounded-xl border border-border bg-card p-3 space-y-2.5">
                            <ProxyFields methods={methods} who={p.toLowerCase()} value={P(pk)} onChange={(v) => setProxy({ ...proxy, [pk]: v })} />
                            <button
                              type="button"
                              className={GRID_BTN_BRAND}
                              disabled={!P(pk).ProxyMethod || !P(pk).ProxyRemarks.trim() || !!busy}
                              onClick={() => call(pk, `date/accept/${p}`, P(pk), "Recorded")}
                            >
                              They accept this date
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}

                {canEdit && canApproveDate && d.DateApprovalStatus === "Pending" && (
                  <div className="flex flex-wrap items-end gap-2.5">
                    <div className="flex-1 min-w-[200px]">
                      <label className={`block mb-1 ${GRID_LABEL}`}>Remarks</label>
                      <input
                        className={`${GRID_INPUT} h-9`}
                        value={remarks.date || ""}
                        onChange={(e) => setRemarks({ ...remarks, date: e.target.value })}
                      />
                    </div>
                    <button
                      type="button"
                      className={GRID_BTN_BRAND}
                      disabled={!!busy}
                      onClick={() => call("dateok", "date/approve", { remarks: remarks.date }, "Date approved")}
                    >
                      Approve the date
                    </button>
                    <button
                      type="button"
                      className={BTN_DANGER}
                      disabled={!!busy || !(remarks.date || "").trim()}
                      onClick={() => call("dateok", "date/reject", { remarks: remarks.date }, "Turned down")}
                    >
                      Turn it down
                    </button>
                  </div>
                )}
              </div>

              {/* 4. Execution */}
              <div className={SECTION_CARD}>
                <div className="flex items-center justify-between gap-2">
                  <div className={SECTION_TITLE}>
                    <span className="w-5 h-5 rounded-full bg-primary/10 text-primary grid place-items-center text-[0.6875rem] font-bold">4</span>
                    Execution (Signing)
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {d.ExecutedAt ? `Executed ${when(d.ExecutedAt)}` : "After the stamp duty is confirmed"}
                  </span>
                </div>
                {canEdit && d.Status === "DateApproved" && (
                  <button
                    type="button"
                    className={GRID_BTN_BRAND}
                    disabled={busy === "x" || payment?.Status !== "Confirmed"}
                    title={payment?.Status !== "Confirmed" ? "Confirm the stamp duty first" : undefined}
                    onClick={async () => {
                      if (await ask.confirm(`Every party signed ${d.DeedNo} on ${d.DeedDate}?`, { okLabel: "Mark executed" })) {
                        call("x", "execute", {}, "Marked executed");
                      }
                    }}
                  >
                    Mark executed
                  </button>
                )}
              </div>
            </div>
          )}

          {tab === "Stamp Duty" && (
            <div className="space-y-4">
              <div className={SECTION_CARD}>
                <div className="flex items-center justify-between gap-2">
                  <div className={SECTION_TITLE}>
                    <Landmark size={13} /> Stamp Duty &amp; Registration Fee
                  </div>
                  {payment?.Status === "Confirmed" && <GridStatusPill status="Completed" label="Confirmed" />}
                </div>
                {!payment && d.Status !== "DateApproved" && (
                  <p className="text-xs text-muted-foreground">
                    Assessed once the signing date is approved — the deed is stamped before it is signed.
                  </p>
                )}
                {payment && (
                  <div className="grid sm:grid-cols-3 gap-3 pt-1 text-xs">
                    <div className="rounded-xl border border-border bg-muted/15 p-3">
                      <span className={`block ${GRID_LABEL}`}>Stamp Duty</span>
                      <span className="text-sm font-semibold tabular-nums text-foreground">{money(payment.StampDuty)}</span>
                    </div>
                    <div className="rounded-xl border border-border bg-muted/15 p-3">
                      <span className={`block ${GRID_LABEL}`}>Registration Fee</span>
                      <span className="text-sm font-semibold tabular-nums text-foreground">{money(payment.RegistrationFee)}</span>
                    </div>
                    <div className="rounded-xl border border-border bg-muted/15 p-3">
                      <span className={`block ${GRID_LABEL}`}>Payable By</span>
                      <span className="text-sm font-semibold text-foreground">{payment.PayableBy}</span>
                    </div>
                  </div>
                )}
                {payment?.InfoRemarks && <p className="text-xs text-muted-foreground">Assessment note: {payment.InfoRemarks}</p>}
                {payment?.PaidRef && (
                  <div className="rounded-xl border border-border bg-muted/15 p-3 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
                    <span>
                      Paid <b className="text-foreground">{money(payment.AmountPaid)}</b> · Ref{" "}
                      <span className="font-mono font-medium text-foreground">{payment.PaidRef}</span> ·{" "}
                      {payment.ProofUploadedByType === "Portal"
                        ? "uploaded by them"
                        : payment.ProofUploadedByType === "Proxy"
                          ? "uploaded by staff for them"
                          : "uploaded by staff"}
                    </span>
                    <button type="button" className={GRID_BTN} onClick={() => view("duty/proof")}>
                      <Eye size={12} /> View proof
                    </button>
                  </div>
                )}
                {payment?.ConfirmRemarks && <p className="text-xs text-muted-foreground">{payment.ConfirmRemarks}</p>}
              </div>

              {canEdit && d.Status === "DateApproved" && (!payment || (payment.Status === "InfoSent" && !payment.PaidRef)) && (
                <div className={SECTION_CARD}>
                  <div className={SECTION_TITLE}>{payment ? "Update Assessment" : "Assessment from the Sub-Registrar"}</div>
                  <div className="grid sm:grid-cols-4 gap-2.5">
                    <div>
                      <label className={`block mb-1 ${GRID_LABEL}`}>Stamp duty</label>
                      <input
                        type="number"
                        min={0}
                        className={`${GRID_INPUT} h-9 tabular-nums`}
                        value={f.StampDuty}
                        onChange={(e) => setF({ ...f, StampDuty: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className={`block mb-1 ${GRID_LABEL}`}>Registration fee</label>
                      <input
                        type="number"
                        min={0}
                        className={`${GRID_INPUT} h-9 tabular-nums`}
                        value={f.RegistrationFee}
                        onChange={(e) => setF({ ...f, RegistrationFee: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className={`block mb-1 ${GRID_LABEL}`}>Paid by</label>
                      <select
                        className={`${GRID_INPUT} h-9`}
                        value={f.PayableBy}
                        onChange={(e) => setF({ ...f, PayableBy: e.target.value })}
                      >
                        <option value="">Choose</option>
                        {[...st.parties, "Developer", "Shared"].map((x: string) => (
                          <option key={x}>{x}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className={`block mb-1 ${GRID_LABEL}`}>Note</label>
                      <input
                        className={`${GRID_INPUT} h-9`}
                        value={f.DutyRemarks}
                        onChange={(e) => setF({ ...f, DutyRemarks: e.target.value })}
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    className={GRID_BTN_BRAND}
                    disabled={!f.PayableBy || !!busy}
                    onClick={() =>
                      call(
                        "duty",
                        "duty/info",
                        { StampDuty: f.StampDuty, RegistrationFee: f.RegistrationFee, PayableBy: f.PayableBy, Remarks: f.DutyRemarks },
                        "Sent to the payer",
                      )
                    }
                  >
                    Send to the payer
                  </button>
                </div>
              )}

              {canEdit && payment?.Status === "InfoSent" && (
                <div className={SECTION_CARD}>
                  <div className={SECTION_TITLE}>Upload Challan / Payment Proof</div>
                  <div className="grid sm:grid-cols-3 gap-2.5">
                    <div>
                      <label className={`block mb-1 ${GRID_LABEL}`}>GRN / challan no.</label>
                      <input
                        className={`${GRID_INPUT} h-9`}
                        value={f.PaidRef}
                        onChange={(e) => setF({ ...f, PaidRef: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className={`block mb-1 ${GRID_LABEL}`}>Amount paid</label>
                      <input
                        type="number"
                        min={0}
                        className={`${GRID_INPUT} h-9 tabular-nums`}
                        value={f.AmountPaid}
                        onChange={(e) => setF({ ...f, AmountPaid: e.target.value })}
                      />
                    </div>
                    <div>
                      <label className={`block mb-1 ${GRID_LABEL}`}>Paid on</label>
                      <DateInput
                        className={`${GRID_INPUT} h-9`}
                        max={localDay()}
                        value={f.PaidOn}
                        onChange={(e: any) => setF({ ...f, PaidOn: e.target.value })}
                      />
                    </div>
                  </div>
                  {payment.PayableBy !== "Developer" && (
                    <ProxyFields methods={methods} who="payer" value={P("duty")} onChange={(v) => setProxy({ ...proxy, duty: v })} />
                  )}
                  <button
                    type="button"
                    className={GRID_BTN_BRAND}
                    disabled={
                      !f.PaidRef ||
                      !(Number(f.AmountPaid) > 0) ||
                      !!busy ||
                      (payment.PayableBy !== "Developer" && (!P("duty").ProxyMethod || !P("duty").ProxyRemarks.trim()))
                    }
                    onClick={() =>
                      pickFile("duty/proof", {
                        PaidRef: f.PaidRef,
                        AmountPaid: f.AmountPaid,
                        PaidOn: f.PaidOn,
                        ...(payment.PayableBy !== "Developer" ? P("duty") : {}),
                      })
                    }
                  >
                    <Upload size={12} /> Upload the challan
                  </button>
                </div>
              )}

              {canEdit && payment?.Status === "ProofUploaded" && (
                <div className={`${SECTION_CARD} flex flex-wrap items-end gap-2.5 space-y-0`}>
                  <div className="flex-1 min-w-[200px]">
                    <label className={`block mb-1 ${GRID_LABEL}`}>Remarks</label>
                    <input
                      className={`${GRID_INPUT} h-9`}
                      value={remarks.duty || ""}
                      onChange={(e) => setRemarks({ ...remarks, duty: e.target.value })}
                      placeholder="Needed if the amount differs from the assessment"
                    />
                  </div>
                  <button
                    type="button"
                    className={GRID_BTN_BRAND}
                    disabled={!!busy}
                    onClick={() => call("dutyok", "duty/confirm", { remarks: remarks.duty }, "Confirmed")}
                  >
                    Confirm the payment
                  </button>
                  <button
                    type="button"
                    className={BTN_DANGER}
                    disabled={!!busy || !(remarks.duty || "").trim()}
                    onClick={() => call("dutyok", "duty/return", { remarks: remarks.duty }, "Sent back")}
                  >
                    Send back
                  </button>
                </div>
              )}
            </div>
          )}

          {tab === "Registry" && (
            <div className="space-y-4">
              <div className={SECTION_CARD}>
                <div className={SECTION_TITLE}>
                  <FileText size={13} /> Sub-Registrar Visit
                </div>
                {registry ? (
                  <div className="grid sm:grid-cols-3 gap-3 text-xs">
                    <div className="rounded-xl border border-border bg-muted/15 p-3">
                      <span className={`block ${GRID_LABEL}`}>Office</span>
                      <span className="text-sm font-semibold text-foreground">{registry.Office}</span>
                    </div>
                    <div className="rounded-xl border border-border bg-muted/15 p-3">
                      <span className={`block ${GRID_LABEL}`}>Scheduled At</span>
                      <span className="text-sm font-semibold tabular-nums text-foreground">{when(registry.ScheduledAt)}</span>
                    </div>
                    <div className="rounded-xl border border-border bg-muted/15 p-3">
                      <span className={`block ${GRID_LABEL}`}>{registry.RegNo ? "Registration No." : "Attendees"}</span>
                      <span className="text-sm font-semibold text-foreground">
                        {registry.RegNo || registry.Attendees || "—"}
                      </span>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">Scheduled once the deed is executed.</p>
                )}

                {canEdit && d.Status === "Executed" && (
                  <div className="rounded-xl border border-border bg-muted/15 p-3.5 space-y-2.5">
                    <div className="grid sm:grid-cols-3 gap-2.5">
                      <div>
                        <label className={`block mb-1 ${GRID_LABEL}`}>Office</label>
                        <input
                          className={`${GRID_INPUT} h-9`}
                          value={f.Office}
                          onChange={(e) => setF({ ...f, Office: e.target.value })}
                          placeholder="e.g. ADSR Bidhannagar"
                        />
                      </div>
                      <div>
                        <label className={`block mb-1 ${GRID_LABEL}`}>Date &amp; time</label>
                        <input
                          type="datetime-local"
                          className={`${GRID_INPUT} h-9`}
                          value={f.ScheduledAt}
                          onChange={(e) => setF({ ...f, ScheduledAt: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className={`block mb-1 ${GRID_LABEL}`}>Who attends</label>
                        <input
                          className={`${GRID_INPUT} h-9`}
                          value={f.Attendees}
                          onChange={(e) => setF({ ...f, Attendees: e.target.value })}
                          placeholder="Seller, buyer, legal executive"
                        />
                      </div>
                    </div>
                    <button
                      type="button"
                      className={GRID_BTN_BRAND}
                      disabled={!f.Office.trim() || !f.ScheduledAt || !!busy}
                      onClick={() =>
                        call(
                          "reg",
                          "registry/schedule",
                          { Office: f.Office, ScheduledAt: new Date(f.ScheduledAt).toISOString(), Attendees: f.Attendees },
                          registry ? "Rescheduled" : "Visit scheduled",
                        )
                      }
                    >
                      {registry ? "Reschedule" : "Schedule the visit"}
                    </button>
                  </div>
                )}
              </div>

              {registry && (
                <div className={SECTION_CARD}>
                  <div className="flex flex-wrap items-center gap-2.5">
                    <Tick ok={regCopy?.Status === "Verified"} />
                    <span className={`${SECTION_TITLE} flex-1`}>Registered Deed (Copy)</span>
                    {regCopy && <DocPill s={regCopy.Status} text={DOC_WORD[regCopy.Status] || regCopy.Status} />}
                    {regCopy?.FileName && (
                      <button type="button" className={GRID_BTN} onClick={() => view(`documents/${regCopy.Id}/file`)}>
                        <Eye size={12} /> View
                      </button>
                    )}
                    {canEdit && d.Status === "Executed" && regCopy && !["Verified", "Uploaded"].includes(regCopy.Status) && (
                      <button type="button" className={GRID_BTN} disabled={!!busy} onClick={() => pickFile("registry/copy")}>
                        <Upload size={12} /> Upload
                      </button>
                    )}
                    {canEdit && regCopy?.Status === "Uploaded" && (
                      <>
                        <button
                          type="button"
                          className={GRID_BTN_BRAND}
                          disabled={!!busy}
                          onClick={() => call("copy", "registry/copy/verify", {}, "Verified")}
                        >
                          Verify
                        </button>
                        <button
                          type="button"
                          className={GRID_BTN}
                          disabled={!!busy}
                          onClick={() => reject("copy", "registry/copy/reject", "Reject the copy")}
                        >
                          Reject
                        </button>
                      </>
                    )}
                  </div>

                  {canEdit && d.Status === "Executed" && (
                    <div className="grid sm:grid-cols-[1fr_200px_auto] gap-2.5 items-end pt-1">
                      <div>
                        <label className={`block mb-1 ${GRID_LABEL}`}>Registration no.</label>
                        <input
                          className={`${GRID_INPUT} h-9`}
                          value={f.RegNo}
                          onChange={(e) => setF({ ...f, RegNo: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className={`block mb-1 ${GRID_LABEL}`}>Registered on</label>
                        <DateInput
                          className={`${GRID_INPUT} h-9`}
                          max={localDay()}
                          value={f.RegDate}
                          onChange={(e: any) => setF({ ...f, RegDate: e.target.value })}
                        />
                      </div>
                      <button
                        type="button"
                        className={GRID_BTN_BRAND}
                        disabled={!f.RegNo.trim() || !f.RegDate || regCopy?.Status !== "Verified" || !!busy}
                        onClick={() => call("done", "registry/complete", { RegNo: f.RegNo, RegDate: f.RegDate }, "Registered")}
                      >
                        Mark registered
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === "History" && (
            <ol className="rounded-xl border border-border divide-y divide-border overflow-hidden">
              {st.history.map((h: any, i: number) => (
                <li key={i} className="text-sm flex flex-wrap items-start gap-3 px-4 py-3 bg-card">
                  <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground w-44 shrink-0 tabular-nums pt-0.5">
                    <Clock size={12} /> {when(h.At)}
                  </span>
                  <div className="flex-1 min-w-[200px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-foreground">{h.Action}</span>
                      <span className="inline-flex items-center h-4 px-1.5 rounded bg-muted text-[0.625rem] font-medium text-muted-foreground">
                        {h.ActorType === "Portal" ? "Portal" : h.ActorType === "Proxy" ? "On behalf" : "Staff"}
                      </span>
                    </div>
                    <span className="block text-xs text-muted-foreground mt-0.5">
                      {h.ActorType === "Portal"
                        ? `${h.PortalName || h.Party} in the portal`
                        : h.ActorType === "Proxy"
                          ? `${h.ActorName || "Staff"} for the ${String(h.Party || "party").toLowerCase()} (${
                              h.Method === "InPerson" ? "in person" : h.Method
                            })`
                          : h.ActorName || "Staff"}
                      {h.Remarks ? ` · ${h.Remarks}` : ""}
                    </span>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
}

export default TransferDeedDetail;
