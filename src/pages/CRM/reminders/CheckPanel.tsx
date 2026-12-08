import React from "react";
import { Link } from "react-router-dom";
import { Send } from "lucide-react";
import { GRID_BTN } from "@/components/crm/CrmDataTable";
import { cn } from "@/lib/utils";
import { channelLabel, describeHours, NUM, type Check, type Meta } from "./types";

export const CheckPanel: React.FC<{
  c: Check;
  meta?: Meta;
  onSendBooking?: (bookingId: number) => void;
}> = ({ c, meta, onSendBooking }) => (
  <div className="space-y-3 text-xs">
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
      {[
        ["Ready to send now", c.toSend],
        ["Bookings affected", c.bookings],
        ["Total matching cases", c.pending],
        ["Already sent earlier", c.alreadySent],
      ].map(([label, v]) => (
        <div key={String(label)} className="rounded-lg border border-border bg-muted/30 px-3 py-2.5">
          <p className="text-[11px] font-medium text-muted-foreground">{label}</p>
          <p className={cn(NUM, "text-lg font-bold text-foreground mt-0.5 leading-tight")}>
            {Number(v).toLocaleString("en-IN")}
          </p>
        </div>
      ))}
    </div>

    {c.toSend === 0 && c.pending > 0 && (
      <div className="rounded-lg border border-blue-500/30 bg-blue-500/[0.06] px-3 py-2 text-blue-900 dark:text-blue-200">
        <strong>
          {c.pending.toLocaleString("en-IN")} open {c.pending === 1 ? "booking" : "bookings"}
        </strong>{" "}
        match{c.pending === 1 ? "es" : ""} this case right now, and{" "}
        <strong>0</strong> need a message today (either waiting for their scheduled day, paused, or already reminded).
      </div>
    )}
    {c.toSend === 0 && c.pending === 0 && (
      <p className="text-muted-foreground">No open bookings currently match this case.</p>
    )}
    {!c.withinHours && c.toSend > 0 && (
      <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-amber-800 dark:text-amber-300">
        Scheduled outside working hours ({describeHours(c.hours.from, c.hours.until)}). Messages will send automatically when hours open.
      </div>
    )}
    {Object.keys(c.byChannel).length > 0 && (
      <div className="flex flex-wrap gap-1.5">
        {Object.entries(c.byChannel).map(([k, n]) => {
          const [aud, ch] = k.split(":");
          return (
            <span key={k} className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2.5 py-0.5 text-[11px]">
              <span className="text-muted-foreground">
                {aud === "Customer" ? "Customer" : "Team"} · {channelLabel(meta, ch) || k}
              </span>
              <span className={cn(NUM, "font-semibold text-foreground")}>{n}</span>
            </span>
          );
        })}
      </div>
    )}
    {c.samples.length > 0 ? (
      <div className="space-y-1.5">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Sample Messages Queued Next
        </p>
        <div className="max-h-60 overflow-y-auto rounded-lg border border-border divide-y divide-border bg-card">
          {c.samples.map((x, i) => (
            <div key={i} className="px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium text-foreground">
                  <span className={NUM}>{x.bookingNo}</span> · {x.customer}
                </p>
                <span className="text-[11px] text-muted-foreground">
                  {channelLabel(meta, x.channel)} ·{" "}
                  {x.stage === "Escalate"
                    ? "Escalation"
                    : /^R\d+$/.test(x.stage)
                      ? `Schedule ${x.stage.slice(1)} · #${x.occurrence}`
                      : `Reminder ${x.occurrence}`}
                  {x.recipient ? ` → ${x.recipient}` : ""}
                </span>
              </div>
              {x.title && <p className="font-medium text-foreground mt-1">{x.title}</p>}
              <p className="text-muted-foreground mt-0.5 whitespace-pre-line">{x.body}</p>
            </div>
          ))}
        </div>
      </div>
    ) : c.matchedPreview && c.matchedPreview.length > 0 ? (
      <div className="space-y-1.5">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Open Bookings Matching This Condition ({c.pending} total)
        </p>
        <div className="max-h-52 overflow-y-auto rounded-lg border border-border divide-y divide-border bg-card">
          {c.matchedPreview.map((m) => (
            <div key={m.bookingId} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
              <div>
                <Link to={`/crm/bookings?view=${m.bookingId}`} className={cn(NUM, "font-semibold text-primary hover:underline")}>
                  {m.bookingNo}
                </Link>
                <span className="text-foreground"> · {m.customer}</span>
                {(m.project || m.unit) && (
                  <span className="text-muted-foreground"> · {[m.project, m.unit].filter(Boolean).join(" ")}</span>
                )}
              </div>
              <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                {m.amount && <span className="font-semibold text-foreground">{m.amount}</span>}
                {m.daysElapsed != null && <span>Day {m.daysElapsed} elapsed</span>}
                {onSendBooking && (
                  <button
                    type="button"
                    onClick={() => onSendBooking(m.bookingId)}
                    className={cn(GRID_BTN, "h-6 px-2 text-[11px]")}
                  >
                    <Send size={10} /> Send Manually
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    ) : null}
  </div>
);
