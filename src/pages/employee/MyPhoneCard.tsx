// Employee Portal → Attendance: "Your phone" — the settings the app last reported and how often tracking stopped.
import { useQuery } from "@tanstack/react-query";
import { Smartphone } from "lucide-react";
import { getMyPhone } from "@/api/employeePortalApi";
import { Card, fmtDateTime } from "./employeeUi";

export default function MyPhoneCard() {
  const { data } = useQuery({ queryKey: ["ep-my-phone"], queryFn: getMyPhone, staleTime: 5 * 60_000 });
  if (!data?.enabled) return null;
  const s = data.status;
  if (!data.problems.length && !data.gaps.gaps) return null;
  return (
    <Card className="mb-6 border-amber-500/60" title="Your phone" right={<Smartphone size={16} className="text-amber-600" />}>
      <div className="px-4 py-3 space-y-2 text-sm">
        {data.gaps.gaps > 0 && <p>Tracking stopped <b>{data.gaps.gaps}</b> time{data.gaps.gaps === 1 ? "" : "s"} in the last {data.days} days (<b>{Math.round(data.gaps.minutes / 6) / 10} h</b>). Your phone stopped the app — fix the settings below in the Civilier app (Home → Phone check).</p>}
        {data.problems.length > 0 && <ul className="list-disc pl-5 space-y-1">{data.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        {s && <p className="text-xs text-muted-foreground">{[s.manufacturer, s.model].filter(Boolean).join(" ")} · app {s.appVersion ?? "—"} · checked {fmtDateTime(s.updatedAt)}</p>}
      </div>
    </Card>
  );
}
