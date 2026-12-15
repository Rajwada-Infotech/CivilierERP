import { toast } from "sonner";
import { fetchWithAuth } from "@/lib/fetchWithAuth";

// Blueprint endpoints return base64 JSON rather than a raw file stream — the app's auth is a Bearer token attached
// only by fetchWithAuth's own header, so a plain <a href> straight to the API 401s with "No token provided". This
// fetches through fetchWithAuth, decodes the base64 into a Blob and opens that in a new tab.
export async function openBlueprintFrom(url: string) {
  try {
    const res = await fetchWithAuth(url);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || "Couldn't load blueprint");
    }
    const { mimeType, dataBase64 } = await res.json();
    const byteChars = atob(dataBase64);
    const bytes = new Uint8Array(byteChars.length);
    for (let i = 0; i < byteChars.length; i++) bytes[i] = byteChars.charCodeAt(i);
    const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mimeType || "application/octet-stream" }));
    window.open(blobUrl, "_blank", "noopener,noreferrer");
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
  } catch (err: any) {
    toast.error(err.message || "Couldn't open blueprint");
  }
}

export const BLUEPRINT_ACCEPT = ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png";
export const BLUEPRINT_MIME_TYPES = new Set(["application/pdf", "image/jpeg", "image/jpg", "image/png"]);
