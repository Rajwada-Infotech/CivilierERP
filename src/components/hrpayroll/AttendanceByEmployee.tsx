// Attendance Records, "By employee" view: one row per employee (optionally for one date),
// with their day counts by status. Clicking a row opens that employee's date-wise records.
import React from "react";
import { ChevronRight, Search, Users } from "lucide-react";
import { HR_FIELD, HR_LBL, HR_NUM, HR_RULE, HrAvatar, HrEmpty } from "./HrUi";

type Row = Record<string, unknown>;

interface EmpSummary {
  id: string; name: string; code: string; company: string;
  days: number; present: number; incomplete: number; absent: number; leave: number; other: number; last: string;
}

const isPresent = (s: string) => /present|half/i.test(s);
const isAbsent = (s: string) => /absent/i.test(s);
const isLeave = (s: string) => /leave/i.test(s);

export function AttendanceByEmployee({ rows, onOpen }: { rows: Row[]; onOpen: (id: string, name: string) => void }) {
  const [date, setDate] = React.useState("");
  const [q, setQ] = React.useState("");

  const list = React.useMemo(() => {
    const map = new Map<string, EmpSummary>();
    for (const r of rows) {
      const d = String(r.attendanceDate ?? "");
      if (date && d !== date) continue;
      const id = String(r.employeeId ?? "");
      if (!id) continue;
      let e = map.get(id);
      if (!e) {
        e = { id, name: String(r.employeeName ?? ""), code: String(r.employeeCode ?? ""), company: String(r.companyName ?? ""),
          days: 0, present: 0, incomplete: 0, absent: 0, leave: 0, other: 0, last: "" };
        map.set(id, e);
      }
      const s = String(r.status ?? "");
      e.days += 1;
      if (s === "Incomplete") e.incomplete += 1; else if (isPresent(s)) e.present += 1; else if (isAbsent(s)) e.absent += 1; else if (isLeave(s)) e.leave += 1; else e.other += 1;
      if (d > e.last) e.last = d;
    }
    const term = q.trim().toLowerCase();
    return [...map.values()]
      .filter((e) => !term || e.name.toLowerCase().includes(term) || e.code.toLowerCase().includes(term))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [rows, date, q]);

  return (
    <div className="bg-card" style={{ border: HR_RULE }}>
      <div className="flex flex-wrap items-end gap-3 p-3" style={{ borderBottom: HR_RULE }}>
        <label className="flex-1 min-w-[200px]">
          <span className={HR_LBL}>Search employee</span>
          <div className="relative mt-1">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input className={`${HR_FIELD} pl-8`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or code" />
          </div>
        </label>
        <label className="w-44">
          <span className={HR_LBL}>Date (blank = all)</span>
          <input type="date" className={`${HR_FIELD} mt-1`} value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <span className="text-xs text-muted-foreground pb-2">{list.length} employee{list.length === 1 ? "" : "s"}</span>
      </div>

      {!list.length ? (
        <div className="p-6"><HrEmpty icon={Users} title="No attendance records" text={date ? "Nobody has a record on this date." : "Nothing matches the filters."} /></div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left" style={{ borderBottom: HR_RULE }}>
                {["Employee", "Company", "Days", "Present", "No punch out", "Absent", "Leave", "Other", "Last record", ""].map((h) => (
                  <th key={h} className={`${HR_LBL} px-3 py-2`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.map((e) => (
                <tr key={e.id} onClick={() => onOpen(e.id, e.name)} className="cursor-pointer hover:bg-muted/60 border-b border-foreground/10">
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2">
                      <HrAvatar name={e.name} size={28} />
                      <div><div className="font-semibold">{e.name}</div><div className="text-xs text-muted-foreground">{e.code}</div></div>
                    </div>
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{e.company || "—"}</td>
                  <td className={`px-3 py-2 ${HR_NUM}`}>{e.days}</td>
                  <td className={`px-3 py-2 ${HR_NUM} text-blue-600`}>{e.present}</td>
                  <td className={`px-3 py-2 ${HR_NUM} ${e.incomplete ? "text-orange-600 font-semibold" : ""}`}>{e.incomplete}</td>
                  <td className={`px-3 py-2 ${HR_NUM} text-red-600`}>{e.absent}</td>
                  <td className={`px-3 py-2 ${HR_NUM} text-yellow-600`}>{e.leave}</td>
                  <td className={`px-3 py-2 ${HR_NUM}`}>{e.other}</td>
                  <td className={`px-3 py-2 ${HR_NUM}`}>{e.last || "—"}</td>
                  <td className="px-3 py-2 text-right"><ChevronRight size={16} className="inline text-muted-foreground" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
