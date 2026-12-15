// CRM Parking Booking (/crm/parking-booking):
// Start new Parking-only Applications with purpose-built steps
// (1. Applicant & Parking -> 2. Bank / KYC -> 3. Co-Applicant -> 4. Documents
//  -> 5. Payment & Submit -> Auto-creates Parking-Only Booking), attach slots
// to existing Applications/Bookings, or collect/release legacy standalone slots.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Car, CheckCircle2, ChevronLeft, ChevronRight, Download, ExternalLink,
  FileBadge, FileSignature, Grid3X3, IdCard, IndianRupee, Landmark, Lock, MoreHorizontal,
  ParkingSquare, Pencil, Phone, Play, Plus, RefreshCw, ShieldAlert, Trash2, User, Wallet, XCircle,
} from "lucide-react";
import { CrmStatus, isBookingClosed } from "@/constants/crmStatuses";
import { panDisplay } from "@/lib/panDisplay";
import { round2, sumMoney, usePriceQuote } from "@/lib/crmPriceQuote";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { translateError } from "@/lib/translateError";
import { useAuth } from "@/contexts/AuthContext";
import { useCanApprove } from "@/hooks/useCanApprove";
import { usePageRights } from "@/hooks/usePageRights";
import { useSearchAsYouType } from "@/hooks/useSearchAsYouType";
import { type CrmSort } from "@/hooks/useCrmListState";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SearchableSelect } from "@/components/SearchableSelect";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { CrmCompanyProjectBlockFilter, type CrmCompanyProjectBlockValue } from "@/components/crm/CrmCompanyProjectBlockFilter";
import { ApplicantNames, coApplicantsOf, useCoApplicantNames } from "@/components/crm/ApplicantNames";
import { SentBackNote, useSentBack, useSentBackStates } from "@/components/crm/CrmListToolbar";
import { fmtRupees } from "@/components/crm/FinancialStatusBar";
import { getStatusLabel } from "@/components/StatusBadge";
import {
  CrmGrid, GRID_BTN, GRID_CARD, GRID_KEY, GRID_KEY_BRAND, GRID_MENU_GLASS, GridColumnChooser,
  GridGuidance, GridHighlights, GridSearch, GridStatusPill, GridTabs, GridToneMark, exportGrid,
  useGridPrefs, type GridCol,
} from "@/components/crm/CrmDataTable";
import { cn, naturalCompare } from "@/lib/utils";
import { BAND_DOT, CollectionBar, Initials, MoneyBand, asName } from "./payments/parts";
import { fmtShort } from "./payments/config";
import { getNextStep, workflowStageLabel } from "./bookings/config";
import {
  BANK_DETAIL_API, CorrectionBanner, PAY_MODES, checklistStep, fetchBrokers, fetchCustomers,
  fetchPaymentPlans, fetchProjects, inputCls, KEY_INK, KEY_LINE, labelCls,
  RULE, RULE_SOFT,
} from "./applications/config";

const PARKING_CHECKLIST_STEP: Record<string, number> = {
  ProjectUnitRate: 1,
  PaymentPlanAmounts: 1,
  BrokerDetails: 1,
  SourceAssignment: 1,
  ParkingExtraCharges: 1,
  ApplicantKyc: 2,
  Documents: 4,
  BankDepositMode: 5,
};
import { GstBreakdownBox, QuoteSchedule } from "./applications/GstBreakdown";
import { BankDetailsStep } from "./applications/BankDetailsStep";
import { CoApplicantStep } from "./applications/CoApplicantStep";
import { AttachmentsStep } from "./applications/AttachmentsStep";
import { localDay } from "./salesDeed/config";

const API = "/api/crm/parking";
const APP_API = "/api/crm/applications";
const fieldCls = `${inputCls} rounded-md`;
const selectTriggerCls = "h-9 w-full rounded-md border-foreground/40 bg-card text-sm text-foreground gap-2 [&>span]:truncate [&_svg]:shrink-0";

const WIZARD_STEP_LABELS = [
  "Applicant & Parking",
  "Bank / KYC",
  "Co-Applicant",
  "Documents",
  "Payment & Submit",
] as const;

interface StagedParkingSlot {
  key: string;
  ParkingMasterId: number | null;
  ParkingType: string;
  BlockName: string | null;
  ParkingSlotId: number;
  SlotNo: string;
  MasterRate: number | null;
  GstRate: number;
  Rate: string;
  NeedsRate: boolean;
  EditingRate: boolean;
}

type ViewTab = "parkingBooking" | "inProgress" | "linked" | "all" | "pending" | "paid";

const EMPTY_FORM = {
  mode: "new" as "new" | "existing",
  customerMode: "existing" as "existing" | "walkin",
  CustomerId: "",
  ApplicantName: "",
  Mobile: "",
  Email: "",
  ProjectId: "",
  ApplicationId: "",
  BlockId: "",
  // Attach-to-existing mode fields
  ParkingMasterId: "",
  ParkingType: "",
  ParkingSlotId: "",
  RateOverride: "",
  // Parking-only Application wizard fields (same as CrmApplication)
  DateOfApply: localDay(),
  PaymentPlanId: "",
  TokenValue: "",
  PaymentMode: "",
  ChequeNo: "",
  ChequeDate: "",
  TransactionRef: "",
  ViaBroker: false,
  BrokerId: "",
  BrokerageRatePercent: "",
  BrokeragePaymentPlan: "OneTime",
  Notes: "",
};

const TONE_EMERALD_TEXT = "text-emerald-400 [[data-theme]_&]:text-emerald-700";
const TONE_AMBER_TEXT = "text-amber-300 [[data-theme]_&]:text-amber-700";
const TONE_EMERALD_PILL = "bg-emerald-500/15 border-emerald-500/30 text-emerald-300 [[data-theme]_&]:bg-emerald-500/10 [[data-theme]_&]:border-emerald-500/25 [[data-theme]_&]:text-emerald-700";
const TONE_AMBER_PILL = "bg-amber-500/15 border-amber-500/30 text-amber-300 [[data-theme]_&]:bg-amber-500/10 [[data-theme]_&]:border-amber-500/30 [[data-theme]_&]:text-amber-700";
const TONE_PRIMARY_PILL = "bg-primary/15 border-primary/30 text-primary [[data-theme]_&]:bg-primary/10 [[data-theme]_&]:border-primary/25";
const STAGE_LABELS: Record<string, string> = {
  Review: "Data Review",
  MarketingHeadApproval: "MH Approval",
  DirectorApproval: "Director Approval",
  Confirmed: "Confirmed",
};

