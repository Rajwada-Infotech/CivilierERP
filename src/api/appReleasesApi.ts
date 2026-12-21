import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/app-releases";

export interface AppRelease {
  id: number;
  appKey: string;
  packageName: string;
  versionCode: number;
  versionName: string | null;
  sizeBytes: number;
  sha256: string;
  md5: string;
  releaseNotes: string | null;
  mandatory: boolean;
  isCurrent: boolean;
  publishedBy: string | null;
  publishedAt: string;
  downloadPath: string;
}

export interface AppCatalogEntry {
  appKey: string;
  label: string;
  packageName: string;
  current: AppRelease | null;
}

async function handle<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as any).error || `HTTP ${res.status}`);
  return body as T;
}

export const getAppCatalog = () => fetchWithAuth(`${BASE}/catalog`).then((r) => handle<AppCatalogEntry[]>(r));

export const getAppReleases = (appKey?: string) =>
  fetchWithAuth(appKey ? `${BASE}?app=${encodeURIComponent(appKey)}` : BASE).then((r) => handle<AppRelease[]>(r));

/** What an "Update available" push reached: phones on an older build (targeted), and how many Expo accepted. */
export interface UpdateNotified {
  targeted: number;
  sent: number;
  failed: number;
}

export const publishAppRelease = (input: { appKey: string; file: File | null; buildUrl?: string; releaseNotes: string; mandatory: boolean; notify: boolean }) => {
  const form = new FormData();
  form.append("appKey", input.appKey);
  form.append("releaseNotes", input.releaseNotes);
  form.append("mandatory", input.mandatory ? "true" : "false");
  form.append("notify", input.notify ? "true" : "false");
  // A file, or the Expo build's APK link for the server to download (appReleases.js apkFromBuildLink).
  if (input.file) form.append("file", input.file);
  else if (input.buildUrl) form.append("buildUrl", input.buildUrl.trim());
  return fetchWithAuth(BASE, { method: "POST", body: form }).then((r) => handle<AppRelease & { notified: UpdateNotified | null }>(r));
};

/** Sends the current build's "Update available" push again to the phones still on an older one. */
export const notifyOutdatedPhones = (id: number) =>
  fetchWithAuth(`${BASE}/${id}/notify`, { method: "POST" }).then((r) => handle<{ notified: UpdateNotified }>(r));

export const updateAppRelease = (id: number, input: { releaseNotes: string; mandatory: boolean }) =>
  fetchWithAuth(`${BASE}/${id}`, { method: "PATCH", body: JSON.stringify(input) }).then((r) => handle<AppRelease>(r));
