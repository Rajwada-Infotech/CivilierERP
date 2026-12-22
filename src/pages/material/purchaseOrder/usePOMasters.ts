// Purchase Order master data: suppliers, companies, projects, units, items (with HSN-resolved GST), T&C, payment
// terms and the enterprise logo, fetched and normalised once. Nothing here depends on the form.
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { getSuppliers, getCompanies, getProjects, getUOMs, getItemsWithGST } from "@/api/purchaseOrdersApi";
import { getItems, type DbItem } from "@/api/itemMasterApi";
import { getTCRecords } from "@/api/tcMasterApi";
import { getEnterprises } from "@/api/enterpriseApi";
import { getAllItemUomAlternates } from "@/api/itemUomAlternatesApi";
import { projectCompanyIds, type ProjectCompanyLike } from "@/lib/projectBelongsTo";
import { ensureArray } from "./config";

export function usePOMasters() {
  const { data: suppliersRaw = [] } = useQuery({
    queryKey: ["suppliers"],
    queryFn: getSuppliers,
  });

  const { data: companiesRaw = [] } = useQuery({
    queryKey: ["companies"],
    queryFn: getCompanies,
  });

  const { data: projectsRaw = [] } = useQuery({
    queryKey: ["projects"],
    queryFn: getProjects,
  });

  const { data: uomsRaw = [] } = useQuery({
    queryKey: ["uom-master"],
    queryFn: getUOMs,
  });

  const { data: itemUomAlternates = [] } = useQuery({
    queryKey: ["item-uom-alternates"],
    queryFn: getAllItemUomAlternates,
    staleTime: 60_000,
  });

  const { data: itemsRaw = [] } = useQuery({
    queryKey: ["item-master"],
    queryFn: getItems,
  });

  // HSN-resolved GST rates — authoritative source for GST%, since
  // Item_Master_Group.M_CGST/M_SGST/M_IGST are often stale/unset while the
  // HSN Master has the current rate (see getItemsWithGST for resolution order).
  const { data: itemsGstRaw = [] } = useQuery({
    queryKey: ["items-with-gst"],
    queryFn: getItemsWithGST,
  });

  const { data: tcRaw = [] } = useQuery({
    queryKey: ["tc-master"],
    queryFn: getTCRecords,
  });

  const { data: enterprisesRaw = [] } = useQuery({
    queryKey: ["enterprises"],
    queryFn: getEnterprises,
  });

  const { data: paymentTerms = [] } = useQuery<{ id: number; label: string; days: number }[]>({
    queryKey: ["payment-terms-po"],
    queryFn: () =>
      fetchWithAuth("/api/payment-terms/options").then((r) =>
        r.json().catch(() => ({})),
      ),
  });

  // ── Normalise data ────────────────────────────────────────────────────────
  const suppliers = useMemo(
    () =>
      ensureArray<any>(suppliersRaw).map((s) => ({
        id: String(s.LHeadId),
        name: s.LHeadName ?? "",
      })),
    [suppliersRaw],
  );

  const companies = useMemo(
    () =>
      ensureArray<any>(companiesRaw).map((c) => ({
        id: String(c.id),
        name: c.label ?? "",
      })),
    [companiesRaw],
  );

  const allProjects = useMemo(
    () =>
      ensureArray<any>(projectsRaw).map((p) => ({
        id: String(p.id),
        name: p.label ?? "",
        belongsTo: p.belongs_to ?? null,
        companyId: p.company_id != null ? String(p.company_id) : null,
        // Primary company plus every company the project is tagged to in
        // Project Master (dbo.ProjectCompanies).
        companyIds: projectCompanyIds(p as ProjectCompanyLike),
      })),
    [projectsRaw],
  );

  const uoms = useMemo(
    () =>
      ensureArray<any>(uomsRaw)
        .filter((u) => u.IsActive !== false && u.IsActive !== 0)
        .map((u) => ({
          id: Number(u.Id),
          name: u.UOMName ?? "",
          code: (u.UOMCode ?? "").toString().trim(),
          category: (u.UOMCategory ?? null) as string | null,
          baseFactor: Number(u.BaseFactor) || 1,
        }))
        .filter((u) => u.name !== ""),
    [uomsRaw],
  );

  const itemsGstById = useMemo(() => {
    const map = new Map<string, { gstRate: number; hsnCode: string | null }>();
    for (const i of itemsGstRaw) map.set(String(i.id), i);
    return map;
  }, [itemsGstRaw]);

  const items = useMemo(
    () =>
      ensureArray<DbItem>(itemsRaw).map((i) => ({
        id: i.M_Id,
        name: i.M_Name,
        description: i.M_Description ?? "",
        hsn: i.M_HSN ?? "",
        uom: i.M_UOM ?? "",
        itemType: i.M_Type ?? "",
        cgst: Number(i.M_CGST ?? 0),
        sgst: Number(i.M_SGST ?? 0),
        igst: Number(i.M_IGST ?? 0),
        // HSN-resolved rate — takes precedence over the raw item-master
        // columns above, which are frequently stale/unset.
        resolvedGstRate: itemsGstById.get(String(i.M_Id))?.gstRate ?? null,
        // Cost Centre tagged on the item (Item Master) — used to auto-fill
        // this PO's own Cost Centre the first time a tagged item is added.
        costCenterId: i.M_CostCenterId ? String(i.M_CostCenterId) : "",
        // Days of Supply (Item Master) — used to floor Expected Delivery so
        // it's never sooner than the slowest item on this PO can arrive.
        daysOfSupply: i.M_DaysOfSupply != null ? Number(i.M_DaysOfSupply) : null,
        isActive: i.M_IsActive !== false,
      })),
    [itemsRaw, itemsGstById],
  );

  const tcRecords = useMemo(
    () =>
      ensureArray<any>(tcRaw)
        .filter((t) => t.isActive !== false)
        .map((t) => ({
          id: Number(t.Id),
          name: String(t.Name ?? ""),
          terms: String(t.TermsAndCondition ?? ""),
        })),
    [tcRaw],
  );

  // ── Company logo — prefer the selected company's own logo; fall back to enterprise logo ──
  const enterpriseLogo = useMemo(() => {
    const list = ensureArray<any>(enterprisesRaw);
    const enterprise =
      list.find((e) => e.entity_type === "Enterprise") ?? list[0];
    return (enterprise?.logo as string | null) ?? null;
  }, [enterprisesRaw]);

  return { suppliersRaw, companiesRaw, projectsRaw, uomsRaw, itemUomAlternates, itemsRaw, itemsGstRaw, tcRaw, enterprisesRaw, paymentTerms, suppliers, companies, allProjects, uoms, itemsGstById, items, tcRecords, enterpriseLogo };
}

export type POMasters = ReturnType<typeof usePOMasters>;
