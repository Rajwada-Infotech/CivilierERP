import { MultiSelectDropdown, type MultiSelectOption } from "@/components/ui/MultiSelectDropdown";
import { LBL, RULE } from "../constants";
import type { SectionProps } from "../types";

/** Items this vendor supplies (not for a landlord). */
export function ItemsSuppliedSection({ form, setForm, itemOptions }: SectionProps & { itemOptions: MultiSelectOption[] }) {
  return (
    <div className="space-y-3">
      <p className="font-heading text-[0.625rem] font-bold uppercase tracking-[0.14em] text-foreground pb-2" style={{ borderBottom: RULE }}>
        Items Supplied
      </p>
      <div className="space-y-1.5">
        <label className={`${LBL} block`}>
          Tag Items Supplied by This Vendor
        </label>
        <MultiSelectDropdown
          options={itemOptions}
          value={form.suppliedItemIds ?? []}
          onChange={(next) =>
            setForm((p) => ({ ...p, suppliedItemIds: next }))
          }
          placeholder="Select items supplied…"
          searchPlaceholder="Search items by name or code…"
          itemNoun="item"
          emptyMessage="No active items found in Item Master."
          maxChipsInTrigger={4}
        />
      </div>
    </div>
  );
}
