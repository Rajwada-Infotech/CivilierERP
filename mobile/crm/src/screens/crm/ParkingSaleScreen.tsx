// Standalone Parking Sale / Parking-Only Application Wizard + Existing App/Booking Attach.
// Mirrors web src/pages/CRM/CrmParkingBooking.tsx cleanly across all 5 steps and Existing mode.
import { useEffect, useMemo, useRef, useState } from "react";
import { KeyboardScrollView } from "@/components/KeyboardAvoid";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Car, Check, Pencil, Plus, Trash2 } from "lucide-react-native";
import * as DocumentPicker from "expo-document-picker";
import { useAuth } from "@/auth/AuthContext";
import { fetchWithAuth } from "@/services/fetchWithAuth";
import { crmGet, crmSend, type Row } from "@/api/crmApi";
import { FormScaffold, FormSection, NumberField, RemarksField, TextField } from "@/components/form/Form";
import { DateField } from "@/components/form/DateField";
import { OptionPickerModal, PickerRow } from "@/components/OptionPicker";
import { toast } from "@/components/Toast";
import type { MainStackParamList } from "@/navigation/MainStack";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import { ActionKey, CRM, Empty, Kv, Pill, Section, joinDot, money, panDisplay, words } from "./ui";
import { BANK_FIELDS, CO_FIELDS, Chips, NotePrompt, PAY_MODES, type PayMode } from "./CrmForms";

type Nav = NativeStackNavigationProp<MainStackParamList>;

type StagedSlot = {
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
};

const STEPS = ["Slots & Plan", "Bank / KYC", "Co-Applicant", "Documents", "Pay & Submit"] as const;

const localDay = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const csvIds = (csv: unknown) => String(csv ?? "").split(",").filter(Boolean);

