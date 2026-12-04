import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";

const BASE = "/api/inventory-master";

export interface InventoryMasterRow {
  ItemID: string;
  ItemName: string | null;
  ItemGroupName: string | null;
  UOMName: string | null;
  UOMCode: string | null;
  UOMSymbol: string | null;
  OpeningStock: number;
  StockIn: number;
  StockOut: number;
  ClosingStock: number;
  CustomerRate?: number | null;
  /** Stock kept in other units, converted into this row's (the item's base) unit and added in. */
  ConvertedFrom?: { UOMCode: string; Closing: number; Factor: number }[];
  /** A unit the masters don't relate to the item's base unit: shown apart, never added in. */
  Unconverted?: boolean;
  /** What the masters are missing for it to convert (e.g. "KG has no unit family or base factor in the UOM Master"). */
  UnconvertedReason?: string;
}

export interface InventoryMasterResponse {
  data: InventoryMasterRow[];
  total: number;
  date: string;
  godownId: number | null;
  godownName: string | null;
}

export const getInventoryMaster = async (
  date: string,
  godownId?: number | null,
  dateFrom?: string,
  dateTo?: string,
): Promise<InventoryMasterResponse> => {
  const qs = new URLSearchParams({ date });
  if (godownId != null) qs.set("godownId", String(godownId));
  if (dateFrom) qs.set("dateFrom", dateFrom);
  if (dateTo) qs.set("dateTo", dateTo);
  const res = await fetchWithAuth(`${BASE}?${qs}`);
  if (!res.ok) throw await failure(res, `Failed to fetch inventory: ${res.status}`);
  return res.json().catch(() => ({}));
};

export interface ItemLedgerRow {
  StockID: number;
  Type: "IN" | "OUT";
  RefType: string;
  RefID: number;
  DocNo: string | null;
  Qty: number;
  UOM: string | null;
  MovementDate: string | null;
  /** Entered in another unit: Qty / UOM are converted to the item's base unit, these are what was entered. */
  EnteredQty?: number;
  EnteredUOM?: string;
  /** Its unit can't be converted to the base unit: left out of the running balance. */
  Unconverted?: boolean;
}

export interface ItemLedgerResponse {
  itemId: string;
  godownId: number | null;
  /** The first day of the period; everything before it is the opening stock. */
  periodStart?: string;
  data: ItemLedgerRow[];
  total: number;
  /** Opening stock: the balance of every movement before the period. */
  opening?: number;
  /** How many movements make up the opening stock, and the latest of them (up to 300). */
  earlierCount?: number;
  earlier?: ItemLedgerRow[];
}

export const getItemStockLedger = async (
  itemId: string,
  godownId: number,
  dateFrom?: string,
  dateTo?: string,
): Promise<ItemLedgerResponse> => {
  const qs = new URLSearchParams({ itemId, godownId: String(godownId) });
  if (dateFrom) qs.set("dateFrom", dateFrom);
  if (dateTo) qs.set("dateTo", dateTo);
  const res = await fetchWithAuth(`${BASE}/item-ledger?${qs}`);
  if (!res.ok) throw await failure(res, `Failed to fetch item ledger: ${res.status}`);
  return res.json().catch(() => ({}));
};