const inr = (n: number | null | undefined) => (n != null ? fmtRupees(Number(n)) : "—");
const formatDate = (s: string | null | undefined) =>
  (s ? new Date(s).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");
const errMessage = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

interface Allotment {
  Id: number;
  BookingId: number | null;
  ApplicationId: number | null;
  ApplicationNo?: string | null;
  AppIsParkingOnly?: boolean | number;
  BookingNo: string | null;
  BookingStatus: string | null;
  BookingWorkflowStage?: string | null;
  BookingIsParkingOnly?: boolean | number;
  BookingGrandTotal: number | null;
  BookingTotalPaid: number | null;
  ProjectName?: string | null;
  BlockName?: string | null;
  ApplicantName: string | null;
  Mobile: string | null;
  CurrentParkingType: string;
  SlotNo: string | null;
  ParkingSlotNo: string | null;
  Quantity: number;
  RateSnapshot: number | null;
  GstRateSnapshot: number | null;
  GstAmount: number | null;
  TotalAmount: number;
  PaymentStatus: typeof CrmStatus.PENDING | typeof CrmStatus.PAID | string;
  ReceiptNo: string | null;
  PaymentMode: string | null;
  PaymentReceivedDate: string | null;
  Notes: string | null;
  CreatedAt: string | null;
}

interface AvailableRate {
  ParkingMasterId: number | null;
  ParkingType: string;
  Charge: number | null;
  GstRate: number;
  BlockId?: number | null;
  BlockName?: string | null;
  HasSlots?: boolean;
  NoInventory?: boolean;
  SoldOutProjectWide?: boolean;
  FreeCountProjectWide?: number;
  AvailableSlots: { Id: number; SlotNo: string }[];
  NeedsRate?: boolean;
}

interface AppOption {
  Id: number;
  ApplicationNo: string;
  CustomerId?: number | null;
  ApplicantName: string | null;
  Mobile: string | null;
  Email?: string | null;
  ProjectId: number | null;
  ProjectMasterName?: string | null;
  Status?: string | null;
  Stage?: string | null;
  CurrentStep?: number | null;
  PaymentPlanId?: number | null;
  DateOfApply?: string | null;
  TokenValue?: number | null;
  BookingAmount?: number | null;
  PaymentMode?: string | null;
  BrokerId?: number | null;
  BrokerageRatePercent?: number | null;
  BrokeragePaymentPlan?: string | null;
  Notes?: string | null;
  ParkingHoldSlots?: string | null;
  IsPlotSale?: boolean | number;
  IsParkingOnly?: boolean | number;
  BookingId?: number | null;
  BookingNo?: string | null;
  CreatedAt?: string | null;
}

async function fetchParkingApplications(cpb: CrmCompanyProjectBlockValue): Promise<AppOption[]> {
  const params = new URLSearchParams({ isParkingOnly: "1" });
  if (cpb.companyId) params.set("companyId", cpb.companyId);
  if (cpb.projectId) params.set("projectId", cpb.projectId);
  const r = await fetchWithAuth(`${APP_API}?${params}`);
  const d = await r.json().catch(() => null);
  if (!r.ok) return [];
  return Array.isArray(d) ? d : Array.isArray(d?.rows) ? d.rows : [];
}

interface BlockOption {
  Id: number;
  ProjectId: number;
  Name?: string;
  BlockName?: string;
}

async function fetchAllotments(cpb: CrmCompanyProjectBlockValue): Promise<Allotment[]> {
  const params = new URLSearchParams();
  if (cpb.companyId) params.set("companyId", cpb.companyId);
  if (cpb.projectId) params.set("projectId", cpb.projectId);
  if (cpb.blockId) params.set("blockId", cpb.blockId);
  const r = await fetchWithAuth(`${API}${params.toString() ? `?${params}` : ""}`);
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error(d?.error || "Couldn't load the parking allotments.");
  return Array.isArray(d) ? d : [];
}

async function fetchParkingBookings(cpb: CrmCompanyProjectBlockValue): Promise<any[]> {
  const params = new URLSearchParams({ isParkingOnly: "1", includeCancelled: "1" });
  if (cpb.companyId) params.set("companyId", cpb.companyId);
  if (cpb.projectId) params.set("projectId", cpb.projectId);
  if (cpb.blockId) params.set("blockId", cpb.blockId);
  const r = await fetchWithAuth(`/api/crm/bookings?${params}`);
  const d = await r.json().catch(() => null);
  if (!r.ok) return [];
  return Array.isArray(d) ? d : Array.isArray(d?.rows) ? d.rows : [];
}

async function fetchApplications(): Promise<AppOption[]> {
  const r = await fetchWithAuth(`${APP_API}?includeConverted=1`);
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error(d?.error || "Couldn't load the applications.");
  return Array.isArray(d) ? d : Array.isArray(d?.rows) ? d.rows : [];
}

async function fetchBlocks(): Promise<BlockOption[]> {
  try {
    const r = await fetchWithAuth("/api/block-master");
    return r.ok ? r.json() : [];
  } catch {
    return [];
  }
}

async function fetchAvailable(projectId: number, blockId?: string, applicationId?: number | null): Promise<AvailableRate[]> {
  const params = new URLSearchParams({ projectId: String(projectId) });
  if (blockId) params.set("blockId", blockId);
  if (applicationId != null) params.set("applicationId", String(applicationId));
  const r = await fetchWithAuth(`${API}/available?${params}`);
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error(d?.error || "Couldn't load the parking slots.");
  return d?.rates || [];
}

function bookingCollectedPct(a: Allotment): number {
  const total = Number(a.BookingGrandTotal || 0);
  if (total <= 0) return 0;
  return Math.min(100, Math.round((Number(a.BookingTotalPaid || 0) / total) * 100));
}

function allotmentStateLabel(a: Allotment): string {
  if (a.BookingId != null) {
    if (a.BookingStatus === CrmStatus.APPROVED) return "Approved Booking";
    return STAGE_LABELS[a.BookingWorkflowStage || "Review"] || a.BookingStatus || "With Booking";
  }
  return a.PaymentStatus === CrmStatus.PAID ? "Paid" : "Payment Pending";
}

function slotCodeOf(a: Allotment): string {
  return a.SlotNo || a.ParkingSlotNo || "—";
}

// ─── Allotment Inspection, Payment Collection & Release Modal ────────────────
function DetailDialog({
  a, canPay, canRelease, onClose, onMarkPaid, onRequestRelease, navigate,
}: {
  a: Allotment;
  canPay: boolean;
  canRelease: boolean;
  onClose: () => void;
  onMarkPaid: (mode: string, date: string) => Promise<void>;
  onRequestRelease: (a: Allotment) => void;
  navigate: (path: string) => void;
}) {
  const [mode, setMode] = useState("");
  const [date, setDate] = useState(localDay());
  const [paying, setPaying] = useState(false);
  const isLinked = a.BookingId != null;
  const isParkingBooking = !!a.BookingIsParkingOnly;
  const isPaid = a.PaymentStatus === CrmStatus.PAID;
  const pct = bookingCollectedPct(a);

  const handlePay = async () => {
    setPaying(true);
    try {
      await onMarkPaid(mode, date);
    } catch (e: unknown) {
      toast.error(translateError(errMessage(e, "Couldn't record the payment.")));
    } finally {
      setPaying(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="crm-dialog max-w-2xl max-h-[90vh] overflow-y-auto thin-scroll p-5 gap-4 rounded-xl">
        <DialogHeader className="sr-only">
          <DialogTitle>Parking allotment {slotCodeOf(a)}</DialogTitle>
        </DialogHeader>

        <div className="min-w-0 space-y-4">
          <GridHighlights
            icon={Car}
            object={`${a.CurrentParkingType || "Parking"} · ${isLinked ? (isParkingBooking ? "Parking-Only Booking" : "Unit-Linked Booking") : "Standalone Allotment"}`}
            title={<span className="capitalize">{asName(a.ApplicantName)}</span>}
            status={
              <GridToneMark
                tone={(isLinked && a.BookingStatus === CrmStatus.APPROVED) || isPaid ? "done" : "waiting"}
                text={allotmentStateLabel(a)}
              />
            }
            sub={[
              `Slot ${slotCodeOf(a)}`,
              a.ProjectName,
              a.BlockName ? `Block ${a.BlockName}` : null,
              a.BookingNo || a.ApplicationNo,
              a.Mobile,
            ].filter(Boolean).join(" · ")}
            actions={
              <div className="pr-8 flex items-center gap-2">
                {a.BookingId != null ? (
                  <button
                    type="button"
                    onClick={() => { onClose(); navigate(`/crm/bookings?view=${a.BookingId}`); }}
                    className={`${KEY_INK} h-8 px-3`}
                  >
                    <ExternalLink size={12} /> Open Booking
                  </button>
                ) : a.ApplicationId != null ? (
                  <Link
                    to={a.AppIsParkingOnly ? `/crm/parking-booking?resume=${a.ApplicationId}` : `/crm/applications?id=${a.ApplicationId}`}
                    onClick={() => onClose()}
                    className={`${KEY_LINE} h-8 px-3`}
                  >
                    <ExternalLink size={12} /> {a.AppIsParkingOnly ? "Open Application" : "View Application"}
                  </Link>
                ) : null}
              </div>
            }
            fields={[
              { label: "Slot", value: <span className="font-mono">{slotCodeOf(a)}</span> },
              { label: "Parking type", value: a.CurrentParkingType || "—" },
              { label: "Base rate", value: inr(a.RateSnapshot) },
              { label: `GST${a.GstRateSnapshot ? ` (${a.GstRateSnapshot}%)` : ""}`, value: inr(a.GstAmount) },
              { label: "Total charge", value: inr(a.TotalAmount) },
              { label: "Allotted on", value: formatDate(a.CreatedAt) },
            ]}
          />

          {a.Notes && (
            <div className="border border-border bg-muted/20 px-3.5 py-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">Notes:</span> {a.Notes}
            </div>
          )}

          {isLinked ? (
            <div className="border border-border bg-card overflow-hidden">
              <div className="px-4 py-2.5 border-b border-border bg-muted/25 flex items-center justify-between gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => { onClose(); navigate(`/crm/bookings?view=${a.BookingId}`); }}
                  className="font-semibold font-mono text-foreground inline-flex items-center gap-1.5 hover:text-primary hover:underline cursor-pointer"
                >
                  <span>{a.BookingNo}</span>
                  <ExternalLink size={11} />
                </button>
                <span className="text-[0.6875rem] font-medium text-muted-foreground">
                  {a.BookingStatus === CrmStatus.APPROVED ? "Approved" : `Pending · ${STAGE_LABELS[a.BookingWorkflowStage || "Review"] || "Review"}`}
                </span>
              </div>

              <div className="p-4 space-y-3">
                {Number(a.BookingGrandTotal) > 0 && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs tabular-nums">
                      <span className="text-muted-foreground">Booking collected</span>
                      <span className="font-medium text-foreground">
                        {inr(a.BookingTotalPaid)} <span className="text-muted-foreground">of</span> {inr(a.BookingGrandTotal)} ({pct}%)
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-muted overflow-hidden">
                      <div className="h-full bg-emerald-500 transition-all" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                )}

                <GridGuidance
                  tone="moving"
                  title="Managed via Booking & Payment Schedule"
                  text={
                    isParkingBooking
                      ? "This parking sale is a Parking-Only Booking going through standard Review, Approval, and Payment Schedule collection. Open Booking to review checklist, approve, or record milestone payments."
                      : "This parking charge is rolled into the unit booking's grand total and milestones. Open the booking to record or inspect payments."
                  }
                />
              </div>
            </div>
          ) : isPaid ? (
            <section className="border border-border bg-card overflow-hidden">
              <div className="px-4 py-2.5 border-b border-border bg-muted/25 flex items-center gap-2 text-xs font-semibold text-foreground">
                <CheckCircle2 size={14} className={TONE_EMERALD_TEXT} />
                <span>Payment Received</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 p-4 text-xs">
                <div>
                  <div className="text-muted-foreground">Receipt No.</div>
                  <div className="font-mono font-semibold text-foreground mt-0.5 tabular-nums">{a.ReceiptNo || "—"}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Payment mode</div>
                  <div className="font-medium text-foreground mt-0.5">{a.PaymentMode || "—"}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Received date</div>
                  <div className="font-medium text-foreground mt-0.5 tabular-nums">{formatDate(a.PaymentReceivedDate)}</div>
                </div>
              </div>
            </section>
          ) : canPay ? (
            <section className="border border-amber-500/35 bg-amber-500/[0.05] overflow-hidden">
              <div className="px-4 py-2.5 border-b border-amber-500/20 flex items-center justify-between gap-2 text-xs">
                <span className={cn("font-semibold", TONE_AMBER_TEXT)}>Collect Standalone Payment</span>
                <span className="font-bold text-foreground tabular-nums text-sm">{inr(a.TotalAmount)} due</span>
              </div>
              <div className="p-4 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className={labelCls}>Payment mode *</label>
                    <Select value={mode || "__none__"} onValueChange={(v) => setMode(v === "__none__" ? "" : v)}>
                      <SelectTrigger className={selectTriggerCls}>
                        <SelectValue placeholder="Select mode…" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">Select mode…</SelectItem>
                        {PAY_MODES.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <label className={labelCls}>Received on *</label>
                    <DateInput value={date} onChange={(e) => setDate(e.target.value)} max={localDay()} className={`${fieldCls} tabular-nums`} />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <span className="text-[0.6875rem] text-muted-foreground">
                    Generates a PARK receipt number and posts to the ledger.
                  </span>
                  <button
                    type="button"
                    onClick={handlePay}
                    disabled={paying || !mode || !date}
                    className={`${KEY_INK} h-9 px-3.5`}
                  >
                    <CheckCircle2 size={13} />
                    <span>{paying ? "Recording…" : `Record payment · ${inr(a.TotalAmount)}`}</span>
                  </button>
                </div>
              </div>
            </section>
          ) : (
            <GridGuidance
              tone="waiting"
              title="Standalone payment pending"
              text={`Amount due: ${inr(a.TotalAmount)}. You don't have permission to record payment here.`}
            />
          )}

          {canRelease && (
            <section className="border border-destructive/30 bg-destructive/[0.04] p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <div className="text-xs font-semibold text-destructive flex items-center gap-1.5">
                  <ShieldAlert size={13} />
                  <span>Release Slot Back to Inventory</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {isPaid
                    ? "This allotment is paid — release is blocked."
                    : isLinked
                      ? "Frees the slot and recalculates the booking's grand total and remaining milestones."
                      : "Returns this standalone slot to available inventory."}
                </p>
              </div>
              {!isPaid && (
                <button
                  type="button"
                  onClick={() => onRequestRelease(a)}
                  className="inline-flex items-center gap-1.5 h-8 px-3 border border-destructive text-destructive text-xs font-medium hover:bg-destructive hover:text-destructive-foreground transition-colors"
                >
                  Release slot…
                </button>
              )}
            </section>
          )}

          <div className="flex justify-end gap-2 pt-3" style={{ borderTop: RULE_SOFT }}>
            <button type="button" onClick={onClose} className={`${KEY_LINE} h-8 px-3`}>Close</button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ─── Main Parking Booking & Applications Page ────────────────────────────────
const CrmParkingBooking: React.FC = () => {
  const { currentUser, canDoAction } = useAuth();
  const rights = usePageRights("crm-parking-booking");
  const qc = useQueryClient();
  const navigate = useNavigate();
  const canRelease = useCanApprove("crm-parking-release");

  const [sp, setSp] = useSearchParams();
  const allotmentIdFilter = sp.get("allotmentId");
  const resumeAppParam = sp.get("resume");
  const resumeStepParam = sp.get("step");
  const [deepLinkDone, setDeepLinkDone] = useState(false);
  const [resumeLinkHandled, setResumeLinkHandled] = useState("");
  const [hasWizardBooking, setHasWizardBooking] = useState(false);

  const [tab, setTab] = useState<ViewTab>("parkingBooking");
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [cpb, setCpbRaw] = useState<CrmCompanyProjectBlockValue>({ companyId: "", projectId: "", blockId: "" });
  const [sort, setSort] = useState<CrmSort>({ key: "CreatedAt", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [bookingSort, setBookingSort] = useState<CrmSort>({ key: "CreatedAt", dir: "desc" });
  const [bookingPage, setBookingPage] = useState(1);
  const [bookingPageSize, setBookingPageSize] = useState(25);
  const [appSort, setAppSort] = useState<CrmSort>({ key: "CreatedAt", dir: "desc" });
  const [appPage, setAppPage] = useState(1);
  const [appPageSize, setAppPageSize] = useState(25);

  // 5-step Parking Application Wizard state
  const [newDialogOpen, setNewDialogOpen] = useState(false);
  const [step, setStep] = useState(1);
  const [maxStepReached, setMaxStepReached] = useState(1);
  const [applicationId, setApplicationId] = useState<number | null>(null);
  const [applicationNo, setApplicationNo] = useState<string | null>(null);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [stagedSlots, setStagedSlots] = useState<StagedParkingSlot[]>([]);
  const [editingSlotKey, setEditingSlotKey] = useState<string | null>(null);
  const [editingSlotRate, setEditingSlotRate] = useState("");
  const [savingSlotRate, setSavingSlotRate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [addingSlot, setAddingSlot] = useState(false);
  const saveBankDetailsRef = useRef<null | (() => Promise<void>)>(null);
  const [selected, setSelected] = useState<Allotment | null>(null);

  const [releaseTarget, setReleaseTarget] = useState<Allotment | null>(null);
  const [releaseReason, setReleaseReason] = useState("");
  const [releaseConfirmText, setReleaseConfirmText] = useState("");
  const [releaseSaving, setReleaseSaving] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<AppOption | null>(null);

  useSearchAsYouType(searchInput, (v) => { setSearch(v); setPage(1); setBookingPage(1); setAppPage(1); });

  const { data: allotments = [], isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ["crm-parking-all", cpb],
    queryFn: () => fetchAllotments(cpb),
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });

  const { data: parkingBookingsRaw = [], isLoading: parkingBookingsLoading, isFetching: parkingBookingsFetching, refetch: refetchParkingBookings } = useQuery({
    queryKey: ["crm-parking-bookings-list", cpb],
    queryFn: () => fetchParkingBookings(cpb),
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });

  const { data: inProgressParkingApps = [], isLoading: appsInProgressLoading, isFetching: appsInProgressFetching, refetch: refetchParkingApps } = useQuery({
    queryKey: ["crm-parking-apps", cpb],
    queryFn: () => fetchParkingApplications(cpb),
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });
  const sentBackByBooking = useSentBackStates("BookingId");
  const { data: sentBackData } = useSentBack();
  const { data: coNames } = useCoApplicantNames();
  const [appActionBusyId, setAppActionBusyId] = useState<number | null>(null);

  const openAllotment = useCallback((a: Allotment) => {
    setSelected(a);
    setSp((p) => { p.set("allotmentId", String(a.Id)); return p; }, { replace: true });
  }, [setSp]);
  const closeAllotment = useCallback(() => {
    setSelected(null);
    setSp((p) => { p.delete("allotmentId"); return p; }, { replace: true });
  }, [setSp]);

  useEffect(() => {
    if (!allotmentIdFilter || deepLinkDone || isLoading) return;
    const match = allotments.find((a) => String(a.Id) === allotmentIdFilter);
    if (match) {
      setDeepLinkDone(true);
      setSelected(match);
    } else {
      setSp((p) => { p.delete("allotmentId"); return p; }, { replace: true });
    }
  }, [allotmentIdFilter, deepLinkDone, allotments, isLoading, setSp]);

  // Modal queries
  const { data: applications = [], isError: appsError, error: appsErr } = useQuery({
    queryKey: ["crm-applications-dropdown"],
    queryFn: fetchApplications,
    staleTime: 60_000,
    enabled: newDialogOpen && form.mode === "existing",
  });
  const { data: customers = [] } = useQuery({
    queryKey: ["crm-customers-dropdown"],
    queryFn: fetchCustomers,
    staleTime: 60_000,
    enabled: newDialogOpen && form.mode === "new" && form.customerMode === "existing",
  });
  const { data: projects = [] } = useQuery({
    queryKey: ["unit-master-projects"],
    queryFn: fetchProjects,
    staleTime: 5 * 60_000,
    enabled: newDialogOpen && form.mode === "new",
  });
  const { data: blocks = [] } = useQuery({
    queryKey: ["block-master"],
    queryFn: fetchBlocks,
    staleTime: 5 * 60_000,
    enabled: newDialogOpen,
  });
  const { data: paymentPlans = [] } = useQuery({
    queryKey: ["crm-payment-plans"],
    queryFn: fetchPaymentPlans,
    staleTime: 5 * 60_000,
    enabled: newDialogOpen && form.mode === "new",
  });
  const { data: brokers = [] } = useQuery({
    queryKey: ["crm-brokers"],
    queryFn: fetchBrokers,
    staleTime: 5 * 60_000,
    enabled: newDialogOpen && form.mode === "new" && form.ViaBroker,
  });

  // Live Application-stage Parking holds (once draft application exists)
  const { data: detailParkingAllotments = [], isLoading: detailParkingLoading, refetch: refetchDetailParking } = useQuery({
    queryKey: ["crm-app-parking", applicationId],
    queryFn: async () => {
      const r = await fetchWithAuth(`${API}/application/${applicationId}`);
      return r.ok ? r.json() : [];
    },
    enabled: newDialogOpen && applicationId != null,
  });

  const selectedCustomer = useMemo(() =>
    (customers as any[]).find((c: any) => String(c.Id) === form.CustomerId) || null,
    [customers, form.CustomerId],
  );
  const selectedApp = form.mode === "existing" ? applications.find((a) => String(a.Id) === form.ApplicationId) : undefined;
  const formProjectId: number | null =
    form.mode === "new"
      ? (form.ProjectId ? Number(form.ProjectId) : null)
      : (selectedApp?.ProjectId ?? null);

  // Parking slot availability — shared for BOTH New Application Step 1 and Existing Application mode
  const { data: rates = [], isLoading: ratesLoading, isError: ratesError, error: ratesErr, refetch: refetchAvailable } = useQuery({
    queryKey: ["crm-parking-available", formProjectId, form.BlockId, applicationId],
    queryFn: () => fetchAvailable(formProjectId as number, form.BlockId, applicationId),
    enabled: newDialogOpen && formProjectId != null,
  });
  const stagedSlotIds = useMemo(() => new Set(stagedSlots.map((s) => s.ParkingSlotId)), [stagedSlots]);
  const selectableRates = useMemo(
    () => rates.map((r) => {
      const freeSlots = (r.AvailableSlots || []).filter((s) => !stagedSlotIds.has(s.Id));
      return {
        ...r,
        rateKey: r.ParkingMasterId != null ? `pm:${r.ParkingMasterId}` : `type:${r.ParkingType}`,
        AvailableSlots: freeSlots,
      };
    }),
    [rates, stagedSlotIds],
  );
  const selectedRateKey = form.ParkingMasterId
    ? `pm:${form.ParkingMasterId}`
    : form.ParkingType ? `type:${form.ParkingType}` : "";
  const selectedRate = selectableRates.find((r) => r.rateKey === selectedRateKey);

  const blocksForProject = useMemo(
    () => blocks.filter((b) => formProjectId != null && String(b.ProjectId) === String(formProjectId)),
    [blocks, formProjectId],
  );

  const activePaymentPlans = useMemo(() => {
    const all = (paymentPlans as any[]).filter((p: any) => p.IsActive);
    if (!formProjectId) return all;
    const tagged = all.filter((p: any) => p.ProjectIds && String(p.ProjectIds).split(",").includes(String(formProjectId)));
    return tagged.length ? tagged : all;
  }, [paymentPlans, formProjectId]);

  const selectedPlanObj = useMemo(
    () => activePaymentPlans.find((p: any) => String(p.Id) === form.PaymentPlanId) || null,
    [activePaymentPlans, form.PaymentPlanId],
  );
  const selectedPlanBookingAmount = Number(selectedPlanObj?.BookingAmount || 0);
  const selectedBroker = useMemo(
    () => (brokers as any[]).find((b: any) => String(b.LHeadId) === form.BrokerId) || null,
    [brokers, form.BrokerId],
  );

  const activeParkingBases = useMemo(() => {
    if (applicationId != null) {
      return (detailParkingAllotments as any[]).map((pk) => (Number(pk.RateSnapshot) || 0) * (Number(pk.Quantity) || 1));
    }
    return stagedSlots.map((s) => Math.max(0, Number(s.Rate) || 0));
  }, [applicationId, detailParkingAllotments, stagedSlots]);

  const activeParkingSlotIds = useMemo(
    () => (applicationId != null ? (detailParkingAllotments as any[]) : stagedSlots).map((s) => Number(s.ParkingSlotId)).filter((n) => n > 0),
    [applicationId, detailParkingAllotments, stagedSlots],
  );

  // Live server quote for Parking-Only application (Step 1 right panel & Step 5 final review)
  const { data: quote, isFetching: quoteLoading } = usePriceQuote(
    newDialogOpen && form.mode === "new" && activeParkingBases.length > 0 ? {
      unitIds: [],
      plotIds: [],
      isParkingOnly: true,
      parkingBases: activeParkingBases,
      parkingSlotIds: activeParkingSlotIds,
      extraAmounts: [],
      paymentPlanId: form.PaymentPlanId || null,
      bookingAmount: form.TokenValue || null,
      customerId: form.CustomerId || null,
    } : null,
  );

  const parkingTypes = useMemo(() => {
    const set = new Set<string>();
    for (const a of allotments) if (a.CurrentParkingType) set.add(a.CurrentParkingType);
    return Array.from(set).sort(naturalCompare);
  }, [allotments]);

  const matchesSearchAndType = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (a: Allotment) => {
      if (typeFilter !== "all" && a.CurrentParkingType !== typeFilter) return false;
      if (q) {
        const hay = [a.ApplicantName, a.Mobile, a.BookingNo, a.ApplicationNo, a.ProjectName, a.SlotNo, a.ParkingSlotNo, a.CurrentParkingType, a.ReceiptNo]
          .filter(Boolean).join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    };
  }, [typeFilter, search]);

  const metrics = useMemo(() => {
    const scoped = allotments.filter(matchesSearchAndType);
    const parkingBookings = scoped.filter((a) => !!a.BookingIsParkingOnly);
    const linked = scoped.filter((a) => a.BookingId != null && !a.BookingIsParkingOnly);
    const standalone = scoped.filter((a) => a.BookingId == null);
    const pending = standalone.filter((a) => a.PaymentStatus !== CrmStatus.PAID);
    const paid = standalone.filter((a) => a.PaymentStatus === CrmStatus.PAID);

    // Booking-level financials for Parking-Only Bookings (never double-counted per slot)
    const activeDeals = parkingBookingsRaw.filter((b: any) => !isBookingClosed(b.Status));
    const uniqueDealSum = sumMoney(activeDeals, (b: any) => Number(b.GrandTotal || b.ParkingTotal || 0));
    const parkingOnlyCleared = sumMoney(activeDeals, (b: any) => Number(b.TotalCleared || 0) + Number(b.ApprovedOnAccount || 0));
    const parkingOnlyDue = Math.max(0, round2(uniqueDealSum - parkingOnlyCleared));
    const linkedSum = sumMoney(linked, (a) => a.TotalAmount);
    const pendingSum = sumMoney(pending, (a) => a.TotalAmount);
    const paidSum = sumMoney(paid, (a) => a.TotalAmount);
    const parkingBookingSum = activeDeals.length > 0 ? uniqueDealSum : sumMoney(parkingBookings, (a) => a.TotalAmount);
    const totalPortfolioValue = round2(parkingBookingSum + linkedSum + pendingSum + paidSum);

    return {
      scopedCount: scoped.length,
      parkingBookingCount: parkingBookings.length,
      parkingDealCount: activeDeals.length || new Set(parkingBookings.map((a) => a.BookingId)).size,
      parkingBookingSum,
      parkingOnlyCleared,
      parkingOnlyDue,
      linkedCount: linked.length,
      linkedSum,
      standaloneCount: standalone.length,
      pendingCount: pending.length,
      pendingSum,
      paidCount: paid.length,
      paidSum,
      totalPortfolioValue,
    };
  }, [allotments, matchesSearchAndType, parkingBookingsRaw]);

  const slotsByBookingId = useMemo(() => {
    const map = new Map<number, Allotment[]>();
    for (const a of allotments) {
      if (a.BookingId == null) continue;
      const arr = map.get(a.BookingId) || [];
      arr.push(a);
      map.set(a.BookingId, arr);
    }
    return map;
  }, [allotments]);

  const filteredParkingBookings = useMemo(() => {
    const q = search.trim().toLowerCase();
    return parkingBookingsRaw.filter((b: any) => {
      const bookingSlots = slotsByBookingId.get(b.Id) || [];
      if (typeFilter !== "all" && !bookingSlots.some((s) => s.CurrentParkingType === typeFilter)) return false;
      if (q) {
        const hay = [
          b.ApplicantName, b.Mobile, b.BookingNo, b.ApplicationNo, b.ProjectName, b.BlockName,
          ...bookingSlots.map((s) => `${s.SlotNo || s.ParkingSlotNo || ""} ${s.CurrentParkingType || ""}`),
        ].filter(Boolean).join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [parkingBookingsRaw, slotsByBookingId, typeFilter, search]);

  const sortedParkingBookings = useMemo(() => {
    const dir = bookingSort.dir === "desc" ? -1 : 1;
    const list = [...filteredParkingBookings];
    list.sort((a: any, b: any) => {
      let cmp = 0;
      switch (bookingSort.key) {
        case "ApplicantName": cmp = naturalCompare(a.ApplicantName || "", b.ApplicantName || ""); break;
        case "BookingNo": cmp = naturalCompare(a.BookingNo || "", b.BookingNo || ""); break;
        case "Value": cmp = (Number(a.GrandTotal || a.ParkingTotal || 0)) - (Number(b.GrandTotal || b.ParkingTotal || 0)); break;
        case "Status": cmp = naturalCompare(a.Status || "", b.Status || ""); break;
        default: cmp = (a.CreatedAt || "").localeCompare(b.CreatedAt || "");
      }
      return cmp * dir;
    });
    return list;
  }, [filteredParkingBookings, bookingSort]);

  const pagedParkingBookings = useMemo(() => {
    const start = (bookingPage - 1) * bookingPageSize;
    return sortedParkingBookings.slice(start, start + bookingPageSize);
  }, [sortedParkingBookings, bookingPage, bookingPageSize]);

  const filtered = useMemo(() => {
    return allotments.filter((a) => {
      if (!matchesSearchAndType(a)) return false;
      if (tab === "parkingBooking") return !!a.BookingIsParkingOnly;
      if (tab === "linked") return a.BookingId != null && !a.BookingIsParkingOnly;
      if (tab === "pending") return a.BookingId == null && a.PaymentStatus !== CrmStatus.PAID;
      if (tab === "paid") return a.BookingId == null && a.PaymentStatus === CrmStatus.PAID;
      return true;
    });
  }, [allotments, matchesSearchAndType, tab]);

  const filteredInProgressApps = useMemo(() => {
    const q = search.trim().toLowerCase();
    return inProgressParkingApps.filter((a) => {
      if (a.BookingId != null) return false;
      if (["Cancelled", "Rejected", "Expired", "Converted"].includes(String(a.Status || ""))) return false;
      if (q) {
        const hay = [a.ApplicantName, a.Mobile, a.ApplicationNo, a.ProjectMasterName, a.ParkingHoldSlots]
          .filter(Boolean).join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [inProgressParkingApps, search]);

  const invalidateAllParking = () => {
    ["crm-parking-all", "crm-parking-bookings-list", "crm-parking-apps", "crm-parking-available", "parking-matrix", "crm-applications-dropdown", "crm-customers-dropdown", "crm-apps", "crm-bookings"].forEach((k) =>
      qc.invalidateQueries({ queryKey: [k] }),
    );
  };

  const openAttachForApp = useCallback((appIdVal: number | string | null | undefined) => {
    if (!appIdVal) return;
    setForm({ ...EMPTY_FORM, mode: "existing", ApplicationId: String(appIdVal) });
    setStagedSlots([]);
    setApplicationId(null);
    setApplicationNo(null);
    setHasWizardBooking(false);
    setStep(1);
    setMaxStepReached(1);
    setNewDialogOpen(true);
  }, []);

  const firstBookingCorrectionStep = useCallback((bookingIdVal: number) => {
    const steps = ((sentBackData?.rows || []) as any[])
      .filter((r) => r.BookingId === bookingIdVal && r.Kind === "review" && r.State === "SentBack")
      .map((r) => {
        const mapped = PARKING_CHECKLIST_STEP[r.ItemKey];
        if (mapped) return mapped;
        const appStep = checklistStep(r.ItemKey);
        return appStep === 7 ? 5 : appStep === 6 ? 4 : appStep === 5 ? 3 : appStep === 4 ? 2 : 1;
      });
    return steps.length ? Math.min(...steps) : 5;
  }, [sentBackData]);

  const resetWizard = () => {
    setForm({ ...EMPTY_FORM });
    setStagedSlots([]);
    setEditingSlotKey(null);
    setEditingSlotRate("");
    setStep(1);
    setMaxStepReached(1);
    setApplicationId(null);
    setApplicationNo(null);
    setHasWizardBooking(false);
    setResumeLinkHandled("");
    setNewDialogOpen(false);
    setSp((p) => { p.delete("resume"); p.delete("step"); return p; }, { replace: true });
  };

  const saveApplicationFields = async (patch: Record<string, any>) => {
    if (applicationId == null) return;
    const res = await fetchWithAuth(`${APP_API}/${applicationId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      throw new Error(d.error || "Save failed");
    }
  };

  const advanceStep = (n: number) => {
    setStep(n);
    setMaxStepReached((m) => Math.max(m, n));
    saveApplicationFields({ CurrentStep: n }).catch(() => {});
  };

  // Pick/add a parking slot in Step 1 (staged locally before draft exists, or held live if draft already created)
  const commitSelectedSlot = async (slotIdStr: string, explicitRate?: string) => {
    if (!selectedRate || !slotIdStr) return;
    const slotObj = selectedRate.AvailableSlots.find((s) => String(s.Id) === slotIdStr);
    if (!slotObj) return;
    const rateStr = explicitRate !== undefined ? explicitRate : (form.RateOverride || (selectedRate.Charge != null ? String(selectedRate.Charge) : ""));
    const numRate = Number(rateStr);
    if (selectedRate.NeedsRate && (!Number.isFinite(numRate) || numRate <= 0)) {
      return void toast.warning("Enter a positive rate for this parking type");
    }
    if (rateStr !== "" && (!Number.isFinite(numRate) || numRate <= 0)) {
      return void toast.warning("Rate must be a positive amount");
    }

    if (applicationId == null) {
      setStagedSlots((prev) => [
        ...prev,
        {
          key: `${selectedRate.rateKey}-${slotObj.Id}`,
          ParkingMasterId: selectedRate.ParkingMasterId,
          ParkingType: selectedRate.ParkingType,
          BlockName: selectedRate.BlockName ?? null,
          ParkingSlotId: slotObj.Id,
          SlotNo: slotObj.SlotNo,
          MasterRate: selectedRate.Charge,
          GstRate: selectedRate.GstRate ?? 0,
          Rate: rateStr || String(selectedRate.Charge || 0),
          NeedsRate: !!selectedRate.NeedsRate,
          EditingRate: false,
        },
      ]);
      setForm((f) => ({ ...f, ParkingSlotId: "" }));
      return;
    }

    setAddingSlot(true);
    try {
      const body: Record<string, any> = {
        ApplicationId: applicationId,
        ParkingSlotId: slotObj.Id,
        Quantity: 1,
      };
      if (selectedRate.NeedsRate) {
        body.ParkingType = selectedRate.ParkingType;
        body.RateOverride = numRate;
      } else {
        body.ParkingMasterId = selectedRate.ParkingMasterId;
        if (rateStr !== "" && numRate !== Number(selectedRate.Charge)) {
          body.RateOverride = numRate;
        }
      }
      const res = await fetchWithAuth(`${API}/standalone`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Couldn't add parking slot");
      toast.success(`Slot ${slotObj.SlotNo} added`);
      setForm((f) => ({ ...f, ParkingSlotId: "" }));
      refetchDetailParking();
      refetchAvailable();
    } catch (e: unknown) {
      toast.error(translateError(errMessage(e, "Couldn't add parking slot.")));
    } finally {
      setAddingSlot(false);
    }
  };

  const handleRemoveHeldSlot = async (allotmentRow: any) => {
    if (hasWizardBooking && (detailParkingAllotments as any[]).length <= 1) {
      toast.warning("A parking-only booking must keep at least one parking slot");
      return;
    }
    try {
      const endpoint = allotmentRow.Kind === "Hold"
        ? `${API}/hold/${allotmentRow.Id}`
        : `${API}/${allotmentRow.Id}?reason=${encodeURIComponent("Removed in application wizard")}`;
      const res = await fetchWithAuth(endpoint, { method: "DELETE" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Couldn't remove slot");
      refetchDetailParking();
      refetchAvailable();
      invalidateAllParking();
    } catch (e: unknown) {
      toast.error(translateError(errMessage(e, "Couldn't remove parking slot.")));
    }
  };

  const handleSaveHeldSlotRate = async (allotmentRow: any, nextRateStr: string) => {
    const rateNum = nextRateStr.trim() === "" ? null : Number(nextRateStr);
    if (rateNum !== null && (!Number.isFinite(rateNum) || rateNum <= 0)) {
      return void toast.warning("Enter a positive rate");
    }
    if (allotmentRow.Kind !== "Hold" && rateNum === null) {
      return void toast.warning("Enter a positive rate");
    }
    setSavingSlotRate(true);
    try {
      const endpoint = allotmentRow.Kind === "Hold" ? `${API}/hold/${allotmentRow.Id}` : `${API}/${allotmentRow.Id}`;
      const payload = allotmentRow.Kind === "Hold"
        ? { RateOverride: rateNum }
        : { Quantity: Number(allotmentRow.Quantity) || 1, RateOverride: rateNum };
      const res = await fetchWithAuth(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Couldn't update slot rate");
      toast.success("Slot rate updated");
      setEditingSlotKey(null);
      setEditingSlotRate("");
      refetchDetailParking();
      invalidateAllParking();
    } catch (e: unknown) {
      toast.error(translateError(errMessage(e, "Couldn't update slot rate.")));
    } finally {
      setSavingSlotRate(false);
    }
  };

  const handleResumeApplication = useCallback(async (app: AppOption, overrideStep?: number) => {
    const resumeStep = Math.min(5, Math.max(1, Number(app.CurrentStep) || 1));
    const targetStep = overrideStep != null && Number.isFinite(overrideStep)
      ? Math.min(5, Math.max(1, Math.trunc(overrideStep)))
      : resumeStep;
    const bankDetail = await fetchWithAuth(`${BANK_DETAIL_API}/application/${app.Id}`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    setApplicationId(app.Id);
    setApplicationNo(app.ApplicationNo || `APP #${app.Id}`);
    setHasWizardBooking(!!app.BookingId);
    setStagedSlots([]);
    setForm({
      ...EMPTY_FORM,
      mode: "new",
      customerMode: app.CustomerId ? "existing" : "walkin",
      CustomerId: app.CustomerId ? String(app.CustomerId) : "",
      ApplicantName: app.ApplicantName || "",
      Mobile: app.Mobile || "",
      Email: app.Email || "",
      ProjectId: app.ProjectId ? String(app.ProjectId) : "",
      DateOfApply: app.DateOfApply ? String(app.DateOfApply).slice(0, 10) : localDay(),
      PaymentPlanId: app.PaymentPlanId != null ? String(app.PaymentPlanId) : "",
      TokenValue: app.TokenValue != null ? String(app.TokenValue) : (app.BookingAmount != null ? String(app.BookingAmount) : ""),
      PaymentMode: app.PaymentMode || "",
      ChequeNo: bankDetail?.ChequeNo || "",
      ChequeDate: bankDetail?.ChequeDate ? String(bankDetail.ChequeDate).slice(0, 10) : "",
      TransactionRef: bankDetail?.TransactionRef || "",
      ViaBroker: app.BrokerId != null,
      BrokerId: app.BrokerId != null ? String(app.BrokerId) : "",
      BrokerageRatePercent: app.BrokerageRatePercent != null ? String(app.BrokerageRatePercent) : "",
      BrokeragePaymentPlan: app.BrokeragePaymentPlan || "OneTime",
      Notes: app.Notes || "",
    });
    setStep(targetStep);
    setMaxStepReached(Math.max(resumeStep, targetStep));
    setNewDialogOpen(true);
  }, []);

  const openParkingAppForEdit = useCallback((appIdVal: number | null | undefined, targetStep?: number) => {
    if (!appIdVal) return;
    fetchWithAuth(`${APP_API}/${appIdVal}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.application) void handleResumeApplication(d.application, targetStep);
      })
      .catch(() => toast.error("Couldn't open parking application for editing"));
  }, [handleResumeApplication]);

  useEffect(() => {
    if (!resumeAppParam) return;
    const linkKey = `${resumeAppParam}:${resumeStepParam || ""}`;
    if (resumeLinkHandled === linkKey) return;
    setResumeLinkHandled(linkKey);
    const id = parseInt(resumeAppParam, 10);
    if (!Number.isFinite(id) || id <= 0) return;
    const parsedStep = resumeStepParam ? parseInt(resumeStepParam, 10) : NaN;
    const overrideStep = Number.isFinite(parsedStep) && parsedStep >= 1 ? parsedStep : undefined;
    fetchWithAuth(`${APP_API}/${id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const app = d?.application;
        if (!app) return;
        setTab(app.BookingId ? "parkingBooking" : "inProgress");
        void handleResumeApplication(app, overrideStep);
      })
      .catch(() => {});
  }, [resumeAppParam, resumeStepParam, resumeLinkHandled, handleResumeApplication]);

  const handleCreateBookingForApp = useCallback(async (app: AppOption) => {
    setAppActionBusyId(app.Id);
    try {
      const res = await fetchWithAuth(`${APP_API}/${app.Id}/create-booking`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't create parking booking");
      const createdId = data.booking?.id;
      const createdNo = data.booking?.BookingNo;
      invalidateAllParking();
      toast.success(`${app.ApplicationNo} → Booking ${createdNo || ""} created`, createdId ? {
        action: { label: "Open Booking", onClick: () => navigate(`/crm/bookings?view=${createdId}`) },
      } : undefined);
    } catch (e: unknown) {
      toast.error(translateError(errMessage(e, "Couldn't create parking booking.")));
    } finally {
      setAppActionBusyId(null);
    }
  }, [navigate]);

  const handleCancelParkingApp = useCallback(async (app: AppOption) => {
    setAppActionBusyId(app.Id);
    try {
      const res = await fetchWithAuth(`${APP_API}/${app.Id}/cancel`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ Remarks: "Cancelled from Parking Booking" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't cancel application");
      toast.success(`${app.ApplicationNo} cancelled and held slots released`);
      setCancelTarget(null);
      invalidateAllParking();
    } catch (e: unknown) {
      toast.error(translateError(errMessage(e, "Couldn't cancel application.")));
    } finally {
      setAppActionBusyId(null);
    }
  }, []);

  // Step 1 -> validates Customer + Project + >=1 Slot, creates Draft Parking-Only Application + holds slots, advances to Step 2 (Bank / KYC)
  const handleStep1Next = async () => {
    if (form.customerMode === "existing" && !form.CustomerId) return void toast.warning("Select a customer");
    if (form.customerMode === "walkin" && !form.ApplicantName.trim()) return void toast.warning("Enter customer name");
    if (!form.ProjectId) return void toast.warning("Select a project");
    if (form.ViaBroker && !form.BrokerId) return void toast.warning("Select a broker or uncheck Via Broker");

    if (applicationId == null) {
      if (stagedSlots.length === 0) return void toast.warning("Select at least one parking slot");
      const invalidSlot = stagedSlots.find((s) => !(Number(s.Rate) > 0));
      if (invalidSlot) return void toast.warning(`Enter a positive rate for slot ${invalidSlot.SlotNo}`);
    } else if ((detailParkingAllotments as any[]).length === 0) {
      return void toast.warning("Select at least one parking slot");
    }

    setSaving(true);
    try {
      const step1Fields: Record<string, any> = {
        IsParkingOnly: true,
        ProjectId: Number(form.ProjectId),
        PropertyType: "Parking",
        PaymentPlanId: form.PaymentPlanId ? Number(form.PaymentPlanId) : null,
        DateOfApply: form.DateOfApply || localDay(),
        BrokerId: form.ViaBroker && form.BrokerId ? Number(form.BrokerId) : null,
        BrokerageRatePercent: form.ViaBroker && form.BrokerageRatePercent !== "" ? Number(form.BrokerageRatePercent) : null,
        BrokeragePaymentPlan: form.ViaBroker ? form.BrokeragePaymentPlan : "OneTime",
      };

      if (applicationId != null) {
        await saveApplicationFields(step1Fields);
        advanceStep(2);
        return;
      }

      if (form.customerMode === "existing") {
        step1Fields.CustomerId = Number(form.CustomerId);
      } else {
        step1Fields.ApplicantName = form.ApplicantName.trim();
        if (form.Mobile.trim()) step1Fields.Mobile = form.Mobile.trim();
        if (form.Email.trim()) step1Fields.Email = form.Email.trim();
      }

      const res = await fetchWithAuth(APP_API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(step1Fields),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't create parking application");

      const newAppId = Number(data.id ?? data.Id);
      // Hold every staged parking slot onto this new draft application
      for (const s of stagedSlots) {
        const body: Record<string, any> = {
          ApplicationId: newAppId,
          ParkingSlotId: s.ParkingSlotId,
          Quantity: 1,
        };
        if (s.NeedsRate) {
          body.ParkingType = s.ParkingType;
          body.RateOverride = Number(s.Rate);
        } else {
          body.ParkingMasterId = s.ParkingMasterId;
          if (s.MasterRate == null || Number(s.Rate) !== Number(s.MasterRate)) {
            body.RateOverride = Number(s.Rate);
          }
        }
        const hRes = await fetchWithAuth(`${API}/standalone`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (!hRes.ok) {
          const hData = await hRes.json().catch(() => ({}));
          setApplicationId(newAppId);
          setApplicationNo(data.ApplicationNo || `APP #${newAppId}`);
          refetchAvailable();
          throw new Error(hData.error || `Couldn't hold slot ${s.SlotNo}`);
        }
      }

      setApplicationId(newAppId);
      setApplicationNo(data.ApplicationNo || `APP #${newAppId}`);
      setStagedSlots([]);
      toast.success(`Application ${data.ApplicationNo || ""} started with ${stagedSlots.length} slot${stagedSlots.length === 1 ? "" : "s"}`);
      invalidateAllParking();
      refetchAvailable();
      setStep(2);
      setMaxStepReached((m) => Math.max(m, 2));
      fetchWithAuth(`${APP_API}/${newAppId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ CurrentStep: 2 }),
      }).catch(() => {});
    } catch (e: unknown) {
      toast.error(translateError(errMessage(e, "Couldn't save Step 1.")));
    } finally {
      setSaving(false);
    }
  };

  const handleBankDetailsNext = async () => {
    setSaving(true);
    try {
      await saveBankDetailsRef.current?.();
      advanceStep(3);
    } catch (e: unknown) {
      toast.error(translateError(errMessage(e, "Couldn't save bank / KYC details")));
    } finally {
      setSaving(false);
    }
  };

  const handleFinalSubmit = async () => {
    if (applicationId == null || detailParkingLoading) return;
    if ((detailParkingAllotments as any[]).length === 0) {
      toast.warning("Select at least one parking slot in Step 1 first");
      setStep(1);
      return;
    }
    setSaving(true);
    try {
      const tokenAmt = form.TokenValue !== ""
        ? Number(form.TokenValue)
        : (selectedPlanBookingAmount > 0 ? selectedPlanBookingAmount : 0);

      await saveApplicationFields({
        Notes: form.Notes.trim() || null,
        TokenType: "Amount",
        TokenValue: form.TokenValue !== "" ? Number(form.TokenValue) : (selectedPlanBookingAmount > 0 ? selectedPlanBookingAmount : null),
        BookingAmount: Number.isFinite(tokenAmt) && tokenAmt >= 0 ? tokenAmt : 0,
        PaymentMode: form.PaymentMode || null,
      });

      if (form.PaymentMode && form.PaymentMode !== "Cash" && (form.ChequeNo || form.ChequeDate || form.TransactionRef)) {
        await fetchWithAuth(`${BANK_DETAIL_API}/application/${applicationId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ChequeNo: form.PaymentMode === "Cheque" ? form.ChequeNo || null : null,
            ChequeDate: form.PaymentMode === "Cheque" && form.ChequeDate ? form.ChequeDate : null,
            TransactionRef: form.PaymentMode !== "Cheque" ? form.TransactionRef || null : null,
          }),
        }).catch(() => {});
      }

      const subRes = await fetchWithAuth(`${APP_API}/${applicationId}/submit`, { method: "PUT" });
      const subData = await subRes.json().catch(() => ({}));
      if (!subRes.ok) throw new Error(subData.error || "Submit failed");

      const isEditSync = hasWizardBooking || !!subData.booking?.alreadyExists;
      const createdBookingId = subData.bookingId;
      const createdBookingNo = subData.bookingNo ?? subData.booking?.BookingNo;
      const appDisplay = applicationNo || "Application";

      resetWizard();
      invalidateAllParking();

      if (createdBookingId) {
        toast.success(
          isEditSync
            ? `${appDisplay} edits synced to ${createdBookingNo || "booking"}`
            : `${appDisplay} → Booking ${createdBookingNo || ""} created`,
          {
            action: {
              label: "Open Booking",
              onClick: () => navigate(`/crm/bookings?view=${createdBookingId}`),
            },
          },
        );
      } else {
        toast.warning(subData.bookingError || `${appDisplay} submitted — retry booking creation on Applications.`);
      }
    } catch (e: unknown) {
      toast.error(translateError(errMessage(e, "Couldn't submit parking application.")));
    } finally {
      setSaving(false);
    }
  };

  const handleAttachToExisting = async () => {
    if (!form.ApplicationId) return void toast.warning("Select the customer's application");
    if (!selectedRate) return void toast.warning("Select a parking type");
    if (!form.ParkingSlotId) return void toast.warning("Select a slot");
    if (form.RateOverride !== "" && (!Number.isFinite(Number(form.RateOverride)) || Number(form.RateOverride) <= 0)) {
      return void toast.warning("Rate override must be a positive amount");
    }
    if (selectedRate.NeedsRate && form.RateOverride === "") {
      return void toast.warning("Enter a positive rate for this unrated parking type");
    }

    setSaving(true);
    try {
      const hasBooking = !!selectedApp?.BookingId;
      if (hasBooking) {
        const res = await fetchWithAuth(`${API}/${selectedApp.BookingId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...(form.ParkingMasterId ? { ParkingMasterId: Number(form.ParkingMasterId) } : { ParkingType: selectedRate.ParkingType }),
            ParkingSlotId: parseInt(form.ParkingSlotId, 10),
            Quantity: 1,
            Notes: form.Notes.trim() || null,
            ...(form.RateOverride !== "" ? { RateOverride: Number(form.RateOverride) } : {}),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Couldn't attach parking to booking.");
        toast.success(data.pending ? `Amendment requested for ${selectedApp.BookingNo}` : `Parking added to booking ${selectedApp.BookingNo}`);
      } else {
        const res = await fetchWithAuth(`${API}/standalone`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ApplicationId: form.ApplicationId,
            ...(form.ParkingMasterId ? { ParkingMasterId: Number(form.ParkingMasterId) } : { ParkingType: selectedRate.ParkingType }),
            ParkingSlotId: parseInt(form.ParkingSlotId, 10),
            Quantity: 1,
            Notes: form.Notes.trim() || null,
            Immediate: false,
            ...(form.RateOverride !== "" ? { RateOverride: Number(form.RateOverride) } : {}),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Couldn't hold parking on application.");
        toast.success(`Parking slot held on ${selectedApp?.ApplicationNo} — converts automatically when submitted/booked.`);
      }
      resetWizard();
      invalidateAllParking();
    } catch (e: unknown) {
      toast.error(translateError(errMessage(e, "Couldn't attach parking slot.")));
    } finally {
      setSaving(false);
    }
  };

  const handleMarkPaid = async (mode: string, date: string) => {
    if (!selected) return;
    const res = await fetchWithAuth(`${API}/${selected.Id}/mark-paid`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ PaymentMode: mode || null, ReceivedDate: date || null }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Couldn't record the payment");
    toast.success(`Payment recorded — receipt ${data.ReceiptNo}`);
    closeAllotment();
    invalidateAllParking();
  };

  const closeRelease = () => { setReleaseTarget(null); setReleaseReason(""); setReleaseConfirmText(""); };
  const handleRelease = async () => {
    if (!releaseTarget) return;
    const reason = releaseReason.trim();
    if (!reason) return void toast.warning("A reason is required");
    if (releaseConfirmText.toUpperCase() !== "RELEASE") return void toast.warning("Type RELEASE to confirm");
    setReleaseSaving(true);
    try {
      const res = await fetchWithAuth(`${API}/${releaseTarget.Id}?reason=${encodeURIComponent(reason)}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(translateError(data.error || "Release failed"));
        return;
      }
      toast.success(data.pending
        ? "Amendment queued — legal documents are under verification, so this release awaits approval."
        : "Parking released and slot returned to inventory");
      closeRelease();
      closeAllotment();
      invalidateAllParking();
    } catch (e: unknown) {
      toast.error(translateError(errMessage(e, "Network error")));
    } finally {
      setReleaseSaving(false);
    }
  };

  // ── Table Columns & Sorting ────────────────────────────────────────────────
  const cols: GridCol<Allotment>[] = useMemo(() => [
    {
      id: "customer",
      label: "Customer",
      sortKey: "ApplicantName",
      locked: true,
      csv: (a) => a.ApplicantName || "",
      cell: (a) => (
        <div className="flex items-center gap-2.5 min-w-0 max-w-[240px] py-0.5">
          <Initials name={a.ApplicantName} />
          <div className="min-w-0">
            <div className="text-[0.8125rem] font-medium text-foreground capitalize truncate">
              <ApplicantNames name={a.ApplicantName} bookingId={a.BookingId} applicationId={a.ApplicationId} />
            </div>
            <div className="text-[0.6875rem] text-muted-foreground tabular-nums truncate">
              {a.Mobile || "No mobile"}
            </div>
          </div>
        </div>
      ),
    },
    {
      id: "project",
      label: "Project · Block",
      sortKey: "ProjectName",
      csv: (a) => [a.ProjectName, a.BlockName].filter(Boolean).join(" / "),
      cell: (a) => (
        <div className="min-w-0 leading-tight max-w-[180px]">
          <div className="text-xs font-medium text-foreground truncate">{a.ProjectName || "—"}</div>
          <div className="text-[0.6875rem] text-muted-foreground truncate mt-0.5">{a.BlockName ? `Block ${a.BlockName}` : "Any block"}</div>
        </div>
      ),
    },
    {
      id: "slot",
      label: "Parking · Slot",
      sortKey: "SlotNo",
      csv: (a) => `${a.CurrentParkingType || ""} ${slotCodeOf(a)}`,
      cell: (a) => (
        <div className="min-w-0 leading-tight">
          <div className="text-xs font-medium text-foreground">
            {a.CurrentParkingType || "Parking"}{a.Quantity > 1 ? ` ×${a.Quantity}` : ""}
          </div>
          <div className="text-[0.6875rem] font-mono text-muted-foreground tabular-nums mt-0.5">
            {slotCodeOf(a)}
          </div>
        </div>
      ),
    },
    {
      id: "booking",
      label: "Booking / App",
      sortKey: "BookingNo",
      csv: (a) => a.BookingNo || a.ApplicationNo || "Standalone",
      cell: (a) => a.BookingNo ? (
        <div className="space-y-1">
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); navigate(`/crm/bookings?view=${a.BookingId}`); }}
            className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 px-2.5 py-0.5 text-[0.6875rem] font-mono font-medium text-foreground hover:border-primary/45 hover:text-primary transition-colors cursor-pointer"
          >
            <span>{a.BookingNo}</span>
            <ExternalLink size={10} />
          </button>
          <div className="text-[0.625rem] uppercase tracking-wider text-muted-foreground font-medium">
            {a.BookingIsParkingOnly ? "Parking Only" : "Unit-Linked"}
          </div>
        </div>
      ) : (
        <div className="space-y-1">
          {a.ApplicationNo && <div className="text-[0.6875rem] font-mono text-foreground">{a.ApplicationNo}</div>}
          <span className={cn("inline-flex items-center rounded-full border px-2 py-0.5 text-[0.6875rem] font-medium", TONE_PRIMARY_PILL)}>
            Standalone
          </span>
        </div>
      ),
    },
    {
      id: "amount",
      label: "Amount",
      sortKey: "TotalAmount",
      align: "right",
      csv: (a) => a.TotalAmount ?? "",
      cell: (a) => (
        <div className="text-right leading-tight">
          <div className="text-[0.8125rem] font-semibold text-foreground tabular-nums">{inr(a.TotalAmount)}</div>
          {a.RateSnapshot != null && (
            <div className="text-[0.6875rem] text-muted-foreground tabular-nums mt-0.5">
              {inr(a.RateSnapshot)}{a.GstRateSnapshot ? ` + ${a.GstRateSnapshot}%` : ""}
            </div>
          )}
        </div>
      ),
    },
    {
      id: "state",
      label: "Stage & Collection",
      sortKey: "State",
      csv: (a) => allotmentStateLabel(a),
      cell: (a) => {
        const pct = bookingCollectedPct(a);
        if (a.BookingId != null) {
          const isApproved = a.BookingStatus === CrmStatus.APPROVED;
          return (
            <div className="min-w-[140px] leading-tight">
              <span className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[0.6875rem] font-medium",
                isApproved ? TONE_EMERALD_PILL : "border-border bg-card text-foreground",
              )}>
                <span className={cn("w-1.5 h-1.5 rounded-full", isApproved ? "bg-emerald-500" : "bg-amber-500")} />
                {allotmentStateLabel(a)}
              </span>
              {Number(a.BookingGrandTotal) > 0 && (
                <div className="mt-1.5 flex items-center gap-2">
                  <span className="w-20 h-1.5 rounded-full bg-muted overflow-hidden inline-block">
                    <span className="block h-full bg-emerald-500" style={{ width: `${pct}%` }} />
                  </span>
                  <span className="text-[0.6875rem] text-muted-foreground tabular-nums">{pct}%</span>
                </div>
              )}
            </div>
          );
        }
        if (a.PaymentStatus === CrmStatus.PAID) {
          return (
            <div className="leading-tight">
              <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[0.6875rem] font-medium", TONE_EMERALD_PILL)}>
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" /> Paid
              </span>
              {a.ReceiptNo && (
                <div className="text-[0.6875rem] font-mono text-muted-foreground mt-0.5 tabular-nums">{a.ReceiptNo}</div>
              )}
            </div>
          );
        }
        return (
          <div className="leading-tight">
            <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[0.6875rem] font-medium", TONE_AMBER_PILL)}>
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500" /> Payment Pending
            </span>
          </div>
        );
      },
    },
    {
      id: "allotted",
      label: "Allotted On",
      sortKey: "CreatedAt",
      csv: (a) => (a.CreatedAt ? String(a.CreatedAt).slice(0, 10) : ""),
      cell: (a) => <span className="text-xs text-muted-foreground tabular-nums whitespace-nowrap">{formatDate(a.CreatedAt)}</span>,
    },
    { id: "base", label: "Base Rate", hiddenByDefault: true, align: "right", csv: (a) => a.RateSnapshot ?? "", cell: (a) => <span className="text-xs tabular-nums">{inr(a.RateSnapshot)}</span> },
    { id: "gst", label: "GST", hiddenByDefault: true, align: "right", csv: (a) => a.GstAmount ?? "", cell: (a) => <span className="text-xs tabular-nums">{inr(a.GstAmount)}</span> },
    { id: "receipt", label: "Receipt No.", hiddenByDefault: true, csv: (a) => a.ReceiptNo || "", cell: (a) => <span className="font-mono text-xs">{a.ReceiptNo || "—"}</span> },
    { id: "mode", label: "Payment Mode", hiddenByDefault: true, csv: (a) => a.PaymentMode || "", cell: (a) => <span className="text-xs">{a.PaymentMode || "—"}</span> },
    {
      id: "actions",
      label: "",
      align: "right",
      locked: true,
      cell: (a) => (
        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          {a.BookingId != null ? (
            <>
              {!!a.BookingIsParkingOnly && a.ApplicationId != null && a.BookingStatus === CrmStatus.PENDING && (!a.BookingWorkflowStage || a.BookingWorkflowStage === "Review") && rights.canEdit && (
                <button
                  type="button"
                  onClick={() => openParkingAppForEdit(a.ApplicationId)}
                  className={`${GRID_BTN} !h-7 !px-2.5 text-xs`}
                >
                  <Pencil size={12} /> Edit
                </button>
              )}
              <button
                type="button"
                onClick={() => navigate(`/crm/bookings?view=${a.BookingId}`)}
                className={`${GRID_BTN} !h-7 !px-2.5 text-xs`}
              >
                <ExternalLink size={12} /> Booking
              </button>
            </>
          ) : a.PaymentStatus !== CrmStatus.PAID && rights.canEdit ? (
            <button
              type="button"
              onClick={() => openAllotment(a)}
              className={`${GRID_BTN} !h-7 !px-2.5 text-xs`}
            >
              <Wallet size={12} /> Collect
            </button>
          ) : (
            <button
              type="button"
              onClick={() => openAllotment(a)}
              className={`${GRID_BTN} !h-7 !px-2.5 text-xs`}
            >
              View
            </button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="h-7 w-7 inline-flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
                title="More actions"
              >
                <MoreHorizontal size={15} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className={cn("w-48", GRID_MENU_GLASS)}>
              <DropdownMenuItem onClick={() => openAllotment(a)} className="gap-2">
                <Car size={14} /> Inspect Slot {slotCodeOf(a)}
              </DropdownMenuItem>
              {a.BookingId != null && (
                <DropdownMenuItem onClick={() => navigate(`/crm/bookings?view=${a.BookingId}`)} className="gap-2">
                  <ExternalLink size={14} /> Open Booking
                </DropdownMenuItem>
              )}
              {rights.canEdit && a.ApplicationId != null && a.BookingStatus !== CrmStatus.CANCELLED && a.BookingStatus !== CrmStatus.REJECTED && (
                <DropdownMenuItem onClick={() => openAttachForApp(a.ApplicationId)} className="gap-2">
                  <Plus size={14} /> Attach Another Slot
                </DropdownMenuItem>
              )}
              {canRelease && a.PaymentStatus !== CrmStatus.PAID && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => setReleaseTarget(a)} className="gap-2 text-destructive focus:text-destructive">
                    <ShieldAlert size={14} /> Release Slot…
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ),
    },
  ], [navigate, rights.canEdit, canRelease, openAllotment, openParkingAppForEdit, openAttachForApp]);

  const [prefs, setPrefs] = useGridPrefs("crm-parking-booking-grid-v2", cols);

  const parkingDealCols: GridCol<any>[] = useMemo(() => [
    {
      id: "booking",
      label: "Booking / App",
      sortKey: "BookingNo",
      locked: true,
      csv: (b) => b.BookingNo || b.ApplicationNo || "",
      cell: (b) => (
        <div className="leading-tight">
          <div className="text-xs font-mono font-semibold text-foreground">{b.BookingNo}</div>
          <div className="text-[0.6875rem] text-muted-foreground tabular-nums mt-0.5">
            {b.ApplicationNo ? `${b.ApplicationNo} · ` : ""}{formatDate(b.BookingDate || b.CreatedAt)}
          </div>
        </div>
      ),
    },
    {
      id: "customer",
      label: "Customer",
      sortKey: "Customer",
      locked: true,
      csv: (b) => b.ApplicantName || "",
      cell: (b) => (
        <div className="flex items-center gap-2.5 min-w-0 max-w-[230px] py-0.5">
          <Initials name={b.ApplicantName} />
          <div className="min-w-0">
            <div className="text-[0.8125rem] font-semibold text-foreground line-clamp-2 break-words">
              <ApplicantNames
                className="capitalize"
                name={asName(b.ApplicantName)}
                coApplicants={coApplicantsOf(coNames, { bookingId: b.Id, applicationId: b.ApplicationId }, b.ApplicantName).map(asName)}
              />
            </div>
            <div className="text-[0.6875rem] text-muted-foreground tabular-nums truncate">{b.Mobile || "No mobile"}</div>
          </div>
        </div>
      ),
    },
    {
      id: "slots",
      label: "Project & Slots",
      csv: (b) => {
        const s = slotsByBookingId.get(b.Id) || [];
        return `${b.ProjectName || ""} — ${s.map((x) => slotCodeOf(x)).join(", ")}`;
      },
      cell: (b) => {
        const bookingSlots = slotsByBookingId.get(b.Id) || [];
        return (
          <div className="min-w-0 max-w-[260px] space-y-1">
            <div className="text-xs font-medium text-foreground truncate">
              {b.ProjectName || "—"}{b.BlockName ? ` · Block ${b.BlockName}` : ""}
            </div>
            {bookingSlots.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1">
                {bookingSlots.slice(0, 3).map((s) => (
                  <span
                    key={s.Id}
                    className="inline-flex items-center rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[0.6875rem] font-mono font-medium text-foreground"
                    title={`${s.CurrentParkingType || "Parking"} · ${inr(s.TotalAmount)}`}
                  >
                    {slotCodeOf(s)}
                  </span>
                ))}
                {bookingSlots.length > 3 && (
                  <span className="text-[0.6875rem] font-medium text-muted-foreground">+{bookingSlots.length - 3} more</span>
                )}
                <span className="text-[0.6875rem] text-muted-foreground">
                  ({bookingSlots.length} {bookingSlots.length === 1 ? "slot" : "slots"})
                </span>
              </div>
            ) : (
              <span className="text-[0.6875rem] text-muted-foreground">{b.UnitNo || "Parking-only"}</span>
            )}
          </div>
        );
      },
    },
    {
      id: "value",
      label: "Value & Collection",
      sortKey: "Value",
      csv: (b) => Number(b.GrandTotal || b.ParkingTotal || 0),
      cell: (b) => {
        const grand = Number(b.GrandTotal || b.ParkingTotal || 0);
        const cleared = Number(b.TotalCleared || 0);
        const onAcc = Number(b.ApprovedOnAccount || 0);
        const outstanding = Math.max(0, round2(grand - cleared - onAcc));
        const clearedPct = grand > 0 ? Math.min(100, Math.round((cleared / grand) * 100)) : 0;
        const onAccPct = grand > 0 ? Math.min(100 - clearedPct, Math.round((onAcc / grand) * 100)) : 0;
        return (
          <div className="space-y-1 min-w-[145px]">
            <div className="font-semibold text-[0.8125rem] tabular-nums text-foreground">{fmtShort(grand)}</div>
            {grand > 0 && (
              <>
                <div className="h-1.5 w-full flex rounded-full overflow-hidden bg-muted">
                  <div className="h-full bg-emerald-500" style={{ width: `${clearedPct}%` }} />
                  <div className="h-full bg-amber-400" style={{ width: `${onAccPct}%` }} />
                </div>
                <div className="flex flex-wrap gap-x-2 text-[0.625rem] text-muted-foreground tabular-nums">
                  <span>{fmtShort(cleared)} cleared</span>
                  {onAcc > 0 && <span>{fmtShort(onAcc)} held</span>}
                  {outstanding > 0 && <span className="text-foreground font-medium">{fmtShort(outstanding)} due</span>}
                </div>
              </>
            )}
          </div>
        );
      },
    },
    {
      id: "status",
      label: "Stage & Status",
      sortKey: "Status",
      csv: (b) => getStatusLabel(b.Status),
      cell: (b) => {
        const stageText = b.Status !== CrmStatus.PENDING
          ? null
          : b.WorkflowStage && b.WorkflowStage !== "Review"
            ? `Waiting: ${workflowStageLabel[b.WorkflowStage] || "approval"}`
            : b.ReadyForApprovalAt
              ? "Ready for MH approval"
              : "In Data Review";
        return (
          <div className="space-y-1">
            <GridStatusPill status={b.Status} />
            {stageText && <div className="text-[0.6875rem] text-muted-foreground leading-snug">{stageText}</div>}
            <SentBackNote bookingId={b.Id} />
          </div>
        );
      },
    },
    {
      id: "next",
      label: "Next Step",
      align: "right",
      locked: true,
      cell: (b) => {
        const next = getNextStep(b);
        const sb = sentBackByBooking.get(b.Id);
        const inReview = b.Status === CrmStatus.PENDING && (!b.WorkflowStage || b.WorkflowStage === "Review") && !b.ReadyForApprovalAt;
        const canEditBookingApp = rights.canEdit && b.ApplicationId != null && !isBookingClosed(b.Status) && b.Status !== CrmStatus.APPROVED && inReview;
        const bookingSlots = slotsByBookingId.get(b.Id) || [];
        return (
          <div className="flex items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
            {sb === "Reapprove" ? (
              <button type="button" onClick={() => navigate(`/crm/bookings?view=${b.Id}`)} className={cn(GRID_KEY, "h-7 px-2.5 text-xs")}>
                Re-approve <ChevronRight size={11} />
              </button>
            ) : sb === "SentBack" ? (
              <button type="button" onClick={() => openParkingAppForEdit(b.ApplicationId, firstBookingCorrectionStep(b.Id))} className={cn(GRID_KEY_BRAND, "h-7 px-2.5 text-xs")}>
                Correct <ChevronRight size={11} />
              </button>
            ) : sb === "Resubmitted" ? (
              <button type="button" onClick={() => navigate(`/crm/bookings?view=${b.Id}`)} className={cn(GRID_KEY, "h-7 px-2.5 text-xs")}>
                Recheck <ChevronRight size={11} />
              </button>
            ) : inReview ? (
              <button type="button" onClick={() => navigate(`/crm/bookings?view=${b.Id}`)} className={cn(GRID_KEY, "h-7 px-2.5 text-xs")}>
                Review checklist <ChevronRight size={11} />
              </button>
            ) : next ? (
              <button type="button" onClick={() => navigate(next.path)} className={cn(GRID_KEY_BRAND, "h-7 px-2.5 text-xs")}>
                {next.label} <ChevronRight size={11} />
              </button>
            ) : b.Status === CrmStatus.APPROVED ? (
              <GridToneMark text="All steps done" tone="done" />
            ) : null}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="h-7 w-7 inline-flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
                  title="More actions"
                >
                  <MoreHorizontal size={15} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className={cn("w-52", GRID_MENU_GLASS)}>
                <DropdownMenuItem onClick={() => navigate(`/crm/bookings?view=${b.Id}`)} className="gap-2">
                  <ExternalLink size={14} /> Open Booking
                </DropdownMenuItem>
                {canEditBookingApp && (
                  <DropdownMenuItem onClick={() => openParkingAppForEdit(b.ApplicationId)} className="gap-2">
                    <Pencil size={14} /> Edit Parking Application
                  </DropdownMenuItem>
                )}
                {rights.canEdit && !isBookingClosed(b.Status) && b.ApplicationId != null && (
                  <DropdownMenuItem onClick={() => openAttachForApp(b.ApplicationId)} className="gap-2">
                    <Plus size={14} /> Attach Another Slot
                  </DropdownMenuItem>
                )}
                {bookingSlots.length === 1 && (
                  <DropdownMenuItem onClick={() => openAllotment(bookingSlots[0])} className="gap-2">
                    <Car size={14} /> Inspect Slot {slotCodeOf(bookingSlots[0])}
                  </DropdownMenuItem>
                )}
                {b.Status === CrmStatus.APPROVED && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel className="text-[0.6875rem] text-muted-foreground">Workflow</DropdownMenuLabel>
                    {canDoAction("crm-payments", "view") && (
                      <DropdownMenuItem onClick={() => navigate(`/crm/payments?bookingId=${b.Id}`)} className="gap-2">
                        <IndianRupee size={14} /> Payments &amp; Schedule
                      </DropdownMenuItem>
                    )}
                    {canDoAction("crm-welcome-calls", "view") && (
                      <DropdownMenuItem onClick={() => navigate(`/crm/welcome-calls?bookingId=${b.Id}`)} className="gap-2">
                        <Phone size={14} /> Welcome Call
                      </DropdownMenuItem>
                    )}
                    {canDoAction("crm-agreements", "view") && (
                      <DropdownMenuItem onClick={() => navigate(`/crm/agreements?bookingId=${b.Id}`)} className="gap-2">
                        <FileSignature size={14} /> Agreement
                      </DropdownMenuItem>
                    )}
                    {canDoAction("crm-customer-bank-details", "view") && (
                      <DropdownMenuItem onClick={() => navigate(`/crm/customer-bank-details?bookingId=${b.Id}`)} className="gap-2">
                        <Landmark size={14} /> Bank Details
                      </DropdownMenuItem>
                    )}
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        );
      },
    },
  ], [coNames, slotsByBookingId, sentBackByBooking, rights.canEdit, canDoAction, navigate, openParkingAppForEdit, firstBookingCorrectionStep, openAttachForApp, openAllotment]);
  const [dealPrefs, setDealPrefs] = useGridPrefs("crm-parking-deals-grid-v1", parkingDealCols);

  const appCols: GridCol<AppOption>[] = useMemo(() => [
    {
      id: "customer",
      label: "Customer",
      locked: true,
      csv: (a) => a.ApplicantName || "",
      cell: (a) => (
        <div className="flex items-center gap-2.5 min-w-0 max-w-[240px] py-0.5">
          <Initials name={a.ApplicantName} />
          <div className="min-w-0">
            <div className="text-[0.8125rem] font-medium text-foreground capitalize truncate">{a.ApplicantName || "—"}</div>
            <div className="text-[0.6875rem] text-muted-foreground tabular-nums truncate">{a.Mobile || "No mobile"}</div>
          </div>
        </div>
      ),
    },
    {
      id: "appNo",
      label: "Application",
      csv: (a) => a.ApplicationNo,
      cell: (a) => (
        <div className="leading-tight">
          <div className="text-xs font-mono font-semibold text-foreground">{a.ApplicationNo}</div>
          <div className="text-[0.6875rem] text-muted-foreground mt-0.5">Step {Math.min(5, Math.max(1, Number(a.CurrentStep) || 1))} of 5</div>
        </div>
      ),
    },
    {
      id: "project",
      label: "Project",
      csv: (a) => a.ProjectMasterName || "",
      cell: (a) => <span className="text-xs font-medium text-foreground">{a.ProjectMasterName || "—"}</span>,
    },
    {
      id: "slots",
      label: "Held Slot(s)",
      csv: (a) => a.ParkingHoldSlots || "None yet",
      cell: (a) => a.ParkingHoldSlots ? (
        <span className="inline-flex items-center rounded-full border px-2 py-0.5 text-[0.6875rem] font-mono font-medium border-border bg-muted/40 text-foreground">
          {a.ParkingHoldSlots}
        </span>
      ) : (
        <span className="text-xs text-muted-foreground">No slots held</span>
      ),
    },
    {
      id: "status",
      label: "Status",
      csv: (a) => a.Status || "Pending",
      cell: (a) => (
        <span className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[0.6875rem] font-medium", TONE_AMBER_PILL)}>
          <span className="w-1.5 h-1.5 rounded-full bg-amber-500" /> {a.Status || "Pending"}
        </span>
      ),
    },
    {
      id: "created",
      label: "Started On",
      csv: (a) => (a.CreatedAt ? String(a.CreatedAt).slice(0, 10) : ""),
      cell: (a) => <span className="text-xs text-muted-foreground tabular-nums whitespace-nowrap">{formatDate(a.CreatedAt)}</span>,
    },
    {
      id: "actions",
      label: "",
      align: "right",
      locked: true,
      cell: (a) => (
        <div className="flex justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
          {rights.canEdit && (
            <>
              <button
                type="button"
                onClick={() => handleResumeApplication(a)}
                className={`${GRID_BTN} !h-7 !px-2.5 text-xs`}
                title="Resume Parking Application wizard"
              >
                <Play size={11} /> Resume
              </button>
              {a.ParkingHoldSlots && (
                <button
                  type="button"
                  disabled={appActionBusyId === a.Id}
                  onClick={() => void handleCreateBookingForApp(a)}
                  className={`${GRID_KEY_BRAND} !h-7 !px-2.5 text-xs`}
                  title="Convert directly into Parking Booking"
                >
                  Create Booking
                </button>
              )}
              <button
                type="button"
                disabled={appActionBusyId === a.Id}
                onClick={() => setCancelTarget(a)}
                className="inline-flex items-center justify-center h-7 w-7 rounded-md border border-border text-muted-foreground hover:text-destructive hover:border-destructive/40 transition-colors cursor-pointer"
                title="Cancel application & release held slots"
              >
                <XCircle size={13} />
              </button>
            </>
          )}
        </div>
      ),
    },
  ], [rights.canEdit, appActionBusyId, handleResumeApplication, handleCreateBookingForApp]);
  const [appPrefs, setAppPrefs] = useGridPrefs("crm-parking-inprogress-apps-v1", appCols);

  const sortedInProgressApps = useMemo(() => {
    const dir = appSort.dir === "desc" ? -1 : 1;
    const list = [...filteredInProgressApps];
    list.sort((a, b) => ((a.CreatedAt || "").localeCompare(b.CreatedAt || "")) * dir);
    return list;
  }, [filteredInProgressApps, appSort]);

  const pagedInProgressApps = useMemo(() => {
    const start = (appPage - 1) * appPageSize;
    return sortedInProgressApps.slice(start, start + appPageSize);
  }, [sortedInProgressApps, appPage, appPageSize]);

  const sortedRows = useMemo(() => {
    const dir = sort.dir === "desc" ? -1 : 1;
    const list = [...filtered];
    list.sort((a, b) => {
      let cmp = 0;
      switch (sort.key) {
        case "ApplicantName": cmp = naturalCompare(a.ApplicantName || "", b.ApplicantName || ""); break;
        case "ProjectName": cmp = naturalCompare(a.ProjectName || "", b.ProjectName || ""); break;
        case "SlotNo": cmp = naturalCompare(slotCodeOf(a), slotCodeOf(b)); break;
        case "BookingNo": cmp = naturalCompare(a.BookingNo || "Standalone", b.BookingNo || "Standalone"); break;
        case "TotalAmount": cmp = (Number(a.TotalAmount) || 0) - (Number(b.TotalAmount) || 0); break;
        case "State": cmp = naturalCompare(allotmentStateLabel(a), allotmentStateLabel(b)); break;
        default: cmp = (a.CreatedAt || "").localeCompare(b.CreatedAt || "");
      }
      return cmp * dir;
    });
    return list;
  }, [filtered, sort]);

  const pagedRows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return sortedRows.slice(start, start + pageSize);
  }, [sortedRows, page, pageSize]);

  const tabs = useMemo(() => [
    { key: "parkingBooking" as ViewTab, label: "Parking Bookings", count: filteredParkingBookings.length },
    { key: "inProgress" as ViewTab, label: "In-Process Apps", count: filteredInProgressApps.length },
    { key: "linked" as ViewTab, label: "With Unit Booking", count: metrics.linkedCount },
    { key: "all" as ViewTab, label: "All Slots", count: metrics.scopedCount },
    ...(metrics.pendingCount > 0 ? [{ key: "pending" as ViewTab, label: "Legacy Pending", count: metrics.pendingCount }] : []),
    ...(metrics.paidCount > 0 ? [{ key: "paid" as ViewTab, label: "Legacy Paid", count: metrics.paidCount }] : []),
  ], [metrics, filteredParkingBookings.length, filteredInProgressApps.length]);

  const hasFilters = !!(search || tab !== "parkingBooking" || typeFilter !== "all" || cpb.companyId || cpb.projectId || cpb.blockId);
  const clearFilters = () => {
    setSearchInput("");
    setSearch("");
    setTab("parkingBooking");
    setTypeFilter("all");
    setCpbRaw({ companyId: "", projectId: "", blockId: "" });
    setPage(1);
    setBookingPage(1);
  };

  const selectedProjectName = form.mode === "new"
    ? (() => {
        const p = (projects as any[]).find((x: any) => String(x.Id ?? x.id) === form.ProjectId);
        return p?.Name ?? p?.name ?? null;
      })()
    : (selectedApp?.ProjectMasterName || (formProjectId != null ? `Project #${formProjectId}` : null));

  return (
    <>
      <div className="space-y-4">
        <Breadcrumbs items={[{ label: "CRM", path: "/crm/dashboard" }, { label: "Parking Booking", path: "/crm/parking-booking" }]} />

        {/* Flagship CRM Summary Band */}
        <MoneyBand
          eyebrow="CRM · Parking Sales & Bookings"
          title="Parking Booking"
          sub="Start parking-only applications through Application → Booking → Data Review → Approvals → Payment Schedule, or attach slots to existing applications."
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => { refetch(); refetchParkingBookings(); refetchParkingApps(); }}
                disabled={isFetching || parkingBookingsFetching || appsInProgressFetching}
                className={GRID_BTN}
                title="Refresh allotments, bookings & applications"
                aria-label="Refresh allotments, bookings & applications"
              >
                <RefreshCw size={13} className={(isFetching || parkingBookingsFetching || appsInProgressFetching) ? "animate-spin" : ""} /> Refresh
              </button>
              {((tab === "parkingBooking" && sortedParkingBookings.length > 0)
                || (tab === "inProgress" && sortedInProgressApps.length > 0)
                || (tab !== "parkingBooking" && tab !== "inProgress" && sortedRows.length > 0)) && (
                <button
                  type="button"
                  onClick={() => {
                    if (tab === "parkingBooking") {
                      exportGrid(sortedParkingBookings, parkingDealCols, "parking-bookings.csv");
                      toast.success(`Exported ${sortedParkingBookings.length} parking bookings`);
                    } else if (tab === "inProgress") {
                      exportGrid(sortedInProgressApps, appCols, "in-process-parking-applications.csv");
                      toast.success(`Exported ${sortedInProgressApps.length} applications`);
                    } else {
                      exportGrid(sortedRows, cols, "parking-allotments.csv");
                      toast.success(`Exported ${sortedRows.length} allotments`);
                    }
                  }}
                  className={GRID_BTN}
                >
                  <Download size={13} /> Export
                </button>
              )}
              <button type="button" onClick={() => navigate("/crm/parking-matrix")} className={GRID_BTN}>
                <Grid3X3 size={13} /> Parking Matrix
              </button>
              {rights.canCreate && (
                <button
                  type="button"
                  onClick={() => {
                    resetWizard();
                    setNewDialogOpen(true);
                  }}
                  className={`${GRID_KEY_BRAND} h-9 px-3.5`}
                >
                  <Plus size={14} /> New parking application
                </button>
              )}
            </div>
          }
          lead={isLoading && parkingBookingsLoading ? "…" : fmtShort(metrics.totalPortfolioValue)}
          leadNote={`${metrics.parkingDealCount} parking-only booking${metrics.parkingDealCount === 1 ? "" : "s"} · ${metrics.scopedCount} active slot${metrics.scopedCount === 1 ? "" : "s"} · ${filteredInProgressApps.length} in-process`}
          bar={
            <CollectionBar
              due={metrics.totalPortfolioValue || 1}
              collected={metrics.parkingOnlyCleared + metrics.paidSum}
              finance={metrics.parkingOnlyDue + metrics.linkedSum}
              recorded={metrics.pendingSum}
            />
          }
          figures={[
            {
              label: "Parking-only sales",
              value: (isLoading && parkingBookingsLoading) ? "…" : fmtShort(metrics.parkingBookingSum),
              exact: inr(metrics.parkingBookingSum),
              note: `${metrics.parkingDealCount} booking${metrics.parkingDealCount === 1 ? "" : "s"} · ${metrics.parkingBookingCount} slot${metrics.parkingBookingCount === 1 ? "" : "s"}`,
              dot: BAND_DOT.finance,
            },
            {
              label: "Collected & held",
              value: (isLoading && parkingBookingsLoading) ? "…" : fmtShort(metrics.parkingOnlyCleared + metrics.paidSum),
              exact: inr(metrics.parkingOnlyCleared + metrics.paidSum),
              note: metrics.parkingBookingSum > 0
                ? `${Math.min(100, Math.round((metrics.parkingOnlyCleared / metrics.parkingBookingSum) * 100))}% of parking-only`
                : "From parking sales",
              dot: BAND_DOT.collected,
            },
            {
              label: "With unit booking",
              value: isLoading ? "…" : fmtShort(metrics.linkedSum),
              exact: inr(metrics.linkedSum),
              note: `${metrics.linkedCount} add-on slot${metrics.linkedCount === 1 ? "" : "s"}`,
              dot: BAND_DOT.notDue,
            },
            {
              label: "Pending & pipeline",
              value: (isLoading && parkingBookingsLoading) ? "…" : fmtShort(metrics.parkingOnlyDue + metrics.pendingSum),
              exact: inr(metrics.parkingOnlyDue + metrics.pendingSum),
              note: `${filteredInProgressApps.length} draft app${filteredInProgressApps.length === 1 ? "" : "s"} · ${metrics.pendingCount} legacy due`,
              dot: BAND_DOT.recorded,
            },
          ]}
        />

        {/* Main Workspace Card */}
        <div className={cn(GRID_CARD, "rounded-xl overflow-hidden")}>
          <GridTabs
            tabs={tabs}
            active={tab}
            onChange={(k) => { setTab(k); setPage(1); }}
            label="Parking allotment views"
          />

          <div className="px-4 py-3 border-b border-border bg-card flex flex-wrap items-center gap-2.5">
            <GridSearch
              value={searchInput}
              onChange={setSearchInput}
              placeholder="Search customer, mobile, app, booking, slot, receipt…"
            />

            <CrmCompanyProjectBlockFilter
              value={cpb}
              onChange={(next) => { setCpbRaw(next); setPage(1); setBookingPage(1); setAppPage(1); }}
            />

            {parkingTypes.length > 1 && (
              <Select value={typeFilter} onValueChange={(v) => { setTypeFilter(v); setPage(1); }}>
                <SelectTrigger className="h-8 w-[140px] text-xs bg-card border-border rounded-md">
                  <SelectValue placeholder="All types" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All types</SelectItem>
                  {parkingTypes.map((pt) => (
                    <SelectItem key={pt} value={pt}>{pt}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {hasFilters && (
              <button type="button" onClick={clearFilters} className={GRID_BTN}>
                Clear
              </button>
            )}

            {tab === "parkingBooking" ? (
              <div className="ml-auto">
                <GridColumnChooser cols={parkingDealCols} prefs={dealPrefs} onChange={setDealPrefs} />
              </div>
            ) : tab !== "inProgress" && (
              <div className="ml-auto">
                <GridColumnChooser cols={cols} prefs={prefs} onChange={setPrefs} />
              </div>
            )}
          </div>

          {tab === "parkingBooking" ? (
            <CrmGrid
              cols={parkingDealCols}
              prefs={dealPrefs}
              onPrefs={setDealPrefs}
              rows={pagedParkingBookings}
              rowKey={(b: any) => b.Id}
              loading={parkingBookingsLoading}
              fetching={parkingBookingsFetching}
              sort={bookingSort}
              onSort={(k) => {
                setBookingSort((prev) => (prev.key === k ? { key: k, dir: prev.dir === "asc" ? "desc" : "asc" } : { key: k, dir: "asc" }));
                setBookingPage(1);
              }}
              page={bookingPage}
              pageSize={bookingPageSize}
              total={sortedParkingBookings.length}
              onPage={setBookingPage}
              onPageSize={(n) => { setBookingPageSize(n); setBookingPage(1); }}
              onRowClick={(b: any) => navigate(`/crm/bookings?view=${b.Id}`)}
              empty="No parking-only bookings yet. Click New parking application above to start one."
              mobileCardRenderer={(b: any) => {
                const bookingSlots = slotsByBookingId.get(b.Id) || [];
                const grand = Number(b.GrandTotal || b.ParkingTotal || 0);
                const cleared = Number(b.TotalCleared || 0) + Number(b.ApprovedOnAccount || 0);
                const pct = grand > 0 ? Math.min(100, Math.round((cleared / grand) * 100)) : 0;
                return (
                  <div
                    onClick={() => navigate(`/crm/bookings?view=${b.Id}`)}
                    className="rounded-lg border border-border bg-card p-3.5 space-y-2 cursor-pointer hover:border-primary/40 transition-colors"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-foreground capitalize truncate">
                          <ApplicantNames name={b.ApplicantName} bookingId={b.Id} applicationId={b.ApplicationId} />
                        </div>
                        <div className="text-xs text-muted-foreground mt-0.5">
                          {b.BookingNo} · {b.ProjectName || "—"} · {bookingSlots.length} slot{bookingSlots.length === 1 ? "" : "s"}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-sm font-bold tabular-nums text-foreground">{fmtShort(grand)}</div>
                        <div className="text-[0.6875rem] text-muted-foreground">{pct}% collected</div>
                      </div>
                    </div>
                    {bookingSlots.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-1 border-t border-border/60">
                        {bookingSlots.map((s) => (
                          <span key={s.Id} className="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-[0.6875rem] font-mono">
                            {slotCodeOf(s)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              }}
            />
          ) : tab === "inProgress" ? (
            <CrmGrid
              cols={appCols}
              prefs={appPrefs}
              onPrefs={setAppPrefs}
              rows={pagedInProgressApps}
              rowKey={(a) => a.Id}
              loading={appsInProgressLoading}
              fetching={appsInProgressFetching}
              sort={appSort}
              onSort={(k) => {
                setAppSort((prev) => (prev.key === k ? { key: k, dir: prev.dir === "asc" ? "desc" : "asc" } : { key: k, dir: "asc" }));
                setAppPage(1);
              }}
              page={appPage}
              pageSize={appPageSize}
              total={sortedInProgressApps.length}
              onPage={setAppPage}
              onPageSize={(n) => { setAppPageSize(n); setAppPage(1); }}
              onRowClick={handleResumeApplication}
              empty="No in-process parking applications right now. Click New parking application to start one."
              mobileCardRenderer={(a) => (
                <div
                  onClick={() => handleResumeApplication(a)}
                  className="rounded-lg border border-border bg-card p-3.5 space-y-2 cursor-pointer hover:border-primary/40 transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-foreground capitalize truncate">{a.ApplicantName || "—"}</div>
                      <div className="text-xs text-muted-foreground mt-0.5">
                        {a.ApplicationNo} · {a.ProjectMasterName || "—"}
                      </div>
                    </div>
                    <span className={cn("inline-flex items-center rounded-full border px-2 py-0.5 text-[0.6875rem] font-medium", TONE_AMBER_PILL)}>
                      Step {Math.min(5, Math.max(1, Number(a.CurrentStep) || 1))}/5
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[0.6875rem] text-muted-foreground pt-1 border-t border-border/60">
                    <span className="font-mono">{a.ParkingHoldSlots || "No held slots"}</span>
                    <span className="tabular-nums">{formatDate(a.CreatedAt)}</span>
                  </div>
                </div>
              )}
            />
          ) : isError ? (
            <div role="alert" className="py-14 px-4 text-center space-y-2">
              <p className="text-sm text-destructive">{translateError(errMessage(error, "Couldn't load parking allotments."))}</p>
              <button type="button" onClick={() => refetch()} className={GRID_BTN}>Try again</button>
            </div>
          ) : (
            <CrmGrid
              cols={cols}
              prefs={prefs}
              onPrefs={setPrefs}
              rows={pagedRows}
              rowKey={(a) => a.Id}
              loading={isLoading}
              fetching={isFetching}
              sort={sort}
              onSort={(k) => {
                setSort((prev) => (prev.key === k ? { key: k, dir: prev.dir === "asc" ? "desc" : "asc" } : { key: k, dir: "asc" }));
                setPage(1);
              }}
              page={page}
              pageSize={pageSize}
              total={sortedRows.length}
              onPage={setPage}
              onPageSize={(n) => { setPageSize(n); setPage(1); }}
              onRowClick={openAllotment}
              empty={allotments.length ? "No parking allotments match these filters." : "No parking allotments recorded yet."}
              mobileCardRenderer={(a) => (
                <div
                  onClick={() => openAllotment(a)}
                  className="rounded-lg border border-border bg-card p-3.5 space-y-2 cursor-pointer hover:border-primary/40 transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-foreground capitalize truncate">
                        <ApplicantNames name={a.ApplicantName} bookingId={a.BookingId} applicationId={a.ApplicationId} />
                      </div>
                      <div className="text-xs text-muted-foreground mt-0.5">
                        {a.ProjectName ? `${a.ProjectName} · ` : ""}{a.CurrentParkingType} · <span className="font-mono">{slotCodeOf(a)}</span>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-sm font-bold tabular-nums text-foreground">{inr(a.TotalAmount)}</div>
                      <span className={cn(
                        "inline-flex items-center rounded-full border px-2 py-0.5 text-[0.6875rem] font-medium mt-1",
                        a.BookingId != null ? "border-border bg-card text-foreground" : a.PaymentStatus === CrmStatus.PAID ? TONE_EMERALD_PILL : TONE_AMBER_PILL,
                      )}>
                        {allotmentStateLabel(a)}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-[0.6875rem] text-muted-foreground pt-1 border-t border-border/60">
                    <span>{a.BookingNo || a.ApplicationNo || "Standalone sale"}</span>
                    <span className="tabular-nums">{formatDate(a.CreatedAt)}</span>
                  </div>
                </div>
              )}
            />
          )}
        </div>
      </div>

      {/* Allotment Detail / Payment Collection Dialog */}
      {selected && (
        <DetailDialog
          a={selected}
          canPay={rights.canEdit}
          canRelease={canRelease}
          onClose={closeAllotment}
          onMarkPaid={handleMarkPaid}
          onRequestRelease={(a) => { setReleaseTarget(a); closeAllotment(); }}
          navigate={navigate}
        />
      )}

      {/* Release Confirmation Dialog */}
      <Dialog open={!!releaseTarget} onOpenChange={(o) => { if (!o) closeRelease(); }}>
        <DialogContent className="crm-dialog max-w-md p-5 gap-4 rounded-xl">
          <DialogHeader className="pr-8">
            <div className="flex items-center gap-2 text-xs text-destructive font-medium">
              <ShieldAlert size={13} />
              <span>Release Parking Slot</span>
            </div>
            <DialogTitle className="text-lg font-bold tabular-nums">
              Release slot {releaseTarget ? slotCodeOf(releaseTarget) : "—"}?
            </DialogTitle>
            <DialogDescription className="text-xs">
              {releaseTarget?.CurrentParkingType} allotted to <strong className="capitalize">{asName(releaseTarget?.ApplicantName)}</strong>.
              {releaseTarget?.BookingId != null ? " The booking's grand total and remaining milestones will be recalculated." : ""}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div>
              <label className={labelCls}>Reason *</label>
              <textarea
                value={releaseReason}
                onChange={(e) => setReleaseReason(e.target.value)}
                placeholder="Recorded in the audit trail…"
                rows={3}
                className={`${fieldCls} h-auto py-2 resize-none`}
                autoFocus
              />
            </div>

            <div>
              <label className={labelCls}>
                Type <span className="font-mono font-bold text-foreground">RELEASE</span> to confirm
              </label>
              <input
                value={releaseConfirmText}
                onChange={(e) => setReleaseConfirmText(e.target.value)}
                placeholder="RELEASE"
                className={`${fieldCls} font-mono tracking-wider uppercase`}
              />
            </div>
          </div>

          <DialogFooter className="gap-2 pt-3" style={{ borderTop: RULE_SOFT }}>
            <button type="button" onClick={closeRelease} disabled={releaseSaving} className={`${KEY_LINE} h-8 px-3`}>
              Cancel
            </button>
            <button
              type="button"
              onClick={handleRelease}
              disabled={releaseSaving || !releaseReason.trim() || releaseConfirmText.toUpperCase() !== "RELEASE"}
              className="inline-flex items-center justify-center h-8 px-3.5 text-xs font-medium bg-destructive text-destructive-foreground disabled:opacity-40 cursor-pointer"
            >
              {releaseSaving ? "Releasing…" : "Release slot"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cancel In-Process Application Confirmation Dialog */}
      <Dialog open={!!cancelTarget} onOpenChange={(o) => { if (!o && appActionBusyId == null) setCancelTarget(null); }}>
        <DialogContent className="crm-dialog max-w-md p-5 gap-4 rounded-xl">
          <DialogHeader className="pr-8">
            <div className="flex items-center gap-2 text-xs text-destructive font-medium">
              <XCircle size={13} />
              <span>Cancel Parking Application</span>
            </div>
            <DialogTitle className="text-lg font-bold">
              Cancel {cancelTarget?.ApplicationNo || "Application"}?
            </DialogTitle>
            <DialogDescription className="text-xs">
              This will cancel <strong className="capitalize">{cancelTarget?.ApplicantName || "this buyer"}</strong>&apos;s parking application
              {cancelTarget?.ParkingHoldSlots ? <> and immediately release held slot(s) <span className="font-mono font-semibold text-foreground">{cancelTarget.ParkingHoldSlots}</span> back to inventory</> : ""}.
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="gap-2 pt-3" style={{ borderTop: RULE_SOFT }}>
            <button type="button" onClick={() => setCancelTarget(null)} disabled={appActionBusyId != null} className={`${KEY_LINE} h-8 px-3`}>
              Keep Application
            </button>
            <button
              type="button"
              disabled={!cancelTarget || appActionBusyId != null}
              onClick={() => cancelTarget && void handleCancelParkingApp(cancelTarget)}
              className="inline-flex items-center justify-center h-8 px-3.5 text-xs font-medium bg-destructive text-destructive-foreground disabled:opacity-40 cursor-pointer"
            >
              {appActionBusyId != null ? "Cancelling…" : "Cancel & Release Slots"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 5-Step Parking Application Wizard Dialog */}
      <Dialog open={newDialogOpen} onOpenChange={(o) => { if (!o) resetWizard(); }}>
        <DialogContent className="crm-dialog max-w-5xl max-h-[92vh] overflow-y-auto p-4 sm:p-6 gap-4 rounded-xl bg-background">
          <DialogHeader className="flex flex-row flex-wrap items-center justify-between gap-3 pr-8 space-y-0">
            <DialogTitle className="font-heading text-[0.75rem] font-bold uppercase tracking-[0.14em] flex items-center gap-2">
              <Car size={14} /> {applicationNo ? "Parking Application" : "New Parking Application"}
              {applicationNo ? (
                <span className="text-muted-foreground font-medium tabular-nums normal-case tracking-normal text-sm">
                  · {applicationNo}
                </span>
              ) : null}
            </DialogTitle>

            {applicationId == null && (
              <div className="inline-flex p-0.5 bg-muted/40" style={{ border: RULE }}>
                <button
                  type="button"
                  onClick={() => { setForm((f) => ({ ...EMPTY_FORM, mode: "new", Notes: f.Notes })); setStagedSlots([]); }}
                  className={cn(
                    "h-7 px-3 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] transition-colors cursor-pointer",
                    form.mode === "new" ? "bg-foreground text-card" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  New Application
                </button>
                <button
                  type="button"
                  onClick={() => { setForm((f) => ({ ...EMPTY_FORM, mode: "existing", Notes: f.Notes })); setStagedSlots([]); }}
                  className={cn(
                    "h-7 px-3 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] transition-colors cursor-pointer",
                    form.mode === "existing" ? "bg-foreground text-card" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Existing Application
                </button>
              </div>
            )}
          </DialogHeader>

          {form.mode === "new" ? (
            <>
              {/* Stepper Tab Bar — 5 purpose-built tabs for Parking-Only Applications */}
              <div className="flex items-stretch overflow-x-auto overflow-y-hidden" role="group" aria-label="Parking application steps" style={{ border: RULE }}>
                {WIZARD_STEP_LABELS.map((label, i) => {
                  const stepNum = i + 1;
                  const reachable = stepNum === 1 || (applicationId != null && stepNum <= maxStepReached);
                  return (
                    <button
                      key={label}
                      type="button"
                      onClick={() => reachable && setStep(stepNum)}
                      disabled={!reachable}
                      aria-current={step === stepNum ? "step" : undefined}
                      className={`flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 h-9 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.08em] whitespace-nowrap transition-colors ${
                        step === stepNum
                          ? "bg-foreground text-card"
                          : step > stepNum ? "text-foreground" : "text-muted-foreground"
                      } ${reachable ? "cursor-pointer hover:bg-primary/10" : "cursor-not-allowed opacity-50"}`}
                      style={{ borderRight: i < WIZARD_STEP_LABELS.length - 1 ? RULE_SOFT : undefined }}
                    >
                      {step > stepNum ? <CheckCircle2 size={12} /> : <span className="w-4 text-center">{stepNum}</span>}
                      {label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center justify-between gap-3 px-3 py-2 bg-muted/20 border-x border-b border-border -mt-4">
                <p className="text-xs font-medium text-foreground">
                  Step {step} of {WIZARD_STEP_LABELS.length}: {WIZARD_STEP_LABELS[step - 1]}
                </p>
                <p className="text-[0.6875rem] text-muted-foreground">
                  Complete this section, then select <span className="font-medium text-foreground">{step === 5 ? (hasWizardBooking ? "Submit Edits" : "Submit Application") : "Next"}</span>.
                </p>
              </div>

              <CorrectionBanner
                applicationId={applicationId}
                step={step}
                stepLabels={[...WIZARD_STEP_LABELS]}
                onJump={(n) => setStep(n)}
                stepMap={PARKING_CHECKLIST_STEP}
              />

              {/* STEP 1: Applicant & Parking (Core Deal: Customer, Project, Slots, Pricing, Payment Plan & Broker) */}
              {step === 1 && (
                <div className="space-y-4">
                  {/* Customer Picker */}
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                      <label className={`${labelCls} !mb-0`}>Customer *</label>
                      <div className="inline-flex items-center gap-3 text-xs">
                        {applicationId == null && (
                          <>
                            <button
                              type="button"
                              onClick={() => setForm((f) => ({ ...f, customerMode: "existing", ApplicantName: "", Mobile: "", Email: "" }))}
                              className={cn(
                                "font-medium pb-0.5 border-b-2 transition-colors cursor-pointer",
                                form.customerMode === "existing" ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                              )}
                            >
                              Existing customer
                            </button>
                            <button
                              type="button"
                              onClick={() => setForm((f) => ({ ...f, customerMode: "walkin", CustomerId: "" }))}
                              className={cn(
                                "font-medium pb-0.5 border-b-2 transition-colors cursor-pointer",
                                form.customerMode === "walkin" ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                              )}
                            >
                              New walk-in
                            </button>
                          </>
                        )}
                        <a href="/crm/customers" target="_blank" rel="noreferrer"
                          className="text-foreground hover:underline inline-flex items-center gap-1">
                          <ExternalLink size={11} /> New Customer
                        </a>
                      </div>
                    </div>

                    {form.customerMode === "existing" ? (
                      <>
                        <SearchableSelect
                          value={form.CustomerId}
                          onChange={(v) => setForm((f) => ({ ...f, CustomerId: v }))}
                          disabled={applicationId != null}
                          placeholder="Select customer"
                          searchPlaceholder="Search name, mobile or customer no…"
                          options={(customers as any[]).map((c: any) => ({
                            value: String(c.Id),
                            label: [c.CustomerName, c.Mobile, c.CustomerNo].filter(Boolean).join(" · "),
                          }))}
                        />
                        {selectedCustomer && (
                          <div className="mt-2 border border-border bg-muted/20 px-3 py-2 text-xs space-y-0.5">
                            <div className="flex items-center gap-1.5 font-medium text-foreground">
                              <IdCard size={12} /> {selectedCustomer.CustomerName}
                            </div>
                            <div className="text-muted-foreground">
                              {selectedCustomer.Mobile || "No mobile"}
                              {selectedCustomer.Email ? ` · ${selectedCustomer.Email}` : ""}
                            </div>
                            <div className="text-muted-foreground">
                              PAN: {selectedCustomer.PanNo || "—"} · {selectedCustomer.CurrentAddress || selectedCustomer.PermanentAddress || selectedCustomer.Address || "No address on file"}
                            </div>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className={labelCls}>Full name *</label>
                          <input
                            value={form.ApplicantName}
                            disabled={applicationId != null}
                            onChange={(e) => setForm((f) => ({ ...f, ApplicantName: e.target.value }))}
                            placeholder="Customer full name"
                            className={fieldCls}
                          />
                        </div>
                        <div>
                          <label className={labelCls}>Mobile</label>
                          <input
                            value={form.Mobile}
                            disabled={applicationId != null}
                            onChange={(e) => setForm((f) => ({ ...f, Mobile: e.target.value }))}
                            placeholder="10-digit mobile"
                            className={`${fieldCls} tabular-nums`}
                          />
                        </div>
                        <div>
                          <label className={labelCls}>Email</label>
                          <input
                            type="email"
                            value={form.Email}
                            disabled={applicationId != null}
                            onChange={(e) => setForm((f) => ({ ...f, Email: e.target.value }))}
                            placeholder="Optional"
                            className={fieldCls}
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Two-column deal layout: Left = Project & Parking Slot(s), Right = Live GST, Payment Plan & Broker */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
                    {/* Left Column: Project, Block Filter, Date, Parking Slot Selection */}
                    <div className="border border-foreground/30 bg-card p-4 space-y-3.5 rounded-md">
                      <div>
                        <label className={labelCls}>Project <span className="text-destructive">*</span></label>
                        <SearchableSelect
                          value={form.ProjectId}
                          disabled={applicationId != null}
                          onChange={(v) => {
                            setForm((f) => ({
                              ...f,
                              ProjectId: v,
                              BlockId: "",
                              PaymentPlanId: "",
                              ParkingMasterId: "",
                              ParkingType: "",
                              ParkingSlotId: "",
                              RateOverride: "",
                            }));
                            setStagedSlots([]);
                          }}
                          placeholder="Select project…"
                          searchPlaceholder="Search projects…"
                          options={(projects as any[]).map((p: any) => ({
                            value: String(p.Id ?? p.id),
                            label: String(p.Name ?? p.name ?? ""),
                          }))}
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className={labelCls}>Block / Tower (optional filter)</label>
                          <Select
                            value={form.BlockId || "__all__"}
                            disabled={!form.ProjectId}
                            onValueChange={(v) => setForm((f) => ({
                              ...f,
                              BlockId: v === "__all__" ? "" : v,
                              ParkingMasterId: "",
                              ParkingType: "",
                              ParkingSlotId: "",
                              RateOverride: "",
                            }))}
                          >
                            <SelectTrigger className={selectTriggerCls}>
                              <SelectValue placeholder="Any block" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__all__">Any block</SelectItem>
                              {blocksForProject.map((b) => (
                                <SelectItem key={b.Id} value={String(b.Id)}>
                                  {b.Name || b.BlockName || `Block #${b.Id}`}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div>
                          <label className={labelCls}>Date of Apply</label>
                          <DateInput
                            value={form.DateOfApply}
                            onChange={(e) => setForm((f) => ({ ...f, DateOfApply: e.target.value }))}
                            className={fieldCls}
                          />
                        </div>
                      </div>

                      {/* Parking Slot Picker */}
                      <div className="pt-2 border-t border-border space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className={`${labelCls} !mb-0 flex items-center gap-1.5 text-foreground`}>
                            <ParkingSquare size={12} /> Parking Slot(s) *
                          </span>
                          <span className="text-[0.6875rem] font-medium text-muted-foreground tabular-nums">
                            {applicationId != null
                              ? `${(detailParkingAllotments as any[]).length} held`
                              : `${stagedSlots.length} selected`}
                          </span>
                        </div>

                        {!form.ProjectId ? (
                          <p className="text-xs text-muted-foreground border border-dashed border-border p-3 text-center">
                            Select a project above to load available parking types &amp; slots.
                          </p>
                        ) : ratesError ? (
                          <p className="text-xs text-destructive">{errMessage(ratesErr, "Couldn't load available parking slots.")}</p>
                        ) : ratesLoading ? (
                          <p className="text-xs text-muted-foreground py-2">Loading available parking slots…</p>
                        ) : selectableRates.length === 0 ? (
                          <GridGuidance
                            tone="waiting"
                            title="No parking inventory available"
                            text={`No active parking slots or rates configured for this project${form.BlockId ? " / block" : ""}.`}
                          />
                        ) : (
                          <>
                            <div className="space-y-2.5">
                              <div>
                                <label className={labelCls}>Parking Type *</label>
                                <Select
                                  value={selectedRateKey || "__none__"}
                                  onValueChange={(v) => {
                                    if (v === "__none__") {
                                      setForm((f) => ({ ...f, ParkingMasterId: "", ParkingType: "", ParkingSlotId: "", RateOverride: "" }));
                                      return;
                                    }
                                    const r = selectableRates.find((x) => x.rateKey === v);
                                    setForm((f) => ({
                                      ...f,
                                      ParkingMasterId: r?.ParkingMasterId != null ? String(r.ParkingMasterId) : "",
                                      ParkingType: r?.ParkingType || "",
                                      ParkingSlotId: "",
                                      RateOverride: r?.Charge != null ? String(r.Charge) : "",
                                    }));
                                  }}
                                >
                                  <SelectTrigger className={selectTriggerCls}>
                                    <SelectValue placeholder="Select parking type…" />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="__none__">Select parking type…</SelectItem>
                                    {selectableRates.map((r) => {
                                      const noneInBlock = (r.HasSlots ?? true) && r.AvailableSlots.length === 0;
                                      const disabled = !!r.NoInventory || noneInBlock;
                                      return (
                                        <SelectItem key={r.rateKey} value={r.rateKey} disabled={disabled}>
                                          {`${r.ParkingType}${!form.BlockId && r.BlockName ? ` (${r.BlockName})` : ""} — ${
                                            r.NeedsRate ? "Price required" : inr(r.Charge)
                                          } (${r.AvailableSlots.length ? `${r.AvailableSlots.length} free` : r.SoldOutProjectWide ? "sold out" : "none in block"})`}
                                        </SelectItem>
                                      );
                                    })}
                                  </SelectContent>
                                </Select>
                              </div>

                              {selectedRate && (
                                <div className="space-y-2.5">
                                  <div>
                                    <label className={labelCls}>
                                      {selectedRate.NeedsRate ? "Pick Slot & Enter Rate *" : "Pick Slot (adds immediately) *"}
                                    </label>
                                    <SearchableSelect
                                      value={form.ParkingSlotId}
                                      disabled={addingSlot || selectedRate.AvailableSlots.length === 0}
                                      onChange={(v) => {
                                        if (selectedRate.NeedsRate) {
                                          setForm((f) => ({ ...f, ParkingSlotId: v }));
                                        } else {
                                          void commitSelectedSlot(v);
                                        }
                                      }}
                                      placeholder={
                                        addingSlot
                                          ? "Adding slot…"
                                          : selectedRate.AvailableSlots.length === 0
                                            ? "No free slots left in this type"
                                            : (applicationId == null && stagedSlots.length > 0) || (detailParkingAllotments as any[]).length > 0
                                              ? "Add another slot…"
                                              : "Select free slot…"
                                      }
                                      searchPlaceholder="Search slot number…"
                                      options={selectedRate.AvailableSlots.map((s) => ({
                                        value: String(s.Id),
                                        label: `Slot ${s.SlotNo}`,
                                      }))}
                                    />
                                  </div>

                                  {selectedRate.NeedsRate && (
                                    <div className="flex items-end gap-2">
                                      <div className="flex-1">
                                        <label className={labelCls}>Rate (₹) *</label>
                                        <input
                                          type="number"
                                          min={1}
                                          step="0.01"
                                          value={form.RateOverride}
                                          onChange={(e) => setForm((f) => ({ ...f, RateOverride: e.target.value }))}
                                          placeholder="Enter negotiated price…"
                                          className={`${fieldCls} tabular-nums`}
                                        />
                                      </div>
                                      <button
                                        type="button"
                                        disabled={addingSlot || !form.ParkingSlotId || !(Number(form.RateOverride) > 0)}
                                        onClick={() => void commitSelectedSlot(form.ParkingSlotId, form.RateOverride)}
                                        className={`${KEY_INK} h-9 px-3.5 shrink-0`}
                                      >
                                        <Plus size={13} /> Add Slot
                                      </button>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>

                            {/* Selected Slots List (Staged pre-draft OR Held live once draft exists) */}
                            {applicationId == null ? (
                              stagedSlots.length > 0 && (
                                <div className="space-y-1.5 pt-1">
                                  {stagedSlots.map((s) => (
                                    <div key={s.key} className="border border-border bg-muted/20 px-3 py-2 text-xs space-y-1.5 rounded-sm">
                                      <div className="flex items-center justify-between gap-2">
                                        <div className="min-w-0">
                                          <span className="font-mono font-semibold text-foreground">{s.SlotNo}</span>
                                          <span className="text-muted-foreground"> · {s.ParkingType}{s.BlockName ? ` (${s.BlockName})` : ""}</span>
                                        </div>
                                        <div className="flex items-center gap-2 shrink-0">
                                          {!s.EditingRate && (
                                            <span className="font-semibold text-foreground tabular-nums">{inr(Number(s.Rate) || 0)}</span>
                                          )}
                                          <button
                                            type="button"
                                            title={s.EditingRate ? "Done" : "Override rate"}
                                            onClick={() => setStagedSlots((prev) => prev.map((x) => (
                                              x.key === s.key ? { ...x, EditingRate: !x.EditingRate } : x
                                            )))}
                                            className="text-muted-foreground hover:text-foreground cursor-pointer"
                                          >
                                            <Pencil size={12} />
                                          </button>
                                          <button
                                            type="button"
                                            title="Remove slot"
                                            onClick={() => setStagedSlots((prev) => prev.filter((x) => x.key !== s.key))}
                                            className="text-muted-foreground hover:text-destructive cursor-pointer"
                                          >
                                            <Trash2 size={12} />
                                          </button>
                                        </div>
                                      </div>
                                      {s.EditingRate && (
                                        <div className="flex items-center gap-2 pt-1 border-t border-border/60">
                                          <label className="text-[0.6875rem] text-muted-foreground shrink-0">Rate (₹):</label>
                                          <input
                                            type="number"
                                            min={1}
                                            step="0.01"
                                            value={s.Rate}
                                            onChange={(e) => setStagedSlots((prev) => prev.map((x) => (
                                              x.key === s.key ? { ...x, Rate: e.target.value } : x
                                            )))}
                                            className={`${fieldCls} h-7 text-xs tabular-nums`}
                                          />
                                          {s.MasterRate != null && Number(s.Rate) !== s.MasterRate && (
                                            <button
                                              type="button"
                                              onClick={() => setStagedSlots((prev) => prev.map((x) => (
                                                x.key === s.key ? { ...x, Rate: String(s.MasterRate), EditingRate: false } : x
                                              )))}
                                              className="text-[0.6875rem] text-muted-foreground hover:text-foreground shrink-0 cursor-pointer"
                                            >
                                              Reset
                                            </button>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              )
                            ) : (
                              (detailParkingAllotments as any[]).length > 0 && (
                                <div className="space-y-1.5 pt-1">
                                  {(detailParkingAllotments as any[]).map((pk: any) => {
                                    const rowKey = `${pk.Kind || "Allotment"}-${pk.Id}`;
                                    const isEditing = editingSlotKey === rowKey;
                                    const currentRate = Number(pk.RateSnapshot) || 0;
                                    const disableDelete = hasWizardBooking && (detailParkingAllotments as any[]).length <= 1;
                                    return (
                                      <div key={rowKey} className="border border-border bg-muted/20 px-3 py-2 text-xs space-y-1.5 rounded-sm">
                                        <div className="flex items-center justify-between gap-2">
                                          <div className="min-w-0">
                                            <span className="font-mono font-semibold text-foreground">{pk.SlotNo || pk.ParkingSlotNo || "Slot"}</span>
                                            <span className="text-muted-foreground"> · {pk.CurrentParkingType || pk.ParkingType}</span>
                                          </div>
                                          <div className="flex items-center gap-2 shrink-0">
                                            {!isEditing && (
                                              <span className="font-semibold text-foreground tabular-nums">
                                                {inr(currentRate * (Number(pk.Quantity) || 1))}
                                              </span>
                                            )}
                                            <button
                                              type="button"
                                              title={isEditing ? "Close rate editor" : "Override rate"}
                                              onClick={() => {
                                                if (isEditing) {
                                                  setEditingSlotKey(null);
                                                  setEditingSlotRate("");
                                                } else {
                                                  setEditingSlotKey(rowKey);
                                                  setEditingSlotRate(currentRate > 0 ? String(currentRate) : "");
                                                }
                                              }}
                                              className="text-muted-foreground hover:text-foreground cursor-pointer"
                                            >
                                              <Pencil size={12} />
                                            </button>
                                            <button
                                              type="button"
                                              disabled={disableDelete}
                                              title={disableDelete ? "A parking-only booking must keep at least one slot" : "Remove slot"}
                                              onClick={() => void handleRemoveHeldSlot(pk)}
                                              className="text-muted-foreground hover:text-destructive cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                                            >
                                              <Trash2 size={12} />
                                            </button>
                                          </div>
                                        </div>
                                        {isEditing && (
                                          <div className="flex items-center gap-2 pt-1 border-t border-border/60">
                                            <label className="text-[0.6875rem] text-muted-foreground shrink-0">Rate (₹):</label>
                                            <input
                                              type="number"
                                              min={1}
                                              step="0.01"
                                              value={editingSlotRate}
                                              onChange={(e) => setEditingSlotRate(e.target.value)}
                                              className={`${fieldCls} h-7 text-xs tabular-nums`}
                                            />
                                            <button
                                              type="button"
                                              disabled={savingSlotRate}
                                              onClick={() => void handleSaveHeldSlotRate(pk, editingSlotRate)}
                                              className={`${KEY_INK} h-7 px-2.5 text-[0.6875rem] shrink-0`}
                                            >
                                              {savingSlotRate ? "Saving…" : "Apply"}
                                            </button>
                                            {pk.Kind === "Hold" && (
                                              <button
                                                type="button"
                                                disabled={savingSlotRate}
                                                onClick={() => void handleSaveHeldSlotRate(pk, "")}
                                                className="text-[0.6875rem] text-muted-foreground hover:text-foreground shrink-0 cursor-pointer"
                                              >
                                                Reset
                                              </button>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              )
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    {/* Right Column: GST Breakdown, Payment Plan + Schedule, and Broker */}
                    <div className="space-y-4">
                      {activeParkingBases.length === 0 ? (
                        <div className="border border-dashed border-foreground/30 bg-card p-6 text-center space-y-1.5 rounded-md">
                          <div className="mx-auto w-9 h-9 bg-foreground/5 flex items-center justify-center rounded-md">
                            <Car size={16} className="text-foreground" />
                          </div>
                          <p className="text-xs font-heading font-semibold text-foreground">Select a parking slot to calculate price</p>
                          <p className="text-[0.6875rem] text-muted-foreground leading-relaxed">
                            Choose the project and parking slot on the left. Live GST breakdown, payment schedule, and broker options appear right here.
                          </p>
                        </div>
                      ) : (
                        <>
                          <GstBreakdownBox quote={quote} loading={quoteLoading} />

                          <div className="border border-foreground/30 bg-card p-4 space-y-2.5 rounded-md">
                            <label className={labelCls}>Payment Plan</label>
                            <Select
                              value={form.PaymentPlanId || "__default__"}
                              onValueChange={(v) => {
                                const planId = v === "__default__" ? "" : v;
                                const pObj = activePaymentPlans.find((p: any) => String(p.Id) === planId);
                                setForm((f) => ({
                                  ...f,
                                  PaymentPlanId: planId,
                                  TokenValue: pObj?.BookingAmount != null ? String(pObj.BookingAmount) : f.TokenValue,
                                }));
                              }}
                            >
                              <SelectTrigger className={selectTriggerCls}>
                                <SelectValue placeholder="Default (Booking + Balance)" />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="__default__">Default (Booking + Balance)</SelectItem>
                                {activePaymentPlans.map((p: any) => (
                                  <SelectItem key={p.Id} value={String(p.Id)}>{p.PlanName}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <QuoteSchedule
                              quote={quote}
                              title={selectedPlanObj ? `${selectedPlanObj.PlanName} — Schedule Preview` : "Payment Schedule Preview"}
                            />
                          </div>
                        </>
                      )}

                      {/* Broker (same Broker Master link as CrmApplication Step 1) */}
                      <div className="border border-foreground/30 bg-card p-4 space-y-3 rounded-md">
                        <label className="flex items-center gap-2 text-xs font-heading font-semibold text-foreground cursor-pointer">
                          <input
                            type="checkbox"
                            checked={form.ViaBroker}
                            onChange={(e) => setForm((f) => ({
                              ...f,
                              ViaBroker: e.target.checked,
                              ...(e.target.checked ? {} : { BrokerId: "", BrokerageRatePercent: "" }),
                            }))}
                          />
                          Via Broker
                        </label>
                        {form.ViaBroker && (
                          <div className="space-y-3">
                            <div>
                              <label className={labelCls}>Broker (from Broker Master)</label>
                              <SearchableSelect
                                value={form.BrokerId}
                                onChange={(v) => setForm((f) => ({ ...f, BrokerId: v }))}
                                placeholder="Select broker"
                                searchPlaceholder="Search brokers…"
                                options={(brokers as any[]).map((b: any) => ({ value: String(b.LHeadId), label: b.LHeadName }))}
                              />
                            </div>
                            {selectedBroker && (
                              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 bg-muted/20 border border-border p-3 text-xs">
                                {selectedBroker.LHeadPhone && (
                                  <div>
                                    <dt className="text-[0.625rem] font-semibold uppercase tracking-wide text-muted-foreground">Phone</dt>
                                    <dd className="text-foreground font-medium mt-0.5 flex items-center gap-1.5">
                                      <Phone size={12} className="text-muted-foreground" />{selectedBroker.LHeadPhone}
                                    </dd>
                                  </div>
                                )}
                                {selectedBroker.LHeadPan && (
                                  <div>
                                    <dt className="text-[0.625rem] font-semibold uppercase tracking-wide text-muted-foreground">PAN</dt>
                                    <dd className="text-foreground font-heading tabular-nums font-medium mt-0.5 flex items-center gap-1.5">
                                      <IdCard size={12} className="text-muted-foreground" />{panDisplay(selectedBroker.LHeadPan)}
                                    </dd>
                                  </div>
                                )}
                                {selectedBroker.LHeadRera && (
                                  <div>
                                    <dt className="text-[0.625rem] font-semibold uppercase tracking-wide text-muted-foreground">RERA No.</dt>
                                    <dd className="text-foreground font-heading tabular-nums font-medium mt-0.5 flex items-center gap-1.5">
                                      <FileBadge size={12} className="text-muted-foreground" />{selectedBroker.LHeadRera}
                                    </dd>
                                  </div>
                                )}
                              </dl>
                            )}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <div>
                                <label className={labelCls}>Commission Override %</label>
                                <input
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  max="100"
                                  value={form.BrokerageRatePercent}
                                  onChange={(e) => setForm((f) => ({ ...f, BrokerageRatePercent: e.target.value }))}
                                  placeholder="Tier default"
                                  className={`${fieldCls} tabular-nums`}
                                />
                              </div>
                              <div>
                                <label className={labelCls}>Payout Plan</label>
                                <Select
                                  value={form.BrokeragePaymentPlan}
                                  onValueChange={(v) => setForm((f) => ({ ...f, BrokeragePaymentPlan: v }))}
                                >
                                  <SelectTrigger className={selectTriggerCls}>
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="OneTime">One-time</SelectItem>
                                    <SelectItem value="TwoPart">Two-part</SelectItem>
                                    <SelectItem value="AgreementOnly">Agreement-only</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* STEP 2: Bank / KYC */}
              {step === 2 && applicationId != null && (
                <BankDetailsStep
                  applicationId={applicationId}
                  applicantName={selectedCustomer?.CustomerName || form.ApplicantName || ""}
                  applicantAddress={[
                    selectedCustomer?.CurrentAddress || selectedCustomer?.PermanentAddress || selectedCustomer?.Address,
                    selectedCustomer?.CurrentCity || selectedCustomer?.PermanentCity || selectedCustomer?.City,
                    selectedCustomer?.CurrentState || selectedCustomer?.PermanentState || selectedCustomer?.State,
                    selectedCustomer?.CurrentPincode || selectedCustomer?.PermanentPincode || selectedCustomer?.Pincode,
                  ].filter(Boolean).join(", ")}
                  onRegisterSave={(fn) => { saveBankDetailsRef.current = fn; }}
                />
              )}

              {/* STEP 3: Co-Applicant */}
              {step === 3 && applicationId != null && (
                <CoApplicantStep
                  applicationId={applicationId}
                  applicantName={selectedCustomer?.CustomerName || form.ApplicantName || ""}
                  applicantAddress={selectedCustomer?.CurrentAddress || selectedCustomer?.PermanentAddress || selectedCustomer?.Address || ""}
                  applicantCity={selectedCustomer?.CurrentCity || selectedCustomer?.PermanentCity || selectedCustomer?.City || ""}
                  applicantState={selectedCustomer?.CurrentState || selectedCustomer?.PermanentState || selectedCustomer?.State || ""}
                  applicantPincode={selectedCustomer?.CurrentPincode || selectedCustomer?.PermanentPincode || selectedCustomer?.Pincode || ""}
                />
              )}

              {/* STEP 4: Documents */}
              {step === 4 && applicationId != null && (
                <AttachmentsStep applicationId={applicationId} />
              )}

              {/* STEP 5: Payment & Submit */}
              {step === 5 && (
                <div className="space-y-4">
                  <div className="border border-border bg-muted/20 p-3 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <p className="text-muted-foreground mb-0.5 flex items-center gap-1"><User size={11} /> Assigned Sales Person</p>
                      <p className="font-medium text-foreground">{currentUser?.name || "—"} (you)</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground mb-0.5 flex items-center gap-1"><Car size={11} /> Project &amp; Parking Slots</p>
                      <p className="font-medium text-foreground">
                        {selectedProjectName || "—"}
                        {(detailParkingAllotments as any[]).length > 0
                          ? ` · ${(detailParkingAllotments as any[]).map((pk) => pk.SlotNo || pk.ParkingSlotNo || pk.CurrentParkingType).filter(Boolean).join(", ")}`
                          : " · No slot picked"}
                      </p>
                    </div>
                  </div>

                  <GstBreakdownBox quote={quote} loading={quoteLoading} />

                  <QuoteSchedule
                    quote={quote}
                    title={selectedPlanObj ? `${selectedPlanObj.PlanName} — Payment Breakdown` : "Parking Payment Schedule"}
                    className="border border-primary/20 bg-primary/5 px-3 py-2 text-xs space-y-1"
                  />

                  <div className="border border-border p-3.5 space-y-3 rounded-md">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="text-xs font-semibold text-foreground block">Payment Details</label>
                      <span className="text-[0.6875rem] text-muted-foreground flex items-center gap-1">
                        <Lock size={11} /> Deposit bank assigned by Accounts before approval
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className={labelCls}>Token Type</label>
                        <input
                          type="text"
                          value="Amount"
                          readOnly
                          disabled
                          className={`${fieldCls} bg-muted/30 text-muted-foreground cursor-not-allowed`}
                        />
                      </div>
                      <div>
                        <label className={labelCls}>Token (Booking) Amount (₹)</label>
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={form.TokenValue}
                          onChange={(e) => setForm((f) => ({ ...f, TokenValue: e.target.value }))}
                          placeholder={selectedPlanBookingAmount > 0 ? String(selectedPlanBookingAmount) : "0 (Full due at allotment)"}
                          className={`${fieldCls} tabular-nums`}
                        />
                      </div>
                      <div>
                        <label className={labelCls}>Payment Mode</label>
                        <Select
                          value={form.PaymentMode || "__none__"}
                          onValueChange={(v) => setForm((f) => ({
                            ...f,
                            PaymentMode: v === "__none__" ? "" : v,
                            ChequeNo: "",
                            ChequeDate: "",
                            TransactionRef: "",
                          }))}
                        >
                          <SelectTrigger className={selectTriggerCls}>
                            <SelectValue placeholder="Select mode…" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__none__">Select mode…</SelectItem>
                            {PAY_MODES.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </div>
                      {form.PaymentMode === "Cheque" && (
                        <>
                          <div>
                            <label className={labelCls}>Cheque Number</label>
                            <input
                              type="text"
                              value={form.ChequeNo}
                              onChange={(e) => setForm((f) => ({ ...f, ChequeNo: e.target.value }))}
                              className={fieldCls}
                            />
                          </div>
                          <div>
                            <label className={labelCls}>Cheque Date</label>
                            <DateInput
                              value={form.ChequeDate}
                              onChange={(e) => setForm((f) => ({ ...f, ChequeDate: e.target.value }))}
                              className={fieldCls}
                            />
                          </div>
                        </>
                      )}
                      {form.PaymentMode && form.PaymentMode !== "Cash" && form.PaymentMode !== "Cheque" && (
                        <div>
                          <label className={labelCls}>
                            {form.PaymentMode === "Home Loan" ? "Loan Disbursement Ref" : form.PaymentMode === "Other" ? "Reference / Details" : "Transaction Ref / UTR"}
                          </label>
                          <input
                            type="text"
                            value={form.TransactionRef}
                            onChange={(e) => setForm((f) => ({ ...f, TransactionRef: e.target.value }))}
                            className={fieldCls}
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  <div>
                    <label className={labelCls}>Notes / Remarks</label>
                    <textarea
                      value={form.Notes}
                      onChange={(e) => setForm((f) => ({ ...f, Notes: e.target.value }))}
                      rows={3}
                      placeholder="Optional remarks…"
                      className={`${fieldCls} h-auto py-2 resize-none`}
                    />
                  </div>

                  <p className="text-xs text-muted-foreground">
                    {hasWizardBooking
                      ? "Submitting updates this Parking-Only Booking immediately and resyncs its payment schedule & review checklist."
                      : "Submitting creates the Parking-Only Booking immediately — moving into Booking Data Review, Approvals, and Payment Schedule."}
                  </p>
                </div>
              )}

              {/* Sticky Footer Bar */}
              <div className="sticky bottom-0 z-20 flex justify-between gap-2 pt-3 pb-1 bg-background" style={{ borderTop: RULE }}>
                <button
                  type="button"
                  onClick={() => step > 1 && setStep(step - 1)}
                  disabled={step === 1}
                  className={`${KEY_LINE} h-9 px-3`}
                >
                  <ChevronLeft size={14} /> Back
                </button>
                <div className="flex gap-2">
                  <button type="button" onClick={resetWizard} className={`${KEY_LINE} h-9 px-3`}>
                    Cancel
                  </button>
                  {step === 1 && (
                    <button type="button" onClick={handleStep1Next} disabled={saving} className={`${KEY_INK} h-9 px-4`}>
                      {saving ? "Saving…" : "Next"} <ChevronRight size={14} />
                    </button>
                  )}
                  {step === 2 && (
                    <button type="button" onClick={handleBankDetailsNext} disabled={saving} className={`${KEY_INK} h-9 px-4`}>
                      {saving ? "Saving…" : "Next"} <ChevronRight size={14} />
                    </button>
                  )}
                  {step === 3 && (
                    <button type="button" onClick={() => advanceStep(4)} className={`${KEY_INK} h-9 px-4`}>
                      Next <ChevronRight size={14} />
                    </button>
                  )}
                  {step === 4 && (
                    <button type="button" onClick={() => advanceStep(5)} className={`${KEY_INK} h-9 px-4`}>
                      Next <ChevronRight size={14} />
                    </button>
                  )}
                  {step === 5 && (
                    <button type="button" onClick={handleFinalSubmit} disabled={saving || detailParkingLoading} className={`${KEY_INK} h-9 px-4`}>
                      {saving ? "Submitting…" : hasWizardBooking ? "Submit Edits" : "Submit Application"}
                    </button>
                  )}
                </div>
              </div>
            </>
          ) : (
            /* Attach to Existing Application Flow */
            <div className="space-y-4">
              <div>
                <label className={labelCls}>Customer&apos;s application *</label>
                <SearchableSelect
                  value={form.ApplicationId}
                  onChange={(v) => setForm((f) => ({ ...EMPTY_FORM, mode: "existing", ApplicationId: v, Notes: f.Notes }))}
                  placeholder="Select application…"
                  searchPlaceholder="Search name, mobile, application no…"
                  options={applications
                    .filter((a) => !a.IsPlotSale && !["Cancelled", "Rejected", "Expired", "Converted"].includes(String(a.Status || "")))
                    .map((a) => ({
                      value: String(a.Id),
                      label: [
                        a.ApplicantName || "—",
                        a.ApplicationNo,
                        a.BookingNo ? `Booked ${a.BookingNo}` : null,
                        a.ProjectMasterName,
                      ].filter(Boolean).join(" · "),
                    }))}
                />
                {appsError && <p className="text-xs text-destructive pt-1">{errMessage(appsErr, "Couldn't load applications.")}</p>}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className={labelCls}>Project</label>
                  <input type="text" readOnly disabled value={selectedProjectName || "Select application first"} className={fieldCls} />
                </div>
                <div>
                  <label className={labelCls}>Block (optional)</label>
                  <Select
                    value={form.BlockId || "__all__"}
                    disabled={formProjectId == null}
                    onValueChange={(v) => setForm((f) => ({
                      ...f,
                      BlockId: v === "__all__" ? "" : v,
                      ParkingMasterId: "",
                      ParkingType: "",
                      ParkingSlotId: "",
                      RateOverride: "",
                    }))}
                  >
                    <SelectTrigger className={selectTriggerCls}>
                      <SelectValue placeholder="Any block" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__all__">Any block</SelectItem>
                      {blocksForProject.map((b) => (
                        <SelectItem key={b.Id} value={String(b.Id)}>{b.Name || b.BlockName || `Block #${b.Id}`}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {formProjectId != null && ratesError ? (
                <p className="text-xs text-destructive">{errMessage(ratesErr, "Couldn't load available slots.")}</p>
              ) : formProjectId != null && ratesLoading ? (
                <p className="text-xs text-muted-foreground py-2">Loading available parking types &amp; slots…</p>
              ) : formProjectId != null && selectableRates.length === 0 ? (
                <GridGuidance
                  tone="waiting"
                  title="No parking inventory available"
                  text={`No active parking slots or rates found for this project${form.BlockId ? " / block" : ""}.`}
                />
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className={labelCls}>Parking type *</label>
                    <Select
                      value={selectedRateKey || "__none__"}
                      disabled={formProjectId == null}
                      onValueChange={(v) => {
                        if (v === "__none__") {
                          setForm((f) => ({ ...f, ParkingMasterId: "", ParkingType: "", ParkingSlotId: "", RateOverride: "" }));
                          return;
                        }
                        const r = selectableRates.find((x) => x.rateKey === v);
                        setForm((f) => ({
                          ...f,
                          ParkingMasterId: r?.ParkingMasterId != null ? String(r.ParkingMasterId) : "",
                          ParkingType: r?.ParkingType || "",
                          ParkingSlotId: "",
                          RateOverride: r?.Charge != null ? String(r.Charge) : "",
                        }));
                      }}
                    >
                      <SelectTrigger className={selectTriggerCls}>
                        <SelectValue placeholder={formProjectId == null ? "Select application first…" : "Select type…"} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">{formProjectId == null ? "Select application first…" : "Select type…"}</SelectItem>
                        {selectableRates.map((r) => (
                          <SelectItem key={r.rateKey} value={r.rateKey} disabled={r.AvailableSlots.length === 0}>
                            {`${r.ParkingType}${!form.BlockId && r.BlockName ? ` (${r.BlockName})` : ""} — ${
                              r.NeedsRate ? "Unrated (enter price)" : inr(r.Charge)
                            } (${r.AvailableSlots.length ? `${r.AvailableSlots.length} free` : "full"})`}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <label className={labelCls}>Slot *</label>
                    <SearchableSelect
                      value={form.ParkingSlotId}
                      onChange={(v) => setForm((f) => ({ ...f, ParkingSlotId: v }))}
                      disabled={!selectedRate}
                      placeholder={!selectedRate ? "Pick a type first" : "Select free slot…"}
                      searchPlaceholder="Search slot number…"
                      options={(selectedRate?.AvailableSlots || []).map((s) => ({ value: String(s.Id), label: s.SlotNo }))}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Rate (₹) {selectedRate?.NeedsRate ? "*" : ""}</label>
                    <input
                      type="number"
                      min={1}
                      step="0.01"
                      disabled={!selectedRate}
                      value={form.RateOverride}
                      onChange={(e) => setForm((f) => ({ ...f, RateOverride: e.target.value }))}
                      placeholder={selectedRate?.Charge != null ? String(selectedRate.Charge) : "Auto-fills"}
                      className={`${fieldCls} tabular-nums`}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>Notes (optional)</label>
                    <input
                      value={form.Notes}
                      onChange={(e) => setForm((f) => ({ ...f, Notes: e.target.value }))}
                      placeholder="Optional remarks…"
                      className={fieldCls}
                    />
                  </div>
                </div>
              )}

              {selectedRate && Number(form.RateOverride || selectedRate.Charge || 0) > 0 && (
                <div className="border border-border bg-muted/20 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs rounded-md">
                  <span className="text-muted-foreground">
                    Slot base price: <strong className="text-foreground tabular-nums">{inr(Number(form.RateOverride || selectedRate.Charge || 0))}</strong>
                  </span>
                  <span className="text-muted-foreground">
                    GST follows the booking&apos;s HSN bracket when converted/added
                  </span>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3" style={{ borderTop: RULE }}>
                <button type="button" onClick={resetWizard} className={`${KEY_LINE} h-9 px-3`}>Cancel</button>
                <button
                  type="button"
                  onClick={handleAttachToExisting}
                  disabled={saving || !form.ApplicationId || !selectedRate || !form.ParkingSlotId || (selectedRate.NeedsRate && !(Number(form.RateOverride) > 0))}
                  className={`${KEY_INK} h-9 px-4`}
                >
                  {saving ? "Attaching…" : selectedApp?.BookingId ? "Add to Booking" : "Hold Slot on Application"}
                </button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
};

export default CrmParkingBooking;
