import { panDisplay } from "@/lib/panDisplay";
import React, { useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Briefcase,
  Building2,
  Download,
  ExternalLink,
  Eye,
  FileCheck2,
  FileText,
  IndianRupee,
  Mail,
  Pencil,
  Percent,
  Phone,
  Plus,
  Power,
  Receipt,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
} from "lucide-react";
import { translateError } from "@/lib/translateError";
import { addRecord, deleteRecord, getList, updateRecord } from "@/api/accountHeadApi";
import { failure, fetchWithAuth } from "@/lib/fetchWithAuth";
import { usePageRights } from "@/hooks/usePageRights";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { useSheetAsk } from "@/components/sheet/SheetAsk";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  CrmAppPage,
  CrmGrid,
  CrmRowMenu,
  exportGrid,
  GRID_BTN,
  GRID_BTN_BRAND,
  GRID_CARD,
  GRID_INPUT,
  GridColumnChooser,
  GridFormField,
  GridSearch,
  GridSegment,
  GridTabs,
  GridToneMark,
  useGridPrefs,
  type GridCol,
} from "@/components/crm/CrmDataTable";
import { type CrmSort } from "@/hooks/useCrmListState";
import { cn } from "@/lib/utils";
import { BrokerageTiersTab } from "./brokerMaster/BrokerageTiersTab";

function AuthDownloadLink({ url, filename, label }: { url: string; filename: string; label: string }) {
  const [loading, setLoading] = useState(false);
  const handleDownload = async (e: React.MouseEvent) => {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    try {
      const res = await fetchWithAuth(url);
      if (!res.ok) throw await failure(res, "Couldn't load file");
      const blob = await res.blob();
      const objectUrl = window.URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename;
      anchor.click();
      setTimeout(() => window.URL.revokeObjectURL(objectUrl), 10000);
    } catch (err: unknown) {
      toast.error((err as Error).message || "Couldn't download file");
    } finally {
      setLoading(false);
    }
  };
  return (
    <button
      type="button"
      onClick={handleDownload}
      disabled={loading}
      className="inline-flex items-center gap-1.5 text-xs font-medium text-primary underline underline-offset-2 hover:text-primary/80 disabled:opacity-50"
    >
      <FileText className="h-3.5 w-3.5" />
      {loading ? "Downloading…" : label}
    </button>
  );
}

