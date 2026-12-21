// A file the server keeps (a money receipt, an invoice) opened on the phone: downloaded with the signed-in token to
// the app's cache, then handed to the phone's own viewer / share sheet. Same file API the updater uses
// (expo-file-system/legacy, see updater/UpdateGate.tsx).
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { apiUrl } from "@/utils/apiBase";
import { getToken } from "@/services/authStorage";

const EXT: Record<string, string> = {
  "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
  "application/msword": "doc", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};

export async function openDocument(path: string, name: string): Promise<void> {
  const token = await getToken();
  const base = String(name || "document").replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[^\w-]+/g, "_");
  const tmp = `${FileSystem.cacheDirectory}${base}.download`;
  await FileSystem.deleteAsync(tmp, { idempotent: true });
  const res = await FileSystem.downloadAsync(apiUrl(path), tmp, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (res.status !== 200) {
    await FileSystem.deleteAsync(tmp, { idempotent: true });
    throw new Error(res.status === 429 ? "Too many downloads — please wait a moment and try again." : "The document could not be opened.");
  }
  const mime = (res.mimeType || res.headers?.["Content-Type"] || res.headers?.["content-type"] || "application/pdf").split(";")[0].trim();
  const target = `${FileSystem.cacheDirectory}${base}.${EXT[mime] || "pdf"}`;
  await FileSystem.deleteAsync(target, { idempotent: true });
  await FileSystem.moveAsync({ from: res.uri, to: target });
  if (!(await Sharing.isAvailableAsync())) throw new Error("This phone can't open the document here.");
  await Sharing.shareAsync(target, { mimeType: mime, UTI: mime === "application/pdf" ? "com.adobe.pdf" : undefined, dialogTitle: name });
}

/** The web's "Export to Excel" (src/lib/export.ts exportToCsv): the same CSV — a UTF-8 BOM so Excel reads ₹ and —,
 *  quoted cells where needed, blank for null, Yes/No for true/false — written to the app's cache and handed to the
 *  phone's share sheet (Excel, Drive, mail…). In the web preview it downloads like the web page. */
export type CsvColumn<T> = [header: string, value: (row: T) => unknown];
export async function shareCsv<T>(rows: T[], cols: CsvColumn<T>[], filename: string): Promise<void> {
  const cell = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v));
  const esc = (v: string) => (v.includes(",") || v.includes('"') || v.includes("\n") ? `"${v.replace(/"/g, '""')}"` : v);
  const text = [cols.map(([h]) => esc(h)).join(","), ...rows.map((r) => cols.map(([, f]) => esc(cell(f(r)))).join(","))].join("\n");
  const name = `${String(filename || "export").replace(/[^\w-]+/g, "_")}.csv`;
  if (typeof document !== "undefined" && typeof Blob !== "undefined" && !FileSystem.cacheDirectory) {
    const url = URL.createObjectURL(new Blob(["\uFEFF", text], { type: "text/csv;charset=utf-8;" }));
    const a = document.createElement("a"); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
    return;
  }
  const target = `${FileSystem.cacheDirectory}${name}`;
  await FileSystem.writeAsStringAsync(target, `\uFEFF${text}`, { encoding: FileSystem.EncodingType.UTF8 });
  if (!(await Sharing.isAvailableAsync())) throw new Error("This phone can't share the file here.");
  await Sharing.shareAsync(target, { mimeType: "text/csv", UTI: "public.comma-separated-values-text", dialogTitle: name });
}