export function ParkingSaleScreen() {
  const b = useBrand();
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmParkingSale">>();
  const { canDoAction } = useAuth();

  const initialAppId = params?.applicationId;
  const [appId, setAppId] = useState<number | undefined>(initialAppId);
  const [appNo, setAppNo] = useState<string>("");
  const [hasWizardBooking, setHasWizardBooking] = useState(false);
  const allowed = canDoAction("crm-parking-booking", appId ? "edit" : "create");

  const [mode, setMode] = useState<"new" | "existing">("new");
  const [step, setStep] = useState(1);
  const [maxStepReached, setMaxStepReached] = useState(1);
  const [busy, setBusy] = useState(false);

  const scrollRef = useRef<{ scrollTo: (o: { y: number; animated?: boolean }) => void } | null>(null);
  const stripRef = useRef<{ scrollTo: (o: { x: number; animated?: boolean }) => void } | null>(null);
  useEffect(() => {
    stripRef.current?.scrollTo({ x: Math.max(0, (step - 2) * 110), animated: true });
  }, [step]);

  // ── Shared state for New Parking Application & Existing Application attach ────────────────────
  const [customerMode, setCustomerMode] = useState<"existing" | "walkin">("existing");
  const [customer, setCustomer] = useState<{ Id: number; Name: string; Mobile?: string; CustomerNo?: string } | null>(null);
  const [walkin, setWalkin] = useState({ ApplicantName: "", Mobile: "", Email: "" });
  const [custQuery, setCustQuery] = useState("");

  const [form, setForm] = useState({
    ApplicationId: "",
    ProjectId: "",
    BlockId: "",
    DateOfApply: localDay(),
    RateKey: "",
    ParkingMasterId: "",
    ParkingType: "",
    ParkingSlotId: "",
    RateOverride: "",
    PaymentPlanId: "",
    ViaBroker: false,
    BrokerId: "",
    BrokerageRatePercent: "",
    BrokeragePaymentPlan: "OneTime",
    TokenValue: "",
    PaymentMode: "",
    ChequeNo: "",
    ChequeDate: "",
    TransactionRef: "",
    Notes: "",
  });
  const patchForm = (p: Partial<typeof form>) => setForm((prev) => ({ ...prev, ...p }));

  const [stagedSlots, setStagedSlots] = useState<StagedSlot[]>([]);
  const [editingHoldKey, setEditingHoldKey] = useState<string | null>(null);
  const [editingHoldRate, setEditingHoldRate] = useState("");
  const [slotBusy, setSlotBusy] = useState(false);

  // Pickers
  type PickerKind = null | "app" | "customer" | "project" | "block" | "type" | "slot" | "plan" | "broker" | "coCustomer";
  const [pick, setPick] = useState<PickerKind>(null);

  // Step 2 Bank / KYC, Step 3 Co-applicant, Step 4 Documents, Step 5 Cancel modal
  const [bank, setBank] = useState<Row>({});
  const bankLoadedRef = useRef(false);
  const [co, setCo] = useState<Row | null>(null);
  const [docType, setDocType] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);

  // ── Queries ─────────────────────────────────────────────────────────────────────────────────
  const existingQ = useQuery({
    queryKey: ["crm-application", appId],
    enabled: allowed && !!appId,
    queryFn: () => crmGet<{ application: Row }>(`/api/crm/applications/${appId}`).then((d) => d.application),
  });
  const appsQ = useQuery({
    queryKey: ["crm-applications-dropdown"],
    enabled: allowed && mode === "existing" && !initialAppId,
    staleTime: 60_000,
    queryFn: () => crmGet<Row[]>("/api/crm/applications?includeConverted=1"),
  });
  const projectsQ = useQuery({
    queryKey: ["unit-projects"],
    enabled: allowed,
    staleTime: 5 * 60_000,
    queryFn: () => crmGet<Row[]>("/api/unit-master/projects"),
  });
  const blocksQ = useQuery({
    queryKey: ["block-master"],
    enabled: allowed,
    staleTime: 5 * 60_000,
    queryFn: () => crmGet<Row[]>("/api/block-master").catch(() => []),
  });
  const plansQ = useQuery({
    queryKey: ["crm-payment-plans"],
    enabled: allowed && mode === "new",
    staleTime: 5 * 60_000,
    queryFn: () => crmGet<Row[]>("/api/crm/payment-plans"),
  });
  const custQ = useQuery({
    queryKey: ["crm-customer-pick", custQuery],
    enabled: allowed && (pick === "customer" || pick === "coCustomer" || (!appId && mode === "new" && customerMode === "existing")),
    queryFn: () => crmGet<{ rows: Row[] }>(`/api/crm/customers?pageSize=30&page=1${custQuery ? `&search=${encodeURIComponent(custQuery)}` : ""}`),
  });
  const brokersQ = useQuery({
    queryKey: ["account-head-br"],
    enabled: allowed && mode === "new" && form.ViaBroker,
    staleTime: 5 * 60_000,
    queryFn: () => crmGet<Row[]>("/api/account-head?type=BR"),
  });
  const tiersQ = useQuery({
    queryKey: ["crm-brokerage-rate-tiers"],
    enabled: allowed && mode === "new" && form.ViaBroker,
    staleTime: 5 * 60_000,
    queryFn: () => crmGet<Row[]>("/api/crm/brokerage-rate-tiers"),
  });

  // Live application-stage resources once draft app exists
  const detailParkingQ = useQuery({
    queryKey: ["crm-app-parking", appId],
    enabled: allowed && mode === "new" && !!appId,
    queryFn: () => crmGet<Row[]>(`/api/crm/parking/application/${appId}`),
  });
  const bankQ = useQuery({
    queryKey: ["crm-app-bank", appId],
    enabled: allowed && mode === "new" && !!appId,
    queryFn: () => crmGet<Row>(`/api/crm/customer-bank-details/application/${appId}`),
  });
  const coQ = useQuery({
    queryKey: ["crm-app-co-applicants", appId],
    enabled: allowed && mode === "new" && !!appId,
    queryFn: () => crmGet<Row[]>(`/api/crm/co-applicants/application/${appId}`),
  });
  const docsQ = useQuery({
    queryKey: ["crm-app-documents", appId],
    enabled: allowed && mode === "new" && !!appId,
    queryFn: () => crmGet<{ documents: Row[]; standardTypes: string[] }>(`/api/crm/booking-documents/application/${appId}`),
  });

  // Populate form when resuming an existing parking application
  const loadedAppRef = useRef(false);
  useEffect(() => {
    const a = existingQ.data;
    if (!a || loadedAppRef.current) return;
    loadedAppRef.current = true;
    const resumeStep = Math.min(5, Math.max(1, Number(a.CurrentStep) || 1));
    const target = params?.step && params.step >= 1 ? Math.min(5, Math.trunc(params.step)) : resumeStep;
    setAppNo(a.ApplicationNo || `APP #${a.Id}`);
    setHasWizardBooking(!!a.BookingId);
    setStep(target);
    setMaxStepReached(Math.max(resumeStep, target));
    if (a.CustomerId) {
      setCustomerMode("existing");
      setCustomer({ Id: Number(a.CustomerId), Name: a.ApplicantName || a.CustomerName || "Customer", Mobile: a.Mobile, CustomerNo: a.CustomerNo });
    } else {
      setCustomerMode("walkin");
      setWalkin({ ApplicantName: a.ApplicantName || "", Mobile: a.Mobile || "", Email: a.Email || "" });
    }
    patchForm({
      ProjectId: a.ProjectId != null ? String(a.ProjectId) : "",
      DateOfApply: a.DateOfApply ? String(a.DateOfApply).slice(0, 10) : localDay(),
      PaymentPlanId: a.PaymentPlanId != null ? String(a.PaymentPlanId) : "",
      ViaBroker: a.BrokerId != null,
      BrokerId: a.BrokerId != null ? String(a.BrokerId) : "",
      BrokerageRatePercent: a.BrokerageRatePercent != null ? String(a.BrokerageRatePercent) : "",
      BrokeragePaymentPlan: a.BrokeragePaymentPlan || "OneTime",
      TokenValue: a.TokenValue != null ? String(a.TokenValue) : a.BookingAmount != null ? String(a.BookingAmount) : "",
      PaymentMode: a.PaymentMode || "",
      Notes: a.Notes || "",
    });
  }, [existingQ.data, params?.step]);

  useEffect(() => {
    const bd = bankQ.data;
    if (!bd || bankLoadedRef.current) return;
    bankLoadedRef.current = true;
    setBank(bd);
    patchForm({
      ChequeNo: bd.ChequeNo || "",
      ChequeDate: bd.ChequeDate ? String(bd.ChequeDate).slice(0, 10) : "",
      TransactionRef: bd.TransactionRef || "",
    });
  }, [bankQ.data]);

  // Derived project/rate data shared between New and Existing modes
  const eligibleExistingApps = useMemo(
    () => (appsQ.data ?? []).filter((a) => !a.IsPlotSale && !["Cancelled", "Rejected", "Expired", "Converted"].includes(String(a.Status || ""))),
    [appsQ.data],
  );
  const selectedExistingApp = mode === "existing" ? eligibleExistingApps.find((a) => String(a.Id) === form.ApplicationId) : undefined;
  const activeProjectId: number | null =
    mode === "new"
      ? (form.ProjectId ? Number(form.ProjectId) : null)
      : (selectedExistingApp?.ProjectId != null ? Number(selectedExistingApp.ProjectId) : null);

  const ratesQ = useQuery({
    queryKey: ["crm-parking-available", activeProjectId, form.BlockId, mode === "new" ? appId ?? null : null],
    enabled: allowed && activeProjectId != null,
    queryFn: () => {
      const q = new URLSearchParams({ projectId: String(activeProjectId) });
      if (form.BlockId) q.set("blockId", form.BlockId);
      if (mode === "new" && appId != null) q.set("applicationId", String(appId));
      return crmGet<Row[] | { rates: Row[] }>(`/api/crm/parking/available?${q.toString()}`).then((d) => (Array.isArray(d) ? d : d.rates ?? []));
    },
  });

  const stagedSlotIds = useMemo(() => new Set(stagedSlots.map((s) => s.ParkingSlotId)), [stagedSlots]);
  const selectableRates = useMemo<(Row & { rateKey: string; AvailableSlots: Row[] })[]>(
    () =>
      (ratesQ.data ?? []).map((r): Row & { rateKey: string; AvailableSlots: Row[] } => {
        const freeSlots = (r.AvailableSlots || []).filter((s: Row) => !stagedSlotIds.has(Number(s.Id)));
        return {
          ...r,
          rateKey: r.ParkingMasterId != null ? `pm:${r.ParkingMasterId}` : `type:${r.ParkingType}`,
          AvailableSlots: freeSlots,
        };
      }),
    [ratesQ.data, stagedSlotIds],
  );
  const selectedRate = selectableRates.find((r) => r.rateKey === form.RateKey);

  const blocksForProject = useMemo(
    () => (blocksQ.data ?? []).filter((x) => activeProjectId != null && String(x.ProjectId) === String(activeProjectId)),
    [blocksQ.data, activeProjectId],
  );

  const activePaymentPlans = useMemo(() => {
    const all = (plansQ.data ?? []).filter((p) => p.IsActive);
    if (!activeProjectId) return all;
    const tagged = all.filter((p) => csvIds(p.ProjectIds).includes(String(activeProjectId)));
    return tagged.length ? tagged : all;
  }, [plansQ.data, activeProjectId]);
  const selectedPlanObj = activePaymentPlans.find((p) => String(p.Id) === form.PaymentPlanId);
  const selectedPlanBookingAmount = Number(selectedPlanObj?.BookingAmount || 0);

  const detailParking = detailParkingQ.data ?? [];
  const activeParkingBases = useMemo(() => {
    if (appId != null) return detailParking.map((pk) => (Number(pk.RateSnapshot) || 0) * (Number(pk.Quantity) || 1));
    return stagedSlots.map((s) => Math.max(0, Number(s.Rate) || 0));
  }, [appId, detailParking, stagedSlots]);
  const activeParkingSlotIds = useMemo(
    () => (appId != null ? detailParking : stagedSlots).map((s) => Number(s.ParkingSlotId)).filter((n) => n > 0),
    [appId, detailParking, stagedSlots],
  );

  const quoteQ = useQuery({
    queryKey: [
      "crm-parking-price-quote",
      activeParkingBases.join(","),
      activeParkingSlotIds.join(","),
      form.PaymentPlanId,
      form.TokenValue,
      customer?.Id ?? null,
    ],
    enabled: allowed && mode === "new" && activeParkingBases.length > 0,
    placeholderData: (prev) => prev,
    staleTime: 30_000,
    queryFn: () =>
      crmSend<Row>("/api/crm/applications/price-quote", "POST", {
        unitIds: [],
        plotIds: [],
        isParkingOnly: true,
        parkingBases: activeParkingBases,
        parkingSlotIds: activeParkingSlotIds,
        extraAmounts: [],
        paymentPlanId: form.PaymentPlanId || null,
        bookingAmount: form.TokenValue || null,
        customerId: customerMode === "existing" ? customer?.Id ?? null : null,
      }),
  });
  const lastQuoteRef = useRef<Row | undefined>(undefined);
  if (quoteQ.data) lastQuoteRef.current = quoteQ.data;
  const quote = activeParkingBases.length > 0 ? (quoteQ.data ?? lastQuoteRef.current) : undefined;

  const selectedProjectObj = (projectsQ.data ?? []).find((p) => String(p.Id) === String(activeProjectId));
  const selectedProjectName = selectedProjectObj?.Name ?? selectedProjectObj?.ProjectName ?? selectedExistingApp?.ProjectMasterName ?? "";

  const invalidateParking = () => {
    ["crm", "crm-parking-available", "crm-app-parking", "crm-application", "crm-dashboard"].forEach((k) =>
      qc.invalidateQueries({ queryKey: [k] }),
    );
  };

  // ── Slot staging / holding helpers (Step 1) ─────────────────────────────────────────────────
  const validateSlotSelection = () => {
    if (!selectedRate) return { ok: false as const, msg: "Select a parking type" };
    const slotObj = (selectedRate.AvailableSlots ?? []).find((s: Row) => String(s.Id) === form.ParkingSlotId);
    if (!slotObj) return { ok: false as const, msg: "Select a slot" };
    const rateStr = form.RateOverride !== "" ? form.RateOverride : selectedRate.Charge != null ? String(selectedRate.Charge) : "";
    const numRate = Number(rateStr);
    if (selectedRate.NeedsRate && (!Number.isFinite(numRate) || numRate <= 0)) {
      return { ok: false as const, msg: "Enter a positive rate for this parking type" };
    }
    if (rateStr !== "" && (!Number.isFinite(numRate) || numRate <= 0)) {
      return { ok: false as const, msg: "Rate must be a positive amount" };
    }
    return { ok: true as const, slotObj, rateStr, numRate };
  };

  const buildStaged = (slotObj: Row, rateStr: string): StagedSlot => ({
    key: `${selectedRate!.rateKey}-${slotObj.Id}`,
    ParkingMasterId: selectedRate!.ParkingMasterId ?? null,
    ParkingType: selectedRate!.ParkingType,
    BlockName: selectedRate!.BlockName ?? null,
    ParkingSlotId: Number(slotObj.Id),
    SlotNo: String(slotObj.SlotNo),
    MasterRate: selectedRate!.Charge != null ? Number(selectedRate!.Charge) : null,
    GstRate: Number(selectedRate!.GstRate ?? 0),
    Rate: rateStr || String(selectedRate!.Charge || 0),
    NeedsRate: !!selectedRate!.NeedsRate,
    EditingRate: false,
  });

  const addSelectedSlot = async () => {
    const v = validateSlotSelection();
    if (!v.ok) {
      toast.error(v.msg);
      return;
    }
    if (appId == null) {
      setStagedSlots((prev) => [...prev, buildStaged(v.slotObj, v.rateStr)]);
      patchForm({ ParkingSlotId: "" });
      return;
    }
    setSlotBusy(true);
    try {
      const body: Record<string, any> = {
        ApplicationId: appId,
        ParkingSlotId: Number(v.slotObj.Id),
        Quantity: 1,
      };
      if (selectedRate!.NeedsRate) {
        body.ParkingType = selectedRate!.ParkingType;
        body.RateOverride = v.numRate;
      } else {
        body.ParkingMasterId = selectedRate!.ParkingMasterId;
        if (v.rateStr !== "" && v.numRate !== Number(selectedRate!.Charge)) body.RateOverride = v.numRate;
      }
      await crmSend("/api/crm/parking/standalone", "POST", body);
      toast.success(`Slot ${v.slotObj.SlotNo} held`);
      patchForm({ ParkingSlotId: "" });
      invalidateParking();
    } catch (e) {
      toast.error((e as Error).message || "Couldn't add parking slot");
    } finally {
      setSlotBusy(false);
    }
  };

  const removeHeldSlot = async (pk: Row) => {
    if (hasWizardBooking && detailParking.length <= 1) {
      toast.error("A parking-only booking must keep at least one parking slot");
      return;
    }
    setSlotBusy(true);
    try {
      const endpoint =
        pk.Kind === "Hold"
          ? `/api/crm/parking/hold/${pk.Id}`
          : `/api/crm/parking/${pk.Id}?reason=${encodeURIComponent("Removed in application wizard")}`;
      await crmSend(endpoint, "DELETE");
      toast.success("Slot removed");
      invalidateParking();
    } catch (e) {
      toast.error((e as Error).message || "Couldn't remove slot");
    } finally {
      setSlotBusy(false);
    }
  };

  const saveHeldSlotRate = async (pk: Row, nextRateStr: string) => {
    const rateNum = nextRateStr.trim() === "" ? null : Number(nextRateStr);
    if (rateNum !== null && (!Number.isFinite(rateNum) || rateNum <= 0)) {
      toast.error("Enter a positive rate");
      return;
    }
    if (pk.Kind !== "Hold" && rateNum === null) {
      toast.error("Enter a positive rate");
      return;
    }
    setSlotBusy(true);
    try {
      const endpoint = pk.Kind === "Hold" ? `/api/crm/parking/hold/${pk.Id}` : `/api/crm/parking/${pk.Id}`;
      const body = pk.Kind === "Hold" ? { RateOverride: rateNum } : { Quantity: Number(pk.Quantity) || 1, RateOverride: rateNum };
      await crmSend(endpoint, "PUT", body);
      toast.success("Slot rate updated");
      setEditingHoldKey(null);
      setEditingHoldRate("");
      invalidateParking();
    } catch (e) {
      toast.error((e as Error).message || "Couldn't update slot rate");
    } finally {
      setSlotBusy(false);
    }
  };

  // ── Wizard Step transitions ─────────────────────────────────────────────────────────────────
  const goStep = (n: number, targetId = appId) => {
    setStep(n);
    setMaxStepReached((m) => Math.max(m, n));
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    if (targetId) crmSend(`/api/crm/applications/${targetId}`, "PUT", { CurrentStep: n }).catch(() => null);
  };

  const handleStep1Next = async () => {
    if (customerMode === "existing" && !customer) return toast.error("Select a customer");
    if (customerMode === "walkin" && !walkin.ApplicantName.trim()) return toast.error("Enter customer name");
    if (!form.ProjectId) return toast.error("Select a project");
    if (form.ViaBroker && !form.BrokerId) return toast.error("Select a broker or switch Via Broker to No");

    // If user selected Type + Slot + valid Rate on mobile and hit Next before tapping "+ Add slot", include it automatically.
    let slotsToHold = stagedSlots;
    if (appId == null && slotsToHold.length === 0 && selectedRate && form.ParkingSlotId) {
      const v = validateSlotSelection();
      if (!v.ok) return toast.error(v.msg);
      const item = buildStaged(v.slotObj, v.rateStr);
      slotsToHold = [item];
      setStagedSlots(slotsToHold);
      patchForm({ ParkingSlotId: "" });
    }

    if (appId == null) {
      if (slotsToHold.length === 0) return toast.error("Add at least one parking slot");
      const bad = slotsToHold.find((s) => !(Number(s.Rate) > 0));
      if (bad) return toast.error(`Enter a positive rate for slot ${bad.SlotNo}`);
    } else if (detailParking.length === 0) {
      return toast.error("Add at least one parking slot");
    }

    setBusy(true);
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

      if (appId != null) {
        await crmSend(`/api/crm/applications/${appId}`, "PUT", step1Fields);
        goStep(2, appId);
        return;
      }

      if (customerMode === "existing" && customer) {
        step1Fields.CustomerId = customer.Id;
      } else {
        step1Fields.ApplicantName = walkin.ApplicantName.trim();
        if (walkin.Mobile.trim()) step1Fields.Mobile = walkin.Mobile.trim();
        if (walkin.Email.trim()) step1Fields.Email = walkin.Email.trim();
      }

      const d = await crmSend<Row>("/api/crm/applications", "POST", step1Fields);
      const newAppId = Number(d.id ?? d.Id);
      const newAppNo = d.ApplicationNo || `APP #${newAppId}`;

      for (const s of slotsToHold) {
        const holdBody: Record<string, any> = {
          ApplicationId: newAppId,
          ParkingSlotId: s.ParkingSlotId,
          Quantity: 1,
        };
        if (s.NeedsRate) {
          holdBody.ParkingType = s.ParkingType;
          holdBody.RateOverride = Number(s.Rate);
        } else {
          holdBody.ParkingMasterId = s.ParkingMasterId;
          if (s.MasterRate == null || Number(s.Rate) !== Number(s.MasterRate)) holdBody.RateOverride = Number(s.Rate);
        }
        try {
          await crmSend("/api/crm/parking/standalone", "POST", holdBody);
        } catch (he) {
          setAppId(newAppId);
          setAppNo(newAppNo);
          invalidateParking();
          throw new Error((he as Error).message || `Couldn't hold slot ${s.SlotNo}`);
        }
      }

      setAppId(newAppId);
      setAppNo(newAppNo);
      setStagedSlots([]);
      nav.setParams({ applicationId: newAppId });
      toast.success(`Application ${newAppNo} started with ${slotsToHold.length} slot${slotsToHold.length === 1 ? "" : "s"}`);
      invalidateParking();
      goStep(2, newAppId);
    } catch (e) {
      toast.error((e as Error).message || "Couldn't save Step 1");
    } finally {
      setBusy(false);
    }
  };

  const handleBankNext = async () => {
    if (!appId) return;
    setBusy(true);
    try {
      await crmSend(
        `/api/crm/customer-bank-details/application/${appId}`,
        "PUT",
        Object.fromEntries(BANK_FIELDS.map(([k]) => [k, bank[k] == null ? "" : String(bank[k])])),
      );
      goStep(3, appId);
    } catch (e) {
      toast.error((e as Error).message || "Couldn't save bank / KYC details");
    } finally {
      setBusy(false);
    }
  };

  const saveCoApplicant = async () => {
    if (!co || !appId) return;
    if (!String(co.Name ?? "").trim()) return toast.error("Enter the name");
    const isNew = co.Id === "new";
    const { Id, ...body } = co;
    setSlotBusy(true);
    try {
      await crmSend(isNew ? `/api/crm/co-applicants/application/${appId}` : `/api/crm/co-applicants/${Id}`, isNew ? "POST" : "PUT", body);
      toast.success(isNew ? "Co-applicant added" : "Co-applicant updated");
      setCo(null);
      qc.invalidateQueries({ queryKey: ["crm-app-co-applicants"] });
    } catch (e) {
      toast.error((e as Error).message || "Couldn't save co-applicant");
    } finally {
      setSlotBusy(false);
    }
  };

  const uploadDocs = async () => {
    if (!appId) return;
    if (!docType) return toast.error("Select a document type before uploading");
    const picked = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (picked.canceled || !picked.assets?.length) return;
    const fd = new FormData();
    fd.append("DocumentType", docType);
    for (const a of picked.assets) {
      if (a.file) fd.append("files", a.file);
      else fd.append("files", { uri: a.uri, name: a.name, type: a.mimeType || "application/octet-stream" } as any);
    }
    setSlotBusy(true);
    try {
      const res = await fetchWithAuth(`/api/crm/booking-documents/application/${appId}/upload`, { method: "POST", body: fd });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d?.error || "Upload failed");
      toast.success(`${d?.count ?? picked.assets.length} file(s) uploaded`);
      setDocType(null);
      qc.invalidateQueries({ queryKey: ["crm-app-documents"] });
    } catch (e) {
      toast.error((e as Error).message || "Upload failed");
    } finally {
      setSlotBusy(false);
    }
  };

  const handleFinalSubmit = async () => {
    if (!appId) return;
    if (detailParking.length === 0) {
      toast.error("Select at least one parking slot in Step 1 first");
      setStep(1);
      return;
    }
    setBusy(true);
    try {
      const tokenAmt =
        form.TokenValue !== "" ? Number(form.TokenValue) : selectedPlanBookingAmount > 0 ? selectedPlanBookingAmount : 0;

      await crmSend(`/api/crm/applications/${appId}`, "PUT", {
        Notes: form.Notes.trim() || null,
        TokenType: "Amount",
        TokenValue: form.TokenValue !== "" ? Number(form.TokenValue) : selectedPlanBookingAmount > 0 ? selectedPlanBookingAmount : null,
        BookingAmount: Number.isFinite(tokenAmt) && tokenAmt >= 0 ? tokenAmt : 0,
        PaymentMode: form.PaymentMode || null,
      });

      if (form.PaymentMode && form.PaymentMode !== "Cash" && (form.ChequeNo || form.ChequeDate || form.TransactionRef)) {
        await crmSend(`/api/crm/customer-bank-details/application/${appId}`, "PUT", {
          ChequeNo: form.PaymentMode === "Cheque" ? form.ChequeNo || null : null,
          ChequeDate: form.PaymentMode === "Cheque" && form.ChequeDate ? form.ChequeDate : null,
          TransactionRef: form.PaymentMode !== "Cheque" ? form.TransactionRef || null : null,
        }).catch(() => null);
      }

      const sub = await crmSend<Row>(`/api/crm/applications/${appId}/submit`, "PUT");
      const isEditSync = hasWizardBooking || !!sub?.booking?.alreadyExists;
      const bookingNo = sub?.bookingNo ?? sub?.booking?.BookingNo;
      const displayNo = appNo || existingQ.data?.ApplicationNo || `APP #${appId}`;

      invalidateParking();
      if (sub?.bookingId || bookingNo) {
        toast.success(isEditSync ? `${displayNo} edits synced to ${bookingNo || "booking"}` : `${displayNo} → Booking ${bookingNo || ""} created`);
      } else if (sub?.bookingError) {
        toast.error(`${displayNo} submitted, but booking creation failed: ${sub.bookingError}`);
      } else {
        toast.success(`${displayNo} submitted`);
      }
      nav.goBack();
    } catch (e) {
      toast.error((e as Error).message || "Couldn't submit parking application");
    } finally {
      setBusy(false);
    }
  };

  // ── Existing Application / Booking attach mode ──────────────────────────────────────────────
  const handleAttachToExisting = async () => {
    if (!form.ApplicationId) return toast.error("Select the customer's application");
    if (!selectedRate) return toast.error("Select a parking type");
    if (!form.ParkingSlotId) return toast.error("Select a slot");
    if (form.RateOverride !== "" && (!Number.isFinite(Number(form.RateOverride)) || Number(form.RateOverride) <= 0)) {
      return toast.error("Rate override must be a positive amount");
    }
    if (selectedRate.NeedsRate && form.RateOverride === "") {
      return toast.error("Enter a positive rate for this unrated parking type");
    }

    setBusy(true);
    try {
      const payload = {
        ...(selectedRate.ParkingMasterId != null ? { ParkingMasterId: Number(selectedRate.ParkingMasterId) } : { ParkingType: selectedRate.ParkingType }),
        ParkingSlotId: parseInt(form.ParkingSlotId, 10),
        Quantity: 1,
        Notes: form.Notes.trim() || null,
        ...(form.RateOverride !== "" ? { RateOverride: Number(form.RateOverride) } : {}),
      };
      if (selectedExistingApp?.BookingId) {
        const d = await crmSend<Row>(`/api/crm/parking/${selectedExistingApp.BookingId}`, "POST", payload);
        toast.success(d?.pending ? `Amendment requested for ${selectedExistingApp.BookingNo}` : `Parking added to booking ${selectedExistingApp.BookingNo}`);
      } else {
        await crmSend<Row>("/api/crm/parking/standalone", "POST", {
          ...payload,
          ApplicationId: form.ApplicationId,
          Immediate: false,
        });
        toast.success(`Parking slot held on ${selectedExistingApp?.ApplicationNo} — converts automatically when booked`);
      }
      invalidateParking();
      nav.goBack();
    } catch (e) {
      toast.error((e as Error).message || "Couldn't attach parking slot");
    } finally {
      setBusy(false);
    }
  };

  // ── Footer submit wiring ────────────────────────────────────────────────────────────────────
  const onFormSubmit = () => {
    if (mode === "existing") return handleAttachToExisting();
    if (step === 1) return handleStep1Next();
    if (step === 2) return handleBankNext();
    if (step === 3) {
      if (co) return toast.error("Save or cancel the co-applicant first");
      return goStep(4);
    }
    if (step === 4) return goStep(5);
    return handleFinalSubmit();
  };

  const submitLabel =
    mode === "existing"
      ? busy
        ? "Attaching…"
        : selectedExistingApp?.BookingId
          ? "Add to Booking"
          : "Hold Slot on App"
      : step < 5
        ? busy
          ? "Saving…"
          : "Next"
        : busy
          ? "Submitting…"
          : hasWizardBooking
            ? "Submit Edits"
            : "Submit Application";

  const onFormCancel = () => {
    if (mode === "new" && step > 1) return goStep(step - 1);
    nav.goBack();
  };

  const existingDisabled =
    mode === "existing" &&
    (!form.ApplicationId ||
      !selectedRate ||
      !form.ParkingSlotId ||
      (!!selectedRate.NeedsRate && !(Number(form.RateOverride) > 0)));

  if (!allowed) {
    return (
      <View style={{ flex: 1, padding: 16 }}>
        <Empty text="You don't have permission for parking sales & allotments." />
      </View>
    );
  }
  if (appId && existingQ.isLoading) {
    return (
      <View style={{ flex: 1, justifyContent: "center" }}>
        <ActivityIndicator color={colors.mutedForeground} />
      </View>
    );
  }

  // ── Header banner + step pills ──────────────────────────────────────────────────────────────
  const head = (
    <View style={{ borderBottomWidth: 1, borderBottomColor: b.border }}>
      {!initialAppId && !appId ? (
        <View style={{ paddingHorizontal: 16, paddingTop: 12 }}>
          <Chips
            label="Parking Workflow"
            options={["new", "existing"] as const}
            value={mode}
            labelOf={(v) => (v === "new" ? "New Parking Application" : "Existing App / Booking")}
            onChange={(m) => {
              setMode(m);
              patchForm({ BlockId: "", RateKey: "", ParkingMasterId: "", ParkingType: "", ParkingSlotId: "", RateOverride: "" });
            }}
          />
        </View>
      ) : null}

      {mode === "new" ? (
        <>
          {appId && existingQ.data ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingTop: 10 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ fontSize: 15, fontFamily: fonts.heading.bold, color: b.textPrimary }}>
                  {customer?.Name || walkin.ApplicantName || existingQ.data.ApplicantName}
                </Text>
                <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary, marginTop: 2 }}>
                  {joinDot(appNo || existingQ.data.ApplicationNo, selectedProjectName)}
                </Text>
              </View>
              <View style={{ alignItems: "flex-end" }}>
                {Number(quote?.grandTotal) > 0 ? (
                  <Text style={{ fontSize: 15, fontFamily: fonts.heading.bold, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>{money(quote?.grandTotal)}</Text>
                ) : null}
                {existingQ.data.Status ? (
                  <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: CRM }}>{existingQ.data.Status}</Text>
                ) : null}
              </View>
            </View>
          ) : null}

          <KeyboardScrollView ref={stripRef as never} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingHorizontal: 16, paddingTop: 10 }}>
            {STEPS.map((lbl, i) => {
              const n = i + 1;
              const on = n === step;
              const done = !!appId && n < maxStepReached && !on;
              const reachable = n === 1 || !!appId;
              return (
                <Pressable
                  key={lbl}
                  disabled={!reachable}
                  onPress={() => goStep(n)}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    borderRadius: 999,
                    borderWidth: 1,
                    borderColor: on || done ? CRM : b.border,
                    backgroundColor: on ? CRM : done ? `${CRM}1a` : "transparent",
                    opacity: reachable ? 1 : 0.45,
                  }}
                >
                  <View
                    style={{
                      width: 18,
                      height: 18,
                      borderRadius: 9,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: on ? "#ffffff33" : done ? CRM : b.border,
                    }}
                  >
                    {done ? (
                      <Check size={11} color="#fff" />
                    ) : (
                      <Text style={{ fontSize: 10.5, fontFamily: fonts.heading.bold, color: on ? "#fff" : b.textSecondary }}>{n}</Text>
                    )}
                  </View>
                  <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: on ? "#fff" : b.textPrimary }}>{lbl}</Text>
                </Pressable>
              );
            })}
          </KeyboardScrollView>

          <View style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 10, gap: 6 }}>
            <View style={{ height: 4, borderRadius: 2, backgroundColor: b.border, overflow: "hidden" }}>
              <View style={{ width: `${(step / STEPS.length) * 100}%`, height: 4, backgroundColor: CRM }} />
            </View>
            <Text style={{ fontSize: 11.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>{`Step ${step} of ${STEPS.length} · ${STEPS[step - 1]}`}</Text>
          </View>
        </>
      ) : null}
    </View>
  );

  // ── Option arrays for pickers ───────────────────────────────────────────────────────────────
  const appOptions = eligibleExistingApps.map((a) => ({
    key: String(a.Id),
    label: joinDot(a.ApplicantName || "—", a.ApplicationNo),
    sublabel: joinDot(a.BookingNo ? `Booked ${a.BookingNo}` : "Open Application", a.ProjectMasterName),
  }));
  const customerOptions = (custQ.data?.rows ?? []).map((c) => ({
    key: String(c.Id),
    label: c.CustomerName,
    sublabel: joinDot(c.CustomerNo, c.Mobile),
  }));
  const coCustomerOptions = (custQ.data?.rows ?? [])
    .filter((c) => c.Id !== customer?.Id)
    .map((c) => ({
      key: String(c.Id),
      label: c.CustomerName,
      sublabel: joinDot(c.CustomerNo, c.Mobile),
    }));
  const projectOptions = (projectsQ.data ?? []).map((p) => ({
    key: String(p.Id),
    label: p.Name ?? p.ProjectName,
  }));
  const blockOptions = [
    { key: "", label: "Any block" },
    ...blocksForProject.map((bl) => ({ key: String(bl.Id), label: bl.Name || bl.BlockName || `Block #${bl.Id}` })),
  ];
  const rateOptions = selectableRates.map((r) => ({
    key: r.rateKey,
    label: `${r.ParkingType}${!form.BlockId && r.BlockName ? ` (${r.BlockName})` : ""}`,
    disabled: r.AvailableSlots.length === 0,
    sublabel: joinDot(
      r.NeedsRate ? "Unrated (enter price)" : `${money(r.Charge)} + ${r.GstRate}% GST`,
      r.AvailableSlots.length ? `${r.AvailableSlots.length} free` : "full",
    ),
  }));
  const slotOptions = (selectedRate?.AvailableSlots ?? []).map((s: Row) => ({
    key: String(s.Id),
    label: `Slot ${s.SlotNo}`,
  }));
  const planOptions = [
    { key: "", label: "Default (Booking + Balance)" },
    ...activePaymentPlans.map((p) => ({ key: String(p.Id), label: p.PlanName ?? p.Name })),
  ];
  const brokerOptions = (brokersQ.data ?? []).map((br) => ({
    key: String(br.LHeadId),
    label: br.LHeadName,
    sublabel: br.LHeadPhone ?? undefined,
  }));

  const pickerOptions =
    pick === "app"
      ? appOptions
      : pick === "customer"
        ? customerOptions
        : pick === "coCustomer"
          ? coCustomerOptions
          : pick === "project"
            ? projectOptions
            : pick === "block"
              ? blockOptions
              : pick === "type"
                ? rateOptions
                : pick === "slot"
                  ? slotOptions
                  : pick === "plan"
                    ? planOptions
                    : pick === "broker"
                      ? brokerOptions
                      : [];

  const pickerTitle =
    pick === "app"
      ? "Customer's application"
      : pick === "customer"
        ? "Customer"
        : pick === "coCustomer"
          ? "Existing customer"
          : pick === "project"
            ? "Project"
            : pick === "block"
              ? "Block / Tower"
              : pick === "type"
                ? "Parking type"
                : pick === "slot"
                  ? "Parking slot"
                  : pick === "plan"
                    ? "Payment Plan"
                    : pick === "broker"
                      ? "Broker"
                      : "";

  const handlePickerSelect = (k: string | null) => {
    const kind = pick;
    setPick(null);
    if (kind === "app") {
      patchForm({ ApplicationId: k ?? "", BlockId: "", RateKey: "", ParkingMasterId: "", ParkingType: "", ParkingSlotId: "", RateOverride: "" });
    } else if (kind === "customer") {
      const c = (custQ.data?.rows ?? []).find((x) => String(x.Id) === k);
      setCustomer(c ? { Id: Number(c.Id), Name: c.CustomerName, Mobile: c.Mobile, CustomerNo: c.CustomerNo } : null);
    } else if (kind === "project") {
      if ((k ?? "") !== form.ProjectId) {
        setStagedSlots([]);
        patchForm({ ProjectId: k ?? "", BlockId: "", RateKey: "", ParkingMasterId: "", ParkingType: "", ParkingSlotId: "", RateOverride: "", PaymentPlanId: "" });
      }
    } else if (kind === "block") {
      patchForm({ BlockId: k ?? "", RateKey: "", ParkingMasterId: "", ParkingType: "", ParkingSlotId: "", RateOverride: "" });
    } else if (kind === "type") {
      const r = selectableRates.find((x) => x.rateKey === k);
      if (!r || !r.AvailableSlots?.length) return;
      patchForm({
        RateKey: r.rateKey,
        ParkingMasterId: r.ParkingMasterId != null ? String(r.ParkingMasterId) : "",
        ParkingType: r.ParkingType || "",
        ParkingSlotId: "",
        RateOverride: r.Charge != null ? String(r.Charge) : "",
      });
    } else if (kind === "slot") {
      patchForm({ ParkingSlotId: k ?? "" });
    } else if (kind === "plan") {
      const pObj = activePaymentPlans.find((p) => String(p.Id) === (k ?? ""));
      patchForm({
        PaymentPlanId: k ?? "",
        ...(pObj?.BookingAmount != null ? { TokenValue: String(pObj.BookingAmount) } : {}),
      });
    } else if (kind === "broker") {
      patchForm({ BrokerId: k ?? "" });
    } else if (kind === "coCustomer") {
      const c = (custQ.data?.rows ?? []).find((x) => String(x.Id) === k);
      const t = (v: unknown) => (v == null ? "" : String(v));
      setCo((x) =>
        !c
          ? { ...x, CustomerId: null }
          : {
              ...x,
              CustomerId: c.Id,
              Name: t(c.CustomerName),
              Mobile: t(c.Mobile),
              Email: t(c.Email),
              PanNo: t(c.PanNo),
              AadhaarNo: t(c.AadhaarNo),
              Occupation: t(c.Occupation) || x?.Occupation,
              DateOfBirth: c.DateOfBirth ? String(c.DateOfBirth).slice(0, 10) : x?.DateOfBirth,
              Address: t(c.CurrentAddress || c.PermanentAddress) || x?.Address,
              City: t(c.CurrentCity || c.PermanentCity) || x?.City,
              State: t(c.CurrentState || c.PermanentState) || x?.State,
              Pincode: t(c.CurrentPincode || c.PermanentPincode) || x?.Pincode,
            },
      );
    }
  };

  // Shared slot picker UI for Step 1 and Existing mode
  const renderSlotAdder = (isExistingAttach: boolean) => {
    if (activeProjectId == null) return null;
    if (ratesQ.isError) {
      return <Text style={{ fontSize: 12, color: colors.destructive, marginBottom: 10 }}>{(ratesQ.error as Error).message}</Text>;
    }
    if (ratesQ.isLoading) {
      return <Text style={{ fontSize: 12, color: b.textSecondary, marginBottom: 10 }}>Loading available parking types & slots…</Text>;
    }
    if (selectableRates.length === 0) {
      return (
        <Text style={{ fontSize: 12.5, color: b.textSecondary, marginBottom: 12 }}>
          No active parking slots or rates found for this project{form.BlockId ? " / block" : ""}.
        </Text>
      );
    }
    const chosenSlot = (selectedRate?.AvailableSlots ?? []).find((s: Row) => String(s.Id) === form.ParkingSlotId);
    return (
      <>
        <PickerRow
          label="Parking type"
          required={isExistingAttach}
          value={selectedRate ? `${selectedRate.ParkingType}${selectedRate.NeedsRate ? " (Unrated)" : ""}` : ""}
          placeholder="Select parking type…"
          onPress={() => setPick("type")}
        />
        <PickerRow
          label="Slot"
          required={isExistingAttach}
          value={chosenSlot ? `Slot ${chosenSlot.SlotNo}` : ""}
          placeholder={selectedRate ? "Select free slot…" : "Pick a type first"}
          disabled={!selectedRate}
          onPress={() => setPick("slot")}
        />
        {selectedRate ? (
          <>
            <NumberField
              label={selectedRate.NeedsRate ? "Rate (₹) *" : "Rate (₹)"}
              value={form.RateOverride}
              onChangeText={(v) => patchForm({ RateOverride: v })}
              placeholder={selectedRate.Charge != null ? String(selectedRate.Charge) : "Enter price before GST"}
            />
            {selectedRate.NeedsRate ? (
              <Text style={{ fontSize: 11.5, color: b.textSecondary, marginTop: -8, marginBottom: 10 }}>
                Unrated parking type — enter the agreed base price (GST follows booking / HSN slab).
              </Text>
            ) : (
              <Text style={{ fontSize: 11.5, color: b.textSecondary, marginTop: -8, marginBottom: 10 }}>
                Master rate is {money(selectedRate.Charge)}; edit only if an override is agreed.
              </Text>
            )}
          </>
        ) : null}
        {!isExistingAttach ? (
          <View style={{ flexDirection: "row", marginBottom: 8 }}>
            <ActionKey
              label={slotBusy ? "Adding…" : "+ Add Slot to Application"}
              outline={stagedSlots.length > 0 || detailParking.length > 0}
              onPress={() => void addSelectedSlot()}
            />
          </View>
        ) : null}
      </>
    );
  };

  // Shared quote card for Steps 1 & 5
  const renderQuoteSection = (title: string) => {
    if (!quote) {
      if (quoteQ.isFetching) {
        return <Text style={{ fontSize: 12, color: b.textSecondary, marginBottom: 12 }}>Calculating parking quote & GST…</Text>;
      }
      return null;
    }
    return (
      <Section title={title}>
        <Kv label="Parking Base" value={money(quote.parkingTotal ?? quote.parkingBase ?? quote.subtotal ?? 0)} />
        {Number(quote.totalGstAmount) > 0 ? <Kv label={`GST (${quote.gstRate ?? 18}%)`} value={money(quote.totalGstAmount)} /> : null}
        <Kv label="Grand Total" value={money(quote.grandTotal)} strong />
        {(quote.schedule ?? []).map((m: Row) => (
          <Kv key={m.no ?? m.name} label={`${m.no}. ${m.name}${m.pct != null ? ` (${m.pct}%)` : ""}`} value={money(m.amount)} />
        ))}
      </Section>
    );
  };

  const step1Br = (brokersQ.data ?? []).find((x) => String(x.LHeadId) === form.BrokerId);
  const quoteTotal = Number(quote?.grandTotal) || 0;
  const activeTier = [...(tiersQ.data ?? []).filter((t) => t.IsActive !== false)]
    .reverse()
    .find((t) => quoteTotal >= Number(t.MinDealValue) && (t.MaxDealValue == null || quoteTotal < Number(t.MaxDealValue)));
  const defaultBrokerRate = activeTier ? Number(activeTier.RatePercent) : 2;

  return (
    <FormScaffold
      tone={CRM}
      toneInk="#fff"
      header={head}
      scrollRef={scrollRef}
      submitting={busy || slotBusy}
      submitLabel={submitLabel}
      disabled={existingDisabled}
      cancelLabel={mode === "new" && step > 1 ? "Back" : "Cancel"}
      onCancel={onFormCancel}
      onSubmit={onFormSubmit}
    >
      {/* ── MODE A: NEW PARKING APPLICATION (5-STEP WIZARD) ─────────────────────────────────── */}
      {mode === "new" && step === 1 ? (
        <>
          <FormSection title="Applicant">
            {appId == null ? (
              <>
                <Chips
                  label="Buyer Type"
                  options={["existing", "walkin"] as const}
                  value={customerMode}
                  labelOf={(v) => (v === "existing" ? "Existing Customer" : "New Walk-in")}
                  onChange={(m) => setCustomerMode(m)}
                />
                {customerMode === "existing" ? (
                  <PickerRow
                    label="Customer"
                    required
                    value={customer ? joinDot(customer.Name, customer.Mobile) : ""}
                    placeholder="Select customer…"
                    onPress={() => setPick("customer")}
                  />
                ) : (
                  <>
                    <TextField
                      label="Full Name"
                      required
                      value={walkin.ApplicantName}
                      onChangeText={(v) => setWalkin((w) => ({ ...w, ApplicantName: v }))}
                      placeholder="Applicant full name"
                    />
                    <TextField
                      label="Mobile"
                      value={walkin.Mobile}
                      keyboardType="numeric"
                      onChangeText={(v) => setWalkin((w) => ({ ...w, Mobile: v }))}
                      placeholder="10-digit mobile"
                    />
                    <TextField
                      label="Email"
                      value={walkin.Email}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      onChangeText={(v) => setWalkin((w) => ({ ...w, Email: v }))}
                      placeholder="Optional email"
                    />
                  </>
                )}
              </>
            ) : (
              <Kv label="Applicant" value={joinDot(customer?.Name || walkin.ApplicantName || "—", customer?.Mobile || walkin.Mobile)} />
            )}
          </FormSection>

          <FormSection title="Project & Date">
            <PickerRow
              label="Project"
              required
              disabled={appId != null}
              value={selectedProjectName}
              placeholder="Select project…"
              onPress={() => setPick("project")}
            />
            <PickerRow
              label="Block (optional)"
              disabled={!form.ProjectId}
              value={
                form.BlockId
                  ? blocksForProject.find((x) => String(x.Id) === form.BlockId)?.Name ||
                    blocksForProject.find((x) => String(x.Id) === form.BlockId)?.BlockName ||
                    ""
                  : ""
              }
              placeholder="Any block"
              onPress={() => setPick("block")}
            />
            <DateField label="Date of Apply" value={form.DateOfApply} onChange={(v: string) => patchForm({ DateOfApply: v })} />
          </FormSection>

          <FormSection title={`Parking Slots (${appId != null ? detailParking.length : stagedSlots.length})`}>
            {/* Staged slots (pre-draft) */}
            {appId == null && stagedSlots.length > 0 ? (
              <View style={{ marginBottom: 12, gap: 8 }}>
                {stagedSlots.map((s) => (
                  <View
                    key={s.key}
                    style={{ borderWidth: 1, borderColor: b.border, borderRadius: 12, padding: 11, backgroundColor: b.surfaceCard }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>
                          Slot {s.SlotNo} · {s.ParkingType}
                        </Text>
                        <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textSecondary, marginTop: 2 }}>
                          {joinDot(s.BlockName || "Project-wide", s.NeedsRate ? "Custom price" : `${s.GstRate}% GST`, `${money(s.Rate)} base`)}
                        </Text>
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                        <Pressable
                          onPress={() =>
                            setStagedSlots((prev) => prev.map((x) => (x.key === s.key ? { ...x, EditingRate: !x.EditingRate } : x)))
                          }
                          style={{ padding: 6 }}
                        >
                          <Pencil size={15} color={b.textSecondary} />
                        </Pressable>
                        <Pressable onPress={() => setStagedSlots((prev) => prev.filter((x) => x.key !== s.key))} style={{ padding: 6 }}>
                          <Trash2 size={15} color={colors.destructive} />
                        </Pressable>
                      </View>
                    </View>
                    {s.EditingRate ? (
                      <View style={{ marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: b.border }}>
                        <NumberField
                          label="Override Base Rate (₹)"
                          value={s.Rate}
                          onChangeText={(v) => setStagedSlots((prev) => prev.map((x) => (x.key === s.key ? { ...x, Rate: v } : x)))}
                        />
                        <View style={{ flexDirection: "row", gap: 8 }}>
                          <ActionKey
                            label="Done"
                            onPress={() =>
                              setStagedSlots((prev) => prev.map((x) => (x.key === s.key ? { ...x, EditingRate: false } : x)))
                            }
                          />
                          {s.MasterRate != null && Number(s.Rate) !== s.MasterRate ? (
                            <ActionKey
                              label="Reset"
                              outline
                              onPress={() =>
                                setStagedSlots((prev) =>
                                  prev.map((x) => (x.key === s.key ? { ...x, Rate: String(x.MasterRate), EditingRate: false } : x)),
                                )
                              }
                            />
                          ) : null}
                        </View>
                      </View>
                    ) : null}
                  </View>
                ))}
              </View>
            ) : null}

            {/* Held / Allotted slots once draft exists */}
            {appId != null && detailParking.length > 0 ? (
              <View style={{ marginBottom: 12, gap: 8 }}>
                {detailParking.map((pk) => {
                  const rowKey = `${pk.Kind || "Allotment"}-${pk.Id}`;
                  const editing = editingHoldKey === rowKey;
                  const currentRate = Number(pk.RateSnapshot) || 0;
                  const disableDel = hasWizardBooking && detailParking.length <= 1;
                  return (
                    <View
                      key={rowKey}
                      style={{ borderWidth: 1, borderColor: b.border, borderRadius: 12, padding: 11, backgroundColor: b.surfaceCard }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>
                            Slot {pk.SlotNo || pk.ParkingSlotNo || "—"} · {pk.CurrentParkingType || pk.ParkingType}
                          </Text>
                          <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textSecondary, marginTop: 2 }}>
                            {joinDot(money(currentRate * (Number(pk.Quantity) || 1)), pk.Kind === "Hold" ? "On hold" : "Allotted")}
                          </Text>
                        </View>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                          <Pressable
                            onPress={() => {
                              if (editing) {
                                setEditingHoldKey(null);
                                setEditingHoldRate("");
                              } else {
                                setEditingHoldKey(rowKey);
                                setEditingHoldRate(currentRate > 0 ? String(currentRate) : "");
                              }
                            }}
                            style={{ padding: 6 }}
                          >
                            <Pencil size={15} color={b.textSecondary} />
                          </Pressable>
                          <Pressable
                            disabled={disableDel || slotBusy}
                            onPress={() => void removeHeldSlot(pk)}
                            style={{ padding: 6, opacity: disableDel ? 0.3 : 1 }}
                          >
                            <Trash2 size={15} color={colors.destructive} />
                          </Pressable>
                        </View>
                      </View>
                      {editing ? (
                        <View style={{ marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: b.border }}>
                          <NumberField label="Override Rate (₹)" value={editingHoldRate} onChangeText={setEditingHoldRate} />
                          <View style={{ flexDirection: "row", gap: 8 }}>
                            <ActionKey label={slotBusy ? "Saving…" : "Apply"} onPress={() => void saveHeldSlotRate(pk, editingHoldRate)} />
                            {pk.Kind === "Hold" ? (
                              <ActionKey label="Reset" outline onPress={() => void saveHeldSlotRate(pk, "")} />
                            ) : null}
                          </View>
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            ) : null}

            {!form.ProjectId ? (
              <Text style={{ fontSize: 12.5, color: b.textSecondary }}>Select a project above to choose available parking slots.</Text>
            ) : (
              renderSlotAdder(false)
            )}
          </FormSection>

          <FormSection title="Payment Plan">
            <PickerRow
              label="Payment Plan"
              value={selectedPlanObj?.PlanName ?? selectedPlanObj?.Name ?? ""}
              placeholder="Default (Booking + Balance)"
              onPress={() => setPick("plan")}
            />
          </FormSection>

          {renderQuoteSection("Price & Schedule Preview")}

          <FormSection title="Broker">
            <Chips
              label="Via Broker"
              options={["No", "Yes"] as const}
              value={form.ViaBroker ? "Yes" : "No"}
              labelOf={(v) => v}
              onChange={(v) =>
                patchForm(v === "Yes" ? { ViaBroker: true } : { ViaBroker: false, BrokerId: "", BrokerageRatePercent: "" })
              }
            />
            {form.ViaBroker ? (
              <>
                <PickerRow
                  label="Broker (from Broker Master)"
                  value={step1Br?.LHeadName ?? ""}
                  placeholder="Select broker…"
                  onPress={() => setPick("broker")}
                />
                {step1Br ? (
                  <View style={{ marginBottom: 10 }}>
                    {step1Br.LHeadPhone ? <Kv label="Phone" value={step1Br.LHeadPhone} /> : null}
                    {step1Br.LHeadPan ? <Kv label="PAN" value={panDisplay(step1Br.LHeadPan)} /> : null}
                    {step1Br.LHeadRera ? <Kv label="RERA No." value={step1Br.LHeadRera} /> : null}
                  </View>
                ) : null}
                <Kv label="Default Rate (Preview)" value={`${defaultBrokerRate}%`} />
                <NumberField
                  label="Commission Override %"
                  value={form.BrokerageRatePercent}
                  placeholder={String(defaultBrokerRate)}
                  onChangeText={(v) => patchForm({ BrokerageRatePercent: v })}
                />
                <Chips
                  label="Payout Plan"
                  options={["OneTime", "TwoPart", "AgreementOnly"] as const}
                  value={form.BrokeragePaymentPlan as "OneTime" | "TwoPart" | "AgreementOnly"}
                  onChange={(v) => patchForm({ BrokeragePaymentPlan: v })}
                  labelOf={(v) => (v === "OneTime" ? "One-time" : v === "TwoPart" ? "Two-part" : "Agreement-only")}
                />
              </>
            ) : null}
          </FormSection>
        </>
      ) : null}

      {/* ── STEP 2: BANK / KYC ──────────────────────────────────────────────────────────────── */}
      {mode === "new" && step === 2 && appId ? (
        <Section title="KYC / Bank Details">
          {BANK_FIELDS.map(([k, lbl]) => (
            <TextField
              key={k}
              label={lbl}
              value={bank[k] == null ? "" : String(bank[k])}
              autoCapitalize={k === "IfscCode" || k === "PanNo" ? "characters" : "sentences"}
              keyboardType={k === "AccountNo" || k === "AadhaarNo" || k === "AnnualIncome" ? "numeric" : "default"}
              onChangeText={(v) => setBank((prev) => ({ ...prev, [k]: k === "IfscCode" || k === "PanNo" ? v.toUpperCase() : v }))}
            />
          ))}
          {bankQ.data?._prefilledFrom === "customer" ? (
            <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>(auto-fetched from customer)</Text>
          ) : null}
        </Section>
      ) : null}

      {/* ── STEP 3: CO-APPLICANT ────────────────────────────────────────────────────────────── */}
      {mode === "new" && step === 3 && appId ? (
        <Section title={`Co-Applicants (${(coQ.data ?? []).length})`}>
          {(coQ.data ?? []).map((c) => (
            <View key={c.Id} style={{ paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: b.border, gap: 6 }}>
              <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>
                {joinDot(c.Name, c.Relation, c.Mobile)}
              </Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <ActionKey
                  label="Edit"
                  outline
                  onPress={() =>
                    setCo({
                      ...Object.fromEntries(CO_FIELDS.map(([k]) => [k, c[k] == null ? "" : k === "DateOfBirth" ? String(c[k]).slice(0, 10) : String(c[k])])),
                      CustomerId: c.CustomerId ?? null,
                      Id: c.Id,
                    })
                  }
                />
                <ActionKey
                  label="Remove"
                  outline
                  tone={colors.destructive}
                  onPress={() => {
                    crmSend(`/api/crm/co-applicants/${c.Id}`, "DELETE")
                      .then(() => {
                        toast.success(`${c.Name} removed`);
                        qc.invalidateQueries({ queryKey: ["crm-app-co-applicants"] });
                      })
                      .catch((e) => toast.error((e as Error).message));
                  }}
                />
              </View>
            </View>
          ))}
          {co ? (
            <View style={{ marginTop: 10, gap: 4 }}>
              <PickerRow
                label="Existing customer (optional)"
                value={co.CustomerId ? String(co.Name ?? "") : ""}
                placeholder="— Type details below —"
                onPress={() => setPick("coCustomer")}
              />
              {existingQ.data?.CustomerAddress ? (
                <Chips
                  label="Address"
                  options={["Own", "Same"] as const}
                  value={co.Address === existingQ.data.CustomerAddress ? "Same" : "Own"}
                  labelOf={(v) => (v === "Same" ? "Same as applicant's address" : "Own address")}
                  onChange={(v) =>
                    setCo((x) =>
                      v === "Same"
                        ? {
                            ...x,
                            Address: existingQ.data?.CustomerAddress ?? "",
                            City: existingQ.data?.CustomerCity ?? "",
                            State: existingQ.data?.CustomerState ?? "",
                            Pincode: existingQ.data?.CustomerPincode ?? "",
                          }
                        : { ...x, Address: "", City: "", State: "", Pincode: "" },
                    )
                  }
                />
              ) : null}
              {CO_FIELDS.map(([k, lbl]) =>
                k === "DateOfBirth" ? (
                  <DateField key={k} label={lbl} value={String(co.DateOfBirth ?? "")} onChange={(v: string) => setCo((x) => ({ ...x, DateOfBirth: v }))} />
                ) : (
                  <TextField
                    key={k}
                    label={lbl}
                    required={k === "Name"}
                    value={String(co[k] ?? "")}
                    multiline={k === "Address" || k === "Notes"}
                    autoCapitalize={k === "PanNo" ? "characters" : k === "Email" ? "none" : "sentences"}
                    keyboardType={k === "Mobile" || k === "AadhaarNo" || k === "Pincode" || k === "AnnualIncome" ? "numeric" : k === "Email" ? "email-address" : "default"}
                    onChangeText={(v) => setCo((x) => ({ ...x, [k]: k === "PanNo" ? v.toUpperCase() : v }))}
                  />
                ),
              )}
              <View style={{ flexDirection: "row", gap: 8 }}>
                <ActionKey label="Cancel" outline tone={b.textSecondary} onPress={() => setCo(null)} />
                <ActionKey label={slotBusy ? "Saving…" : "Save co-applicant"} onPress={() => void saveCoApplicant()} />
              </View>
            </View>
          ) : (
            <View style={{ flexDirection: "row", marginTop: 10 }}>
              <ActionKey label="Add co-applicant" outline onPress={() => setCo({ ...Object.fromEntries(CO_FIELDS.map(([k]) => [k, ""])), Id: "new" })} />
            </View>
          )}
        </Section>
      ) : null}

      {/* ── STEP 4: DOCUMENTS ───────────────────────────────────────────────────────────────── */}
      {mode === "new" && step === 4 && appId ? (
        <Section title="Documents & Attachments">
          {(docsQ.data?.documents ?? []).map((d) => (
            <Text key={d.Id} style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.textPrimary, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: b.border }}>
              {joinDot(d.DocumentType, d.FileName)}
            </Text>
          ))}
          <Chips label="Document type" options={docsQ.data?.standardTypes ?? []} value={docType} onChange={setDocType} labelOf={words} />
          <View style={{ flexDirection: "row" }}>
            <ActionKey label={slotBusy ? "Uploading…" : "Upload files"} outline onPress={() => void uploadDocs()} />
          </View>
        </Section>
      ) : null}

      {/* ── STEP 5: PAYMENT & SUBMIT ────────────────────────────────────────────────────────── */}
      {mode === "new" && step === 5 && appId ? (
        <>
          <Section title="Parking Summary">
            <Kv label="Project" value={selectedProjectName || "—"} />
            <Kv
              label="Held Slots"
              value={
                detailParking.length > 0
                  ? detailParking.map((pk) => pk.SlotNo || pk.ParkingSlotNo || pk.CurrentParkingType).filter(Boolean).join(", ")
                  : "None"
              }
            />
          </Section>

          {renderQuoteSection(selectedPlanObj ? `${selectedPlanObj.PlanName} — Schedule` : "Parking Payment Schedule")}

          <Section title="Payment Details">
            <Kv label="Token Type" value="Amount" />
            <NumberField
              label="Token (Booking) Amount (₹)"
              value={form.TokenValue}
              onChangeText={(v) => patchForm({ TokenValue: v })}
              placeholder={selectedPlanBookingAmount > 0 ? String(selectedPlanBookingAmount) : "0 (Full due at allotment)"}
            />
            <Chips
              label="Payment Mode"
              options={PAY_MODES}
              value={(form.PaymentMode || null) as PayMode | null}
              onChange={(m) => patchForm({ PaymentMode: m, ChequeNo: "", ChequeDate: "", TransactionRef: "" })}
              labelOf={(m) => m}
            />
            {form.PaymentMode === "Cheque" ? (
              <>
                <TextField label="Cheque Number" value={form.ChequeNo} onChangeText={(v) => patchForm({ ChequeNo: v })} />
                <DateField label="Cheque Date" value={form.ChequeDate} onChange={(v: string) => patchForm({ ChequeDate: v })} />
              </>
            ) : form.PaymentMode && form.PaymentMode !== "Cash" ? (
              <TextField
                label={form.PaymentMode === "Home Loan" ? "Loan Disbursement Ref" : form.PaymentMode === "Other" ? "Reference / Details" : "Transaction Ref / UTR"}
                value={form.TransactionRef}
                onChangeText={(v) => patchForm({ TransactionRef: v })}
              />
            ) : null}
            <RemarksField label="Notes / Remarks" value={form.Notes} onChangeText={(v) => patchForm({ Notes: v })} />
            {existingQ.data?.Status && !hasWizardBooking && existingQ.data.Status !== "Cancelled" ? (
              <View style={{ flexDirection: "row", marginTop: 8 }}>
                <ActionKey outline tone={colors.destructive} label="Cancel application" onPress={() => setCancelOpen(true)} />
              </View>
            ) : null}
          </Section>

          <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary, marginBottom: 12 }}>
            {hasWizardBooking
              ? "Submitting updates this Parking-Only Booking immediately and resyncs its payment schedule & review checklist."
              : "Submitting creates the Parking-Only Booking immediately — moving into Booking Data Review, Approvals, and Payment Schedule."}
          </Text>
        </>
      ) : null}

      {/* ── MODE B: ATTACH TO EXISTING APPLICATION / BOOKING ───────────────────────────────── */}
      {mode === "existing" ? (
        <>
          <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary, marginBottom: 12 }}>
            Adds a parking slot to an existing Booking, or places a parking hold on an open Application (`Immediate: false` — converts cleanly when booked).
          </Text>

          <PickerRow
            label="Customer's application"
            required
            value={
              selectedExistingApp
                ? joinDot(
                    selectedExistingApp.ApplicantName || "—",
                    selectedExistingApp.ApplicationNo,
                    selectedExistingApp.BookingNo ? `Booked ${selectedExistingApp.BookingNo}` : "Open",
                  )
                : ""
            }
            placeholder="Select application…"
            onPress={() => setPick("app")}
          />
          {appsQ.isError ? <Text style={{ fontSize: 12, color: colors.destructive }}>{(appsQ.error as Error).message}</Text> : null}

          {selectedExistingApp ? (
            <>
              <Kv
                label="Target"
                value={
                  selectedExistingApp.BookingId
                    ? `Booking ${selectedExistingApp.BookingNo || `#${selectedExistingApp.BookingId}`} (Direct add / amendment)`
                    : `Application ${selectedExistingApp.ApplicationNo} (Slot hold until booked)`
                }
              />
              <Kv label="Project" value={selectedProjectName || (activeProjectId != null ? `Project #${activeProjectId}` : "—")} />
              <PickerRow
                label="Block (optional)"
                disabled={activeProjectId == null}
                value={
                  form.BlockId
                    ? blocksForProject.find((x) => String(x.Id) === form.BlockId)?.Name ||
                      blocksForProject.find((x) => String(x.Id) === form.BlockId)?.BlockName ||
                      ""
                    : ""
                }
                placeholder="Any block"
                onPress={() => setPick("block")}
              />
              {renderSlotAdder(true)}
            </>
          ) : null}

          {selectedRate && Number(form.RateOverride || selectedRate.Charge || 0) > 0 ? (
            <View style={{ borderWidth: 1, borderColor: b.border, borderRadius: 12, marginBottom: 14, paddingHorizontal: 12, paddingVertical: 4 }}>
              <Kv label="Slot Base Price" value={money(Number(form.RateOverride || selectedRate.Charge || 0))} strong />
              <Text style={{ fontSize: 11.5, color: b.textSecondary, paddingVertical: 6 }}>
                GST follows the booking&apos;s HSN bracket when converted / added.
              </Text>
            </View>
          ) : null}

          <RemarksField label="Notes (optional)" value={form.Notes} onChangeText={(v) => patchForm({ Notes: v })} />
        </>
      ) : null}

      <NotePrompt
        open={cancelOpen}
        danger
        title={`Cancel ${appNo || existingQ.data?.ApplicationNo || "application"}?`}
        hint="Any held parking slots are released. This cannot be undone."
        placeholder="Remarks"
        submitLabel="Cancel application"
        busy={slotBusy}
        onSubmit={(text) => {
          if (!appId) return;
          setSlotBusy(true);
          crmSend(`/api/crm/applications/${appId}/cancel`, "PUT", { Remarks: text || null })
            .then(() => {
              toast.success("Application cancelled — held parking slots released");
              setCancelOpen(false);
              invalidateParking();
              nav.goBack();
            })
            .catch((e) => toast.error((e as Error).message))
            .finally(() => setSlotBusy(false));
        }}
        onClose={() => setCancelOpen(false)}
      />

      <OptionPickerModal
        visible={!!pick}
        searchable={pick === "app" || pick === "customer" || pick === "coCustomer" || pick === "slot" || pick === "broker"}
        clearable={pick === "block" || pick === "coCustomer" || pick === "plan"}
        loading={
          pick === "customer" || pick === "coCustomer"
            ? custQ.isFetching
            : pick === "app"
              ? appsQ.isLoading
              : pick === "type"
                ? ratesQ.isLoading
                : false
        }
        query={pick === "customer" || pick === "coCustomer" ? custQuery : undefined}
        onQueryChange={pick === "customer" || pick === "coCustomer" ? setCustQuery : undefined}
        title={pickerTitle}
        options={pickerOptions}
        selectedKey={
          pick === "app"
            ? form.ApplicationId
            : pick === "customer"
              ? customer
                ? String(customer.Id)
                : null
              : pick === "project"
                ? form.ProjectId
                : pick === "block"
                  ? form.BlockId
                  : pick === "type"
                    ? form.RateKey
                    : pick === "slot"
                      ? form.ParkingSlotId
                      : pick === "plan"
                        ? form.PaymentPlanId
                        : pick === "broker"
                          ? form.BrokerId
                          : pick === "coCustomer"
                            ? co?.CustomerId
                              ? String(co.CustomerId)
                              : null
                            : null
        }
        onSelect={handlePickerSelect}
        onClose={() => setPick(null)}
      />
    </FormScaffold>
  );
}