const BROKER_TYPE = "BR";
const NUM = "tabular-nums";
const fmtINR = (n: number | null | undefined) =>
  n == null ? "—" : `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

function initialsOf(name: string): string {
  const parts = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "BR";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

type BrokerWorkspace = "brokers" | "tiers";
type BrokerStatusTab = "all" | "active" | "inactive" | "rera" | "with_deals";

interface RawBrokerItem {
  LHeadId: number;
  LHeadName?: string | null;
  LHeadContactPerson?: string | null;
  LHeadPhone?: string | null;
  LHeadEmail?: string | null;
  LGST?: string | null;
  LHeadPan?: string | null;
  LHeadRera?: string | null;
  LHeadCertificateUrl?: string | null;
  LHeadCertificateFileName?: string | null;
  LHeadPaymentTerms?: string | null;
  LHeadAddress?: string | null;
  LHeadStatus?: boolean | number;
  IsTdsApplicable?: boolean | number;
  TdsLimitApplicable?: boolean | number | null;
  TdsSingleBillLimit?: number | string | null;
  TdsYearlyLimit?: number | string | null;
}

interface Broker {
  LHeadId: number;
  LHeadName: string;
  LHeadContactPerson: string | null;
  LHeadPhone: string | null;
  LHeadEmail: string | null;
  LGST: string | null;
  LHeadPan: string | null;
  LHeadRera: string | null;
  LHeadCertificateUrl: string | null;
  LHeadCertificateFileName: string | null;
  LHeadPaymentTerms: string | null;
  LHeadAddress: string | null;
  LHeadStatus: boolean;
  isTdsApplicable: boolean;
  tdsLimitApplicable: boolean;
  tdsSingleBillLimit: number | null;
  tdsYearlyLimit: number | null;
}

interface BrokerSummary {
  BrokerId: number;
  DealCount: number;
  TotalCommission: number;
  TotalPaid: number;
}

interface BrokerDeal {
  Id: number;
  BookingId: number;
  BookingNo: string;
  ProjectName: string | null;
  UnitNo: string | null;
  ApplicantName: string | null;
  DealValue: number | null;
  RatePercent: number | null;
  ComputedAmount: number | null;
  TotalPaid: number | null;
  Status: string;
}

interface BrokerForm {
  LHeadName: string;
  LHeadContactPerson: string;
  LHeadPhone: string;
  LHeadEmail: string;
  LGST: string;
  LHeadPan: string;
  LHeadRera: string;
  LHeadPaymentTerms: string;
  LHeadAddress: string;
  LHeadStatus: boolean;
  isTdsApplicable: boolean;
  tdsLimitApplicable: boolean;
  tdsSingleBillLimit: string;
  tdsYearlyLimit: string;
}

const EMPTY_FORM: BrokerForm = {
  LHeadName: "",
  LHeadContactPerson: "",
  LHeadPhone: "",
  LHeadEmail: "",
  LGST: "",
  LHeadPan: "",
  LHeadRera: "",
  LHeadPaymentTerms: "",
  LHeadAddress: "",
  LHeadStatus: true,
  isTdsApplicable: true,
  tdsLimitApplicable: true,
  tdsSingleBillLimit: "",
  tdsYearlyLimit: "",
};

const CrmBrokerMaster: React.FC = () => {
  const qc = useQueryClient();
  const ask = useSheetAsk();
  const [searchParams, setSearchParams] = useSearchParams();
  const workspace: BrokerWorkspace = searchParams.get("tab") === "tiers" ? "tiers" : "brokers";

  const brokerRights = usePageRights("broker-master");
  const tierRights = usePageRights("crm-brokerage-rate-tiers");
  const effectiveTierRights = {
    canCreate: tierRights.canCreate || brokerRights.canCreate,
    canEdit: tierRights.canEdit || brokerRights.canEdit,
    canDelete: tierRights.canDelete || brokerRights.canDelete,
  };

  const [statusTab, setStatusTab] = useState<BrokerStatusTab>("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<CrmSort>({ key: "LHeadName", dir: "asc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [selected, setSelected] = useState<Map<string | number, Broker>>(() => new Map());

  const [formModalOpen, setFormModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<BrokerForm>(EMPTY_FORM);
  const [nameError, setNameError] = useState(false);
  const [certFile, setCertFile] = useState<File | null>(null);
  const [uploadingCert, setUploadingCert] = useState(false);
  const certInputRef = useRef<HTMLInputElement>(null);

  const [viewRecord, setViewRecord] = useState<Broker | null>(null);
  const [tierCreateSignal, setTierCreateSignal] = useState(0);
  const [tierExportSignal, setTierExportSignal] = useState(0);

  const setWorkspace = (tab: BrokerWorkspace) => {
    const next = new URLSearchParams(searchParams);
    if (tab === "brokers") next.delete("tab");
    else next.set("tab", "tiers");
    setSearchParams(next, { replace: true });
    setPage(1);
  };

  const {
    data: rawData,
    isLoading,
    isFetching,
    refetch,
    isError,
    error,
  } = useQuery({
    queryKey: ["account-head", BROKER_TYPE],
    queryFn: () => getList(BROKER_TYPE),
    staleTime: 5 * 60 * 1000,
  });

  const { data: summaryRows = [] } = useQuery<BrokerSummary[]>({
    queryKey: ["crm-brokerage-summary"],
    queryFn: async () => {
      const r = await fetchWithAuth("/api/crm/brokerage/broker-summary");
      return r.ok ? r.json() : [];
    },
    staleTime: 60_000,
  });

  const { data: tiersPreview = [] } = useQuery<Array<{ IsActive?: boolean | number }>>({
    queryKey: ["crm-brokerage-rate-tiers-master"],
    queryFn: async () => {
      const r = await fetchWithAuth("/api/crm/brokerage-rate-tiers");
      return r.ok ? r.json() : [];
    },
    staleTime: 60_000,
  });

  const { data: brokerDeals = [], isLoading: dealsLoading } = useQuery<BrokerDeal[]>({
    queryKey: ["crm-brokerage-deals", viewRecord?.LHeadId],
    enabled: Boolean(viewRecord?.LHeadId),
    queryFn: async () => {
      const r = await fetchWithAuth(`/api/crm/brokerage/broker-deals/${viewRecord!.LHeadId}`);
      return r.ok ? r.json() : [];
    },
    staleTime: 30_000,
  });

  const summaryMap = useMemo(() => {
    const m = new Map<number, BrokerSummary>();
    for (const s of summaryRows) m.set(Number(s.BrokerId), s);
    return m;
  }, [summaryRows]);

  const brokers: Broker[] = useMemo(() => {
    if (!Array.isArray(rawData)) return [];
    return (rawData as RawBrokerItem[]).map((item) => ({
      LHeadId: item.LHeadId,
      LHeadName: item.LHeadName || "",
      LHeadContactPerson: item.LHeadContactPerson || null,
      LHeadPhone: item.LHeadPhone || null,
      LHeadEmail: item.LHeadEmail || null,
      LGST: item.LGST || null,
      LHeadPan: item.LHeadPan || null,
      LHeadRera: item.LHeadRera || null,
      LHeadCertificateUrl: item.LHeadCertificateUrl || null,
      LHeadCertificateFileName: item.LHeadCertificateFileName || null,
      LHeadPaymentTerms: item.LHeadPaymentTerms || null,
      LHeadAddress: item.LHeadAddress || null,
      LHeadStatus: Boolean(item.LHeadStatus),
      isTdsApplicable: Boolean(item.IsTdsApplicable),
      tdsLimitApplicable: item.TdsLimitApplicable == null ? true : Boolean(item.TdsLimitApplicable),
      tdsSingleBillLimit: item.TdsSingleBillLimit != null ? Number(item.TdsSingleBillLimit) : null,
      tdsYearlyLimit: item.TdsYearlyLimit != null ? Number(item.TdsYearlyLimit) : null,
    }));
  }, [rawData]);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["account-head", BROKER_TYPE] });
    qc.invalidateQueries({ queryKey: ["broker-master"] });
    qc.invalidateQueries({ queryKey: ["crm-brokers-dropdown"] });
    qc.invalidateQueries({ queryKey: ["crm-brokerage-summary"] });
  };

  const handleRefreshAll = () => {
    refetch();
    qc.invalidateQueries({ queryKey: ["crm-brokerage-summary"] });
    qc.invalidateQueries({ queryKey: ["crm-brokerage-rate-tiers-master"] });
  };

  const buildPayload = (f: BrokerForm) => ({
    LHeadName: f.LHeadName.trim(),
    LHeadType: BROKER_TYPE,
    LHeadContactPerson: f.LHeadContactPerson || null,
    LHeadPhone: f.LHeadPhone || null,
    LHeadEmail: f.LHeadEmail || null,
    LGST: f.LGST || null,
    LHeadPan: f.LHeadPan || null,
    LHeadRera: f.LHeadRera || null,
    LHeadPaymentTerms: f.LHeadPaymentTerms || null,
    LHeadAddress: f.LHeadAddress || null,
    LHeadStatus: f.LHeadStatus,
    IsTdsApplicable: f.isTdsApplicable,
    TdsLimitApplicable: f.tdsLimitApplicable,
    TdsSingleBillLimit: f.tdsSingleBillLimit,
    TdsYearlyLimit: f.tdsYearlyLimit,
    LBranchName: null,
    LGSTState: null,
    LCountry: "India",
    LDescription: null,
  });

  const createMut = useMutation({
    mutationFn: (f: BrokerForm) => addRecord(buildPayload(f), BROKER_TYPE),
    onSuccess: (data: { LHeadId?: number } | undefined) => {
      toast.success("Broker created");
      invalidate();
      if (data?.LHeadId && brokerRights.canEdit) {
        setEditingId(data.LHeadId);
      } else {
        closeFormModal();
      }
    },
    onError: (e: Error) => toast.error(translateError(e.message)),
  });

  const updateMut = useMutation({
    mutationFn: ({ id, data }: { id: number; data: BrokerForm }) => updateRecord(id, buildPayload(data), BROKER_TYPE),
    onSuccess: () => {
      toast.success("Broker updated");
      invalidate();
      closeFormModal();
    },
    onError: (e: Error) => toast.error(translateError(e.message)),
  });

  const deleteMut = useMutation({
    mutationFn: (id: number) => deleteRecord(id),
    onSuccess: () => {
      toast.success("Broker deleted");
      invalidate();
    },
    onError: (e: Error) => toast.error(translateError(e.message)),
  });

  const toggleStatusMut = useMutation({
    mutationFn: (b: Broker) =>
      updateRecord(
        b.LHeadId,
        {
          LHeadName: b.LHeadName,
          LHeadType: BROKER_TYPE,
          LHeadContactPerson: b.LHeadContactPerson,
          LHeadPhone: b.LHeadPhone,
          LHeadEmail: b.LHeadEmail,
          LGST: b.LGST,
          LHeadPan: b.LHeadPan,
          LHeadRera: b.LHeadRera,
          LHeadPaymentTerms: b.LHeadPaymentTerms,
          LHeadAddress: b.LHeadAddress,
          LHeadStatus: !b.LHeadStatus,
          IsTdsApplicable: b.isTdsApplicable,
          TdsLimitApplicable: b.tdsLimitApplicable,
          TdsSingleBillLimit: b.tdsSingleBillLimit ?? "",
          TdsYearlyLimit: b.tdsYearlyLimit ?? "",
          LBranchName: null,
          LGSTState: null,
          LCountry: "India",
          LDescription: null,
        },
        BROKER_TYPE,
      ),
    onSuccess: (_data, b) => {
      toast.success(`Broker ${b.LHeadStatus ? "deactivated" : "activated"}`);
      invalidate();
    },
    onError: (e: Error) => toast.error(translateError(e.message)),
  });

  const closeFormModal = () => {
    setFormModalOpen(false);
    setEditingId(null);
    setForm(EMPTY_FORM);
    setNameError(false);
    setCertFile(null);
  };

  const openCreateModal = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setNameError(false);
    setCertFile(null);
    setFormModalOpen(true);
  };

  const openEditModal = (b: Broker) => {
    setEditingId(b.LHeadId);
    setForm({
      LHeadName: b.LHeadName ?? "",
      LHeadContactPerson: b.LHeadContactPerson ?? "",
      LHeadPhone: b.LHeadPhone ?? "",
      LHeadEmail: b.LHeadEmail ?? "",
      LGST: b.LGST ?? "",
      LHeadPan: b.LHeadPan ?? "",
      LHeadRera: b.LHeadRera ?? "",
      LHeadPaymentTerms: b.LHeadPaymentTerms ?? "",
      LHeadAddress: b.LHeadAddress ?? "",
      LHeadStatus: b.LHeadStatus,
      isTdsApplicable: b.isTdsApplicable,
      tdsLimitApplicable: b.tdsLimitApplicable,
      tdsSingleBillLimit: b.tdsSingleBillLimit != null ? String(b.tdsSingleBillLimit) : "",
      tdsYearlyLimit: b.tdsYearlyLimit != null ? String(b.tdsYearlyLimit) : "",
    });
    setNameError(false);
    setCertFile(null);
    setFormModalOpen(true);
  };

  const handleSave = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!form.LHeadName.trim()) {
      setNameError(true);
      return;
    }
    if (editingId !== null) updateMut.mutate({ id: editingId, data: form });
    else createMut.mutate(form);
  };

  const handleUploadCertificate = async () => {
    if (!certFile || editingId === null) return;
    setUploadingCert(true);
    try {
      const formData = new FormData();
      formData.append("file", certFile);
      const res = await fetchWithAuth(`/api/account-head/${editingId}/certificate`, { method: "POST", body: formData });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Upload failed");
      toast.success("Certificate uploaded");
      setCertFile(null);
      if (certInputRef.current) certInputRef.current.value = "";
      invalidate();
    } catch (err: unknown) {
      toast.error(translateError((err as Error).message));
    } finally {
      setUploadingCert(false);
    }
  };

  const confirmDelete = async (b: Broker) => {
    if (!(await ask.confirm(`Delete broker "${b.LHeadName}"?`, { okLabel: "Delete", danger: true }))) return;
    deleteMut.mutate(b.LHeadId);
  };

  const stats = useMemo(() => {
    const active = brokers.filter((b) => b.LHeadStatus).length;
    const reraVerified = brokers.filter((b) => Boolean(b.LHeadRera)).length;
    const withDeals = brokers.filter((b) => (summaryMap.get(b.LHeadId)?.DealCount ?? 0) > 0).length;
    const certificates = brokers.filter((b) => Boolean(b.LHeadCertificateFileName)).length;
    const totalDeals = summaryRows.reduce((acc, s) => acc + Number(s.DealCount || 0), 0);
    const totalCommission = summaryRows.reduce((acc, s) => acc + Number(s.TotalCommission || 0), 0);
    const totalPaid = summaryRows.reduce((acc, s) => acc + Number(s.TotalPaid || 0), 0);
    const activeTiers = tiersPreview.filter((t) => Boolean(t.IsActive)).length;
    return {
      total: brokers.length,
      active,
      inactive: brokers.length - active,
      reraVerified,
      withDeals,
      certificates,
      totalDeals,
      totalCommission,
      totalPaid,
      activeTiers,
    };
  }, [brokers, summaryRows, tiersPreview, summaryMap]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return brokers.filter((b) => {
      if (statusTab === "active" && !b.LHeadStatus) return false;
      if (statusTab === "inactive" && b.LHeadStatus) return false;
      if (statusTab === "rera" && !b.LHeadRera) return false;
      if (statusTab === "with_deals" && !(summaryMap.get(b.LHeadId)?.DealCount ?? 0)) return false;
      if (!q) return true;
      return (
        b.LHeadName.toLowerCase().includes(q) ||
        (b.LHeadContactPerson ?? "").toLowerCase().includes(q) ||
        (b.LHeadPhone ?? "").toLowerCase().includes(q) ||
        (b.LHeadRera ?? "").toLowerCase().includes(q) ||
        (b.LHeadPan ?? "").toLowerCase().includes(q) ||
        (b.LGST ?? "").toLowerCase().includes(q)
      );
    });
  }, [brokers, statusTab, search, summaryMap]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    const dir = sort.dir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      if (sort.key === "deals") {
        return ((summaryMap.get(a.LHeadId)?.DealCount ?? 0) - (summaryMap.get(b.LHeadId)?.DealCount ?? 0)) * dir;
      }
      if (sort.key === "commission") {
        return (
          ((summaryMap.get(a.LHeadId)?.TotalCommission ?? 0) - (summaryMap.get(b.LHeadId)?.TotalCommission ?? 0)) * dir
        );
      }
      if (sort.key === "LHeadStatus") {
        return (Number(a.LHeadStatus) - Number(b.LHeadStatus)) * dir;
      }
      const va = String((a as unknown as Record<string, unknown>)[sort.key] ?? "");
      const vb = String((b as unknown as Record<string, unknown>)[sort.key] ?? "");
      return va.localeCompare(vb, "en", { sensitivity: "base" }) * dir;
    });
    return list;
  }, [filtered, sort, summaryMap]);

  const cols: GridCol<Broker>[] = useMemo(
    () => [
      {
        id: "LHeadName",
        label: "Broker",
        locked: true,
        sortKey: "LHeadName",
        csv: (r) => r.LHeadName,
        cell: (r) => (
          <div className="flex items-center gap-3 py-0.5">
            <div className="h-8 w-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center text-xs font-bold shrink-0">
              {initialsOf(r.LHeadName)}
            </div>
            <div className="min-w-0">
              <button
                type="button"
                onClick={() => setViewRecord(r)}
                className="font-semibold text-foreground hover:text-primary hover:underline text-left truncate block"
              >
                {r.LHeadName}
              </button>
              <div className="text-[11px] text-muted-foreground truncate">
                {r.LHeadContactPerson || r.LHeadEmail || "No contact listed"}
              </div>
            </div>
          </div>
        ),
      },
      {
        id: "LHeadPhone",
        label: "Contact",
        sortKey: "LHeadPhone",
        csv: (r) => r.LHeadPhone || "",
        cell: (r) => (
          <div className="space-y-0.5">
            <div className={cn("text-xs text-foreground", NUM)}>{r.LHeadPhone || "—"}</div>
            {r.LHeadEmail && <div className="text-[11px] text-muted-foreground truncate max-w-[160px]">{r.LHeadEmail}</div>}
          </div>
        ),
      },
      {
        id: "LHeadRera",
        label: "RERA & Compliance",
        sortKey: "LHeadRera",
        csv: (r) => r.LHeadRera || "",
        cell: (r) => (
          <div className="space-y-1">
            <div className={cn("text-xs font-medium text-foreground", NUM)}>{r.LHeadRera || "—"}</div>
            <div className="flex flex-wrap items-center gap-1.5">
              {r.LHeadCertificateFileName && (
                <span className="inline-flex items-center rounded-full bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                  Cert on file
                </span>
              )}
              {r.isTdsApplicable && (
                <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                  TDS 194H
                </span>
              )}
            </div>
          </div>
        ),
      },
      {
        id: "deals",
        label: "Deals",
        align: "right",
        sortKey: "deals",
        csv: (r) => summaryMap.get(r.LHeadId)?.DealCount ?? 0,
        cell: (r) => {
          const count = summaryMap.get(r.LHeadId)?.DealCount ?? 0;
          return (
            <span
              className={cn(
                "inline-flex items-center justify-center rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums",
                count > 0 ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
              )}
            >
              {count}
            </span>
          );
        },
      },
      {
        id: "commission",
        label: "Commission & Payout",
        align: "right",
        sortKey: "commission",
        csv: (r) => summaryMap.get(r.LHeadId)?.TotalCommission ?? 0,
        cell: (r) => {
          const s = summaryMap.get(r.LHeadId);
          if (!s || !s.DealCount) return <span className="text-xs text-muted-foreground">—</span>;
          const pct = s.TotalCommission > 0 ? Math.min(100, Math.round((s.TotalPaid / s.TotalCommission) * 100)) : 0;
          return (
            <div className="text-right space-y-1 min-w-[115px] ml-auto">
              <div className={cn("text-xs font-semibold text-foreground", NUM)}>{fmtINR(s.TotalCommission)}</div>
              <div className="flex items-center justify-end gap-1.5 text-[10px] text-muted-foreground">
                <span>Paid {fmtINR(s.TotalPaid)}</span>
                <div className="w-10 h-1.5 rounded-full bg-muted overflow-hidden">
                  <div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} />
                </div>
              </div>
            </div>
          );
        },
      },
      {
        id: "LHeadStatus",
        label: "Status",
        sortKey: "LHeadStatus",
        csv: (r) => (r.LHeadStatus ? "Active" : "Inactive"),
        cell: (r) => <GridToneMark tone={r.LHeadStatus ? "done" : "draft"} text={r.LHeadStatus ? "Active" : "Inactive"} />,
      },
      {
        id: "actions",
        label: "",
        align: "right",
        locked: true,
        cell: (r) => (
          <CrmRowMenu
            items={[
              {
                label: "Details & Linked Deals",
                icon: Eye,
                onClick: () => setViewRecord(r),
              },
              ...(brokerRights.canEdit
                ? [
                    {
                      label: "Edit Broker",
                      icon: Pencil,
                      onClick: () => openEditModal(r),
                    },
                    {
                      label: r.LHeadStatus ? "Deactivate" : "Activate",
                      icon: Power,
                      onClick: () => toggleStatusMut.mutate(r),
                    },
                  ]
                : []),
              ...(brokerRights.canDelete
                ? [
                    {
                      label: "Delete Broker",
                      icon: Trash2,
                      danger: true,
                      onClick: () => confirmDelete(r),
                    },
                  ]
                : []),
            ]}
          />
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [brokerRights.canEdit, brokerRights.canDelete, summaryMap],
  );

  const [prefs, setPrefs] = useGridPrefs("crm-broker-master", cols);

  const paged = sorted.slice((page - 1) * pageSize, page * pageSize);
  const editingBroker = editingId !== null ? brokers.find((b) => b.LHeadId === editingId) : null;
  const saving = createMut.isPending || updateMut.isPending;
  const viewSummary = viewRecord ? summaryMap.get(viewRecord.LHeadId) : undefined;

  return (
    <div className="space-y-4">
      {ask.node}
      <Breadcrumbs items={["CRM", "Setup", "Broker Master"]} />

      <CrmAppPage
        icon={Briefcase}
        section="CRM · Setup"
        title="Broker Master"
        subtitle="Manage channel partners, RERA & TDS compliance, linked deal commissions, and default commission tiers."
        actions={
          <>
            <button type="button" onClick={handleRefreshAll} disabled={isFetching} className={GRID_BTN}>
              <RefreshCw className={cn("h-3.5 w-3.5", isFetching && "animate-spin")} />
              Refresh
            </button>
            <Link to="/crm/broker-payments" className={GRID_BTN}>
              <ExternalLink className="h-3.5 w-3.5" />
              Brokerage Payouts
            </Link>
            {(workspace === "brokers" ? brokerRights.canExport : brokerRights.canExport || tierRights.canView) && (
              <button
                type="button"
                onClick={() =>
                  workspace === "brokers"
                    ? exportGrid(sorted, cols, "broker-master")
                    : setTierExportSignal((n) => n + 1)
                }
                disabled={workspace === "brokers" ? sorted.length === 0 : tiersPreview.length === 0}
                className={GRID_BTN}
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </button>
            )}
            {workspace === "brokers" && brokerRights.canCreate && (
              <button type="button" onClick={openCreateModal} className={GRID_BTN_BRAND}>
                <Plus className="h-3.5 w-3.5" />
                New Broker
              </button>
            )}
            {workspace === "tiers" && effectiveTierRights.canCreate && (
              <button
                type="button"
                onClick={() => setTierCreateSignal((n) => n + 1)}
                className={GRID_BTN_BRAND}
              >
                <Plus className="h-3.5 w-3.5" />
                New Tier
              </button>
            )}
          </>
        }
      >
        {/* Unified KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <button
            type="button"
            onClick={() => {
              setWorkspace("brokers");
              setStatusTab("all");
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              workspace === "brokers" && (statusTab === "all" || statusTab === "active" || statusTab === "inactive")
                ? "border-primary ring-1 ring-primary/30"
                : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Channel Partners</span>
              <span className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                <Users size={15} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.total.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {stats.active} active · {stats.inactive} inactive
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setWorkspace("brokers");
              setStatusTab("rera");
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              workspace === "brokers" && statusTab === "rera" ? "border-primary ring-1 ring-primary/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">RERA Verified</span>
              <span className="h-8 w-8 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <FileCheck2 size={15} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.reraVerified.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{stats.certificates} certificates on file</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setWorkspace("brokers");
              setStatusTab("with_deals");
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              workspace === "brokers" && statusTab === "with_deals"
                ? "border-primary ring-1 ring-primary/30"
                : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Deals &amp; Commission</span>
              <span className="h-8 w-8 rounded-lg bg-blue-500/10 flex items-center justify-center text-blue-600 dark:text-blue-400">
                <IndianRupee size={15} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {fmtINR(stats.totalCommission)}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {stats.totalDeals} linked deals · Paid {fmtINR(stats.totalPaid)}
              </p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setWorkspace("tiers")}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              workspace === "tiers" ? "border-primary ring-1 ring-primary/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Commission Tiers</span>
              <span className="h-8 w-8 rounded-lg bg-amber-500/10 flex items-center justify-center text-amber-600 dark:text-amber-400">
                <Percent size={15} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {stats.activeTiers.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">Active deal-value slabs</p>
            </div>
          </button>
        </div>

        {/* Unified Workspace Card */}
        <div className={cn(GRID_CARD, "p-4 space-y-3")}>
          {workspace === "brokers" ? (
            <>
              <GridTabs
                active={statusTab}
                label="Broker status filter"
                onChange={(v) => {
                  setStatusTab(v as BrokerStatusTab);
                  setPage(1);
                }}
                tabs={[
                  { key: "all", label: "All Brokers", count: stats.total },
                  { key: "active", label: "Active", count: stats.active },
                  { key: "inactive", label: "Inactive", count: stats.inactive },
                  { key: "rera", label: "RERA Verified", count: stats.reraVerified },
                  { key: "with_deals", label: "With Deals", count: stats.withDeals },
                ]}
                end={
                  <div className="py-1.5">
                    <GridSegment<BrokerWorkspace>
                      label="Broker workspace"
                      value={workspace}
                      onChange={setWorkspace}
                      options={[
                        { key: "brokers", label: "Brokers", icon: Users },
                        { key: "tiers", label: "Commission Tiers", icon: Percent },
                      ]}
                    />
                  </div>
                }
              />

              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex-1 min-w-[240px] max-w-md">
                  <GridSearch
                    value={search}
                    onChange={(v) => {
                      setSearch(v);
                      setPage(1);
                    }}
                    placeholder="Search broker name, contact, phone, RERA, PAN…"
                  />
                </div>
                <GridColumnChooser cols={cols} prefs={prefs} onChange={setPrefs} />
              </div>

              {isError && (
                <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive flex items-center justify-between">
                  <span>{(error as Error)?.message || "Couldn't load brokers."}</span>
                  <button type="button" onClick={() => refetch()} className={GRID_BTN}>
                    Retry
                  </button>
                </div>
              )}

              <CrmGrid
                rows={paged}
                cols={cols}
                prefs={prefs}
                onPrefs={setPrefs}
                rowKey={(r) => r.LHeadId}
                onRowClick={(r) => setViewRecord(r)}
                loading={isLoading}
                fetching={isFetching}
                sort={sort}
                onSort={(k) =>
                  setSort((prev) => ({ key: k, dir: prev.key === k && prev.dir === "asc" ? "desc" : "asc" }))
                }
                selected={selected}
                onSelect={setSelected}
                page={page}
                pageSize={pageSize}
                total={sorted.length}
                onPage={setPage}
                onPageSize={(n) => {
                  setPageSize(n);
                  setPage(1);
                }}
                empty={
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-foreground">
                      {search || statusTab !== "all" ? "No matching brokers" : "No brokers added yet"}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {search || statusTab !== "all"
                        ? "Try clearing your search or switching tabs."
                        : "Add your first broker to link deals and track commissions."}
                    </p>
                  </div>
                }
              />
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-border">
                <div className="text-xs font-semibold text-foreground">Default Brokerage Commission Tiers</div>
                <GridSegment<BrokerWorkspace>
                  label="Broker workspace"
                  value={workspace}
                  onChange={setWorkspace}
                  options={[
                    { key: "brokers", label: "Brokers", icon: Users },
                    { key: "tiers", label: "Commission Tiers", icon: Percent },
                  ]}
                />
              </div>
              <BrokerageTiersTab
                canCreate={effectiveTierRights.canCreate}
                canEdit={effectiveTierRights.canEdit}
                canDelete={effectiveTierRights.canDelete}
                createSignal={tierCreateSignal}
                exportSignal={tierExportSignal}
              />
            </>
          )}
        </div>
      </CrmAppPage>

      {/* Add / Edit Broker Modal */}
      <Dialog open={formModalOpen} onOpenChange={(o) => { if (!o) closeFormModal(); }}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2.5">
              <span className="h-8 w-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center text-xs font-bold">
                {editingId != null ? initialsOf(form.LHeadName) : <Plus className="h-4 w-4" />}
              </span>
              <span>
                {editingId != null ? `Edit Broker · ${editingBroker?.LHeadName || form.LHeadName}` : "New Channel Partner"}
              </span>
            </DialogTitle>
            <DialogDescription>
              Creates and maintains a Sundry Creditor ledger account for brokerage payouts and TDS compliance.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSave} className="space-y-4">
            {/* Section 1: Basic Info */}
            <div className="rounded-xl border border-border p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                <Building2 className="h-3.5 w-3.5 text-primary" />
                Partner &amp; Contact Details
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <GridFormField label="Broker Name" required>
                  <input
                    className={cn(GRID_INPUT, nameError && "border-destructive")}
                    value={form.LHeadName}
                    onChange={(e) => {
                      setForm((p) => ({ ...p, LHeadName: e.target.value }));
                      setNameError(false);
                    }}
                    placeholder="e.g. Ramesh Realty Brokers"
                  />
                  {nameError && <p className="mt-1 text-xs text-destructive">Broker name is required</p>}
                </GridFormField>

                <GridFormField label="Contact Person">
                  <input
                    className={GRID_INPUT}
                    value={form.LHeadContactPerson}
                    onChange={(e) => setForm((p) => ({ ...p, LHeadContactPerson: e.target.value }))}
                    placeholder="Primary contact name"
                  />
                </GridFormField>

                <GridFormField label="Phone">
                  <input
                    className={cn(GRID_INPUT, NUM)}
                    value={form.LHeadPhone}
                    onChange={(e) => setForm((p) => ({ ...p, LHeadPhone: e.target.value }))}
                    placeholder="Mobile or office phone"
                  />
                </GridFormField>

                <GridFormField label="Email">
                  <input
                    type="email"
                    className={GRID_INPUT}
                    value={form.LHeadEmail}
                    onChange={(e) => setForm((p) => ({ ...p, LHeadEmail: e.target.value }))}
                    placeholder="broker@example.com"
                  />
                </GridFormField>
              </div>
            </div>

            {/* Section 2: Compliance & Terms */}
            <div className="rounded-xl border border-border p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                RERA, PAN &amp; Payment Terms
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <GridFormField label="RERA Number">
                  <input
                    className={cn(GRID_INPUT, NUM)}
                    value={form.LHeadRera}
                    onChange={(e) => setForm((p) => ({ ...p, LHeadRera: e.target.value.toUpperCase() }))}
                    placeholder="e.g. A51800000123"
                  />
                </GridFormField>

                <GridFormField label="PAN">
                  <input
                    className={cn(GRID_INPUT, NUM)}
                    maxLength={10}
                    value={form.LHeadPan}
                    onChange={(e) => setForm((p) => ({ ...p, LHeadPan: e.target.value.toUpperCase() }))}
                    placeholder="10-character PAN"
                  />
                </GridFormField>

                <GridFormField label="GSTIN">
                  <input
                    className={cn(GRID_INPUT, NUM)}
                    maxLength={15}
                    value={form.LGST}
                    onChange={(e) => setForm((p) => ({ ...p, LGST: e.target.value.toUpperCase() }))}
                    placeholder="15-character GSTIN"
                  />
                </GridFormField>

                <GridFormField label="Payment Terms">
                  <input
                    className={GRID_INPUT}
                    value={form.LHeadPaymentTerms}
                    onChange={(e) => setForm((p) => ({ ...p, LHeadPaymentTerms: e.target.value }))}
                    placeholder="e.g. Post-registration"
                  />
                </GridFormField>

                <GridFormField label="Address">
                  <input
                    className={GRID_INPUT}
                    value={form.LHeadAddress}
                    onChange={(e) => setForm((p) => ({ ...p, LHeadAddress: e.target.value }))}
                    placeholder="Office address"
                  />
                </GridFormField>
              </div>

              {editingId !== null && brokerRights.canEdit && (
                <div className="rounded-lg border border-dashed border-border bg-muted/20 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground">RERA / Broker Certificate</span>
                    {editingBroker?.LHeadCertificateFileName && (
                      <AuthDownloadLink
                        url={`/api/account-head/${editingId}/certificate/file`}
                        filename={editingBroker.LHeadCertificateFileName}
                        label={`${editingBroker.LHeadCertificateFileName} (download)`}
                      />
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={certInputRef}
                      type="file"
                      accept=".pdf,.jpg,.jpeg,.png,.webp"
                      onChange={(e) => setCertFile(e.target.files?.[0] || null)}
                      className="flex-1 min-w-[12rem] text-xs text-muted-foreground file:mr-2 file:rounded-md file:border file:border-border file:bg-card file:px-2.5 file:py-1 file:text-xs file:font-medium"
                    />
                    <button
                      type="button"
                      onClick={handleUploadCertificate}
                      disabled={!certFile || uploadingCert}
                      className={GRID_BTN}
                    >
                      <Upload className="h-3.5 w-3.5" />
                      {uploadingCert ? "Uploading…" : "Upload"}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Section 3: Tax & Availability */}
            <div className="rounded-xl border border-border p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                <Receipt className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                Status &amp; TDS (Sec. 194H)
              </div>
              <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.LHeadStatus}
                    onChange={(e) => setForm((p) => ({ ...p, LHeadStatus: e.target.checked }))}
                    className="h-4 w-4 rounded border-input accent-primary"
                  />
                  <span>Active (offered on bookings)</span>
                </label>

                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.isTdsApplicable}
                    onChange={(e) => setForm((p) => ({ ...p, isTdsApplicable: e.target.checked }))}
                    className="h-4 w-4 rounded border-input accent-primary"
                  />
                  <span>TDS Applicable (Sec. 194H)</span>
                </label>

                {form.isTdsApplicable && (
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.tdsLimitApplicable}
                      onChange={(e) => setForm((p) => ({ ...p, tdsLimitApplicable: e.target.checked }))}
                      className="h-4 w-4 rounded border-input accent-primary"
                    />
                    <span>Apply Threshold Limit</span>
                  </label>
                )}
              </div>

              {form.isTdsApplicable && form.tdsLimitApplicable && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <GridFormField label="TDS Limit per Bill (₹)" hint="Blank = ₹30,000 standard">
                    <input
                      type="number"
                      min={0}
                      className={cn(GRID_INPUT, NUM)}
                      value={form.tdsSingleBillLimit}
                      onChange={(e) => setForm((p) => ({ ...p, tdsSingleBillLimit: e.target.value }))}
                      placeholder="30000"
                    />
                  </GridFormField>
                  <GridFormField label="TDS Limit per Year (₹)" hint="Blank = ₹1,00,000 standard">
                    <input
                      type="number"
                      min={0}
                      className={cn(GRID_INPUT, NUM)}
                      value={form.tdsYearlyLimit}
                      onChange={(e) => setForm((p) => ({ ...p, tdsYearlyLimit: e.target.value }))}
                      placeholder="100000"
                    />
                  </GridFormField>
                </div>
              )}
            </div>

            <DialogFooter>
              <button type="button" onClick={closeFormModal} className={GRID_BTN}>
                Cancel
              </button>
              <button type="submit" disabled={saving || !form.LHeadName.trim()} className={GRID_BTN_BRAND}>
                {saving ? "Saving…" : editingId != null ? "Save Changes" : "Create Broker"}
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Broker Details & Linked Deals Modal */}
      <Dialog open={!!viewRecord} onOpenChange={(o) => { if (!o) setViewRecord(null); }}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          {viewRecord && (
            <>
              <DialogHeader>
                <div className="flex flex-wrap items-center gap-3 pr-6">
                  <div className="h-11 w-11 rounded-xl bg-primary/10 text-primary flex items-center justify-center text-sm font-bold shrink-0">
                    {initialsOf(viewRecord.LHeadName)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <DialogTitle className="flex flex-wrap items-center gap-2">
                      <span className="truncate">{viewRecord.LHeadName}</span>
                      <GridToneMark
                        tone={viewRecord.LHeadStatus ? "done" : "draft"}
                        text={viewRecord.LHeadStatus ? "Active" : "Inactive"}
                      />
                    </DialogTitle>
                    <DialogDescription className="flex flex-wrap items-center gap-3 mt-1">
                      {viewRecord.LHeadPhone && (
                        <span className="inline-flex items-center gap-1 text-xs">
                          <Phone className="h-3 w-3" /> {viewRecord.LHeadPhone}
                        </span>
                      )}
                      {viewRecord.LHeadEmail && (
                        <span className="inline-flex items-center gap-1 text-xs">
                          <Mail className="h-3 w-3" /> {viewRecord.LHeadEmail}
                        </span>
                      )}
                    </DialogDescription>
                  </div>
                </div>
              </DialogHeader>

              {/* 3 Financial Summary Cards */}
              <div className="grid grid-cols-3 gap-2.5">
                <div className="rounded-xl border border-border bg-muted/20 p-3">
                  <div className="text-[11px] text-muted-foreground">Linked Deals</div>
                  <div className={cn("mt-1 text-lg font-bold text-foreground", NUM)}>
                    {viewSummary?.DealCount ?? brokerDeals.length}
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-muted/20 p-3">
                  <div className="text-[11px] text-muted-foreground">Commission Earned</div>
                  <div className={cn("mt-1 text-lg font-bold text-primary", NUM)}>
                    {fmtINR(viewSummary?.TotalCommission ?? 0)}
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-muted/20 p-3">
                  <div className="text-[11px] text-muted-foreground">Total Paid</div>
                  <div className={cn("mt-1 text-lg font-bold text-emerald-600 dark:text-emerald-400", NUM)}>
                    {fmtINR(viewSummary?.TotalPaid ?? 0)}
                  </div>
                </div>
              </div>

              {/* Profile & Compliance Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3.5 rounded-xl border border-border p-4 text-xs">
                <div>
                  <div className="text-muted-foreground">Contact Person</div>
                  <div className="mt-1 font-medium text-foreground">{viewRecord.LHeadContactPerson || "—"}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">RERA Number</div>
                  <div className={cn("mt-1 font-medium text-foreground", NUM)}>{viewRecord.LHeadRera || "—"}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">PAN</div>
                  <div className={cn("mt-1 font-medium text-foreground", NUM)}>
                    {panDisplay(viewRecord.LHeadPan) || "—"}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">GSTIN</div>
                  <div className={cn("mt-1 font-medium text-foreground", NUM)}>{viewRecord.LGST || "—"}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Payment Terms</div>
                  <div className="mt-1 font-medium text-foreground">{viewRecord.LHeadPaymentTerms || "—"}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">TDS (Sec. 194H)</div>
                  <div className="mt-1 font-medium text-foreground">
                    {viewRecord.isTdsApplicable ? "Applicable" : "No"}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">TDS Threshold</div>
                  <div className="mt-1 font-medium text-foreground">
                    {!viewRecord.isTdsApplicable
                      ? "—"
                      : viewRecord.tdsLimitApplicable
                        ? `₹${(viewRecord.tdsSingleBillLimit ?? 30000).toLocaleString("en-IN")}/bill · ₹${(viewRecord.tdsYearlyLimit ?? 100000).toLocaleString("en-IN")}/yr`
                        : "Every bill"}
                  </div>
                </div>
                <div className="col-span-2 sm:col-span-3">
                  <div className="text-muted-foreground">Address</div>
                  <div className="mt-1 font-medium text-foreground">{viewRecord.LHeadAddress || "—"}</div>
                </div>
                <div className="col-span-2 sm:col-span-3 flex items-center justify-between gap-2 pt-2 border-t border-border">
                  <span className="text-muted-foreground">RERA Certificate</span>
                  {viewRecord.LHeadCertificateFileName ? (
                    <AuthDownloadLink
                      url={`/api/account-head/${viewRecord.LHeadId}/certificate/file`}
                      filename={viewRecord.LHeadCertificateFileName}
                      label={`${viewRecord.LHeadCertificateFileName} (download)`}
                    />
                  ) : (
                    <span className="text-muted-foreground">Not uploaded</span>
                  )}
                </div>
              </div>

              {/* Linked Deals */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Linked Deals &amp; Commissions ({brokerDeals.length})
                  </div>
                  <Link
                    to="/crm/broker-payments"
                    className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                  >
                    Open Brokerage Payouts
                    <ExternalLink className="h-3 w-3" />
                  </Link>
                </div>

                {dealsLoading ? (
                  <p className="text-xs text-muted-foreground py-3">Loading deals…</p>
                ) : brokerDeals.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                    No bookings linked to this broker yet.
                  </div>
                ) : (
                  <div className="rounded-xl border border-border overflow-x-auto max-h-56 overflow-y-auto">
                    <table className="w-full text-xs">
                      <thead className="bg-muted/40 border-b border-border">
                        <tr>
                          <th className="px-3 py-2 text-left font-medium">Booking</th>
                          <th className="px-3 py-2 text-left font-medium">Customer / Unit</th>
                          <th className="px-3 py-2 text-right font-medium">Rate</th>
                          <th className="px-3 py-2 text-right font-medium">Commission</th>
                          <th className="px-3 py-2 text-right font-medium">Paid</th>
                          <th className="px-3 py-2 text-left font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {brokerDeals.map((d) => (
                          <tr key={d.Id} className="hover:bg-muted/20">
                            <td className={cn("px-3 py-2 font-semibold", NUM)}>{d.BookingNo}</td>
                            <td className="px-3 py-2">
                              <div className="font-medium">{d.ApplicantName || "—"}</div>
                              <div className="text-[11px] text-muted-foreground">
                                {[d.ProjectName, d.UnitNo].filter(Boolean).join(" · ") || "—"}
                              </div>
                            </td>
                            <td className={cn("px-3 py-2 text-right", NUM)}>
                              {d.RatePercent != null ? `${d.RatePercent}%` : "—"}
                            </td>
                            <td className={cn("px-3 py-2 text-right font-semibold", NUM)}>
                              {fmtINR(d.ComputedAmount)}
                            </td>
                            <td className={cn("px-3 py-2 text-right", NUM)}>{fmtINR(d.TotalPaid)}</td>
                            <td className="px-3 py-2">
                              <GridToneMark
                                tone={
                                  d.Status === "Paid" || d.Status === "Approved"
                                    ? "done"
                                    : d.Status === "Rejected"
                                      ? "stopped"
                                      : "draft"
                                }
                                text={d.Status}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <DialogFooter>
                <button type="button" onClick={() => setViewRecord(null)} className={GRID_BTN}>
                  Close
                </button>
                {brokerRights.canEdit && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = viewRecord;
                      setViewRecord(null);
                      openEditModal(target);
                    }}
                    className={GRID_BTN_BRAND}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit Broker
                  </button>
                )}
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default CrmBrokerMaster;
