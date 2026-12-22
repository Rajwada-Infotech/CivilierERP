// HR and Payroll → Setup → HR Policy Settings: the HR rules Super Admin can change — probation, notice period, late
// rule, tracking / GPS rules, appointment letter eligibility. Saved values apply within a minute, no deploy needed.
import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Setting2 } from "iconsax-react";
import { Loader2, RotateCcw, Save } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { HrPayrollShell } from "@/components/hrpayroll/HrPayrollShell";
import { HR_FIELD, HR_HEAD, HR_LBL, HrError, HrSkeleton, hrCard } from "@/components/hrpayroll/HrUi";
import { getHrSettings, saveHrSettings, type HrSetting } from "@/api/hrPolicySettingsApi";

export default function HrPolicySettings() {
  const rights = usePageRights("hr-policy-settings");
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["hr-policy-settings"], queryFn: getHrSettings });
  const [vals, setVals] = useState<Record<string, string>>({});
  useEffect(() => { if (data) setVals(Object.fromEntries(data.map((s) => [s.key, String(s.value)]))); }, [data]);
  const groups = useMemo(() => {
    const m = new Map<string, HrSetting[]>();
    for (const s of data ?? []) m.set(s.group, [...(m.get(s.group) ?? []), s]);
    return [...m.entries()];
  }, [data]);
  const changed = (data ?? []).filter((s) => vals[s.key] !== undefined && vals[s.key] !== String(s.value));
  const save = useMutation({
    mutationFn: () => saveHrSettings(Object.fromEntries(changed.map((s) => [s.key, Number(vals[s.key])]))),
    onSuccess: (r) => { qc.setQueryData(["hr-policy-settings"], r); toast.success("Saved — applies within a minute."); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <>
      <Breadcrumbs items={["Dashboard", "HR and Payroll", "Setup", "HR Policy Settings"]} />
      <HrPayrollShell title="HR Policy Settings" subtitle="Probation, notice period, late rule, tracking and letters — change the numbers here" icon={Setting2}>
        {isLoading ? <HrSkeleton /> : error ? <HrError text="Couldn't load the settings (migration 774 may not have run yet)." /> : (
          <div className="space-y-5 max-w-4xl">
            {groups.map(([g, list]) => (
              <div key={g} className={`${hrCard} p-4`}>
                <p className={`${HR_HEAD} mb-3`}>{g}</p>
                <div className="divide-y divide-foreground/10">
                  {list.map((s) => {
                    const v = vals[s.key] ?? "";
                    const yesNo = s.unit === "yes/no";
                    return (
                      <div key={s.key} className="py-3 grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3 items-center">
                        <div>
                          <p className="text-sm font-semibold">{s.label}</p>
                          <p className="text-xs text-muted-foreground">{s.help}</p>
                          <p className="text-[0.6875rem] text-muted-foreground mt-0.5">
                            Default {yesNo ? (s.default ? "Yes" : "No") : `${s.default} ${s.unit}`}
                            {s.saved && s.updatedBy ? ` · changed by ${s.updatedBy}${s.updatedAt ? ` on ${new Date(s.updatedAt).toLocaleDateString("en-IN")}` : ""}` : ""}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          {yesNo ? (
                            <select className={`${HR_FIELD} !w-28`} value={v} disabled={!rights.canEdit} onChange={(e) => setVals({ ...vals, [s.key]: e.target.value })} aria-label={s.label}>
                              <option value="0">No</option><option value="1">Yes</option>
                            </select>
                          ) : (
                            <>
                              <input type="number" min={s.min} max={s.max} step={1} className={`${HR_FIELD} !w-28 tabular-nums`} value={v} disabled={!rights.canEdit}
                                onChange={(e) => setVals({ ...vals, [s.key]: e.target.value })} aria-label={s.label} />
                              <span className={HR_LBL}>{s.unit}</span>
                            </>
                          )}
                          {rights.canEdit && Number(v) !== s.default && (
                            <button type="button" title="Back to default" onClick={() => setVals({ ...vals, [s.key]: String(s.default) })} className="text-muted-foreground hover:text-foreground"><RotateCcw size={14} /></button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
            {rights.canEdit && (
              <button type="button" disabled={!changed.length || save.isPending} onClick={() => save.mutate()}
                className="h-10 px-5 text-sm font-semibold bg-foreground text-card disabled:opacity-40 inline-flex items-center gap-2">
                {save.isPending ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Save {changed.length ? `${changed.length} change(s)` : ""}
              </button>
            )}
          </div>
        )}
      </HrPayrollShell>
    </>
  );
}
