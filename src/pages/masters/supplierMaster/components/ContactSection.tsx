import { Mail, MapPin, Phone } from "lucide-react";
import { LBL, RULE } from "../constants";
import type { SectionProps } from "../types";

/** Phone, email and address. */
export function ContactSection({ form, setForm }: SectionProps) {
  return (
    <div className="space-y-3">
      <p className="font-heading text-[0.625rem] font-bold uppercase tracking-[0.14em] text-foreground pb-2" style={{ borderBottom: RULE }}>
        Contact Details
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-6 gap-y-5">
        {/* Phone */}
        <div className="space-y-1.5">
          <label className={`${LBL} block`}>
            Phone Number
          </label>
          <div className="relative">
            <Phone
              size={13}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
            />
            <input
              value={form.LHeadPhone}
              onChange={(e) =>
                setForm((p) => ({
                  ...p,
                  LHeadPhone: e.target.value,
                }))
              }
              placeholder="e.g. +91 98765 43210"
              maxLength={15}
              className="w-full text-sm border border-foreground/40 focus:border-foreground pl-8 pr-3 py-2.5 bg-card text-foreground font-heading tabular-nums placeholder:text-muted-foreground/50 focus:outline-none"
            />
          </div>
        </div>

        {/* Email */}
        <div className="space-y-1.5">
          <label className={`${LBL} block`}>
            Email Address
          </label>
          <div className="relative">
            <Mail
              size={13}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
            />
            <input
              value={form.LHeadEmail}
              onChange={(e) =>
                setForm((p) => ({
                  ...p,
                  LHeadEmail: e.target.value,
                }))
              }
              placeholder="e.g. contact@acme.com"
              className="w-full text-sm border border-foreground/40 focus:border-foreground pl-8 pr-3 py-2.5 bg-card text-foreground placeholder:text-muted-foreground/50 focus:outline-none"
            />
          </div>
        </div>

        {/* Address */}
        <div className="space-y-1.5 sm:col-span-3">
          <label className={`${LBL} block`}>
            Address
          </label>
          <div className="relative">
            <MapPin
              size={13}
              className="absolute left-3 top-3 text-muted-foreground pointer-events-none"
            />
            <textarea
              value={form.LHeadAddress}
              onChange={(e) =>
                setForm((p) => ({
                  ...p,
                  LHeadAddress: e.target.value,
                }))
              }
              placeholder="Full address…"
              rows={2}
              className="w-full text-sm border border-foreground/40 focus:border-foreground pl-8 pr-3 py-2.5 bg-card text-foreground placeholder:text-muted-foreground/50 focus:outline-none resize-none"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
