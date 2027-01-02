// Records and the Personal Vault on the phone: a port of src/hooks/useRecords.ts and src/api/personalVaultApi.ts
// (web), against the same endpoints, plus the phone's way of opening, saving and picking files.
import { Platform } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as FileSystem from "expo-file-system/legacy";
import { Directory, File, Paths } from "expo-file-system";
import * as IntentLauncher from "expo-intent-launcher";
import * as Sharing from "expo-sharing";
import * as DocumentPicker from "expo-document-picker";
import { fetchWithAuth } from "@/services/fetchWithAuth";
import { getToken } from "@/services/authStorage";
import { APP_CLIENT } from "@/services/appSession";
import { apiUrl } from "@/utils/apiBase";

// A single attachment as returned by GET /api/records, already normalized across every source module (Ticket,
// Vehicle In/Out, GRN, Loan, Contract, Personal Vault; backend/routes/recordsRoutes.js).
export type UnifiedRecord = {
  /** Composite key: `${source}-${sourceId}` */
  id: string;
  source: string; // "ticket" | "vehicle" | "grn" | "loan-noc" | "loan-document" | "contract" | "personal"
  sourceId: number;
  module: string;
  docRef: string;
  docLabel: string;
  filename: string;
  mimeType: string;
  size: number;
  uploadedBy: string | null;
  uploadedAt: string;
  url: string; // streams the file from its original module's endpoint
  /** True when the source document was deleted and this file is in its 7-day grace window (Contract only). */
  pendingDeletion?: boolean;
  purgeAt?: string | null;
};

type RecordsPayload = { records: UnifiedRecord[]; failed: string[] };

const KEY = ["records"];

export function useRecords() {
  const queryClient = useQueryClient();
  const { data, isLoading, isFetching, error } = useQuery<RecordsPayload>({
    queryKey: KEY,
    queryFn: async () => {
      const res = await fetchWithAuth("/api/records");
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Failed to load records (${res.status})`);
      const rows: Omit<UnifiedRecord, "id">[] = Array.isArray(body) ? body : (body.data ?? []);
      return {
        records: rows.map((r) => ({ ...r, id: `${r.source}-${r.sourceId}` })),
        // Sources that failed on the server (the rest still load): shown, not swallowed.
        failed: Array.isArray(body.partialFailure) ? body.partialFailure : [],
      };
    },
    staleTime: 30_000,
  });
  return {
    records: data?.records ?? [],
    failedSources: data?.failed ?? [],
    loading: isLoading,
    fetching: isFetching,
    error: error ? (error as Error).message : null,
    refreshRecords: () => queryClient.invalidateQueries({ queryKey: KEY }),
  };
}

// ─── Personal Vault ─────────────────────────────────────────────────────────

const BASE = "/api/personal-vault";

export interface PersonalVaultFolder {
  FolderName: string;
  FileCount: number;
  TotalSize: number;
  LatestUploadedAt: string;
  HasPassword: boolean;
}

/** A file picked on the phone, copied into the cache under its own name so the upload carries that name. */
export type PickedFile = { uri: string; name: string; size: number };

async function handle<T = unknown>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data as T;
}

const vaultHeader = (vaultToken?: string | null): Record<string, string> => (vaultToken ? { "X-Vault-Token": vaultToken } : {});

export const getPersonalVaultFolders = async (): Promise<PersonalVaultFolder[]> => handle(await fetchWithAuth(`${BASE}/folders`));

function filesForm(folderName: string, files: PickedFile[], password?: string) {
  const form = new FormData();
  form.append("folderName", folderName);
  if (password) form.append("password", password);
  // expo-file-system's File is a real Blob, so it goes through expo/fetch's multipart encoder (RN's own fetch fails
  // a {uri,name,type} part on-device).
  for (const f of files) form.append("file", new File(f.uri) as unknown as Blob);
  return form;
}

export const uploadToPersonalVault = async (folderName: string, files: PickedFile[], password?: string) =>
  handle(await fetchWithAuth(`${BASE}/upload`, { method: "POST", body: filesForm(folderName, files, password), useExpoFetch: true }));

/** Files (add-more) into an already-existing, unlocked-if-protected folder. */
export const uploadMoreToPersonalVault = async (folderName: string, files: PickedFile[], vaultToken?: string | null) =>
  handle(await fetchWithAuth(`${BASE}/upload`, { method: "POST", body: filesForm(folderName, files), headers: vaultHeader(vaultToken), useExpoFetch: true }));

export const unlockPersonalVaultFolder = async (folderName: string, password: string): Promise<{ token: string }> =>
  handle(await fetchWithAuth(`${BASE}/folder/${encodeURIComponent(folderName)}/unlock`, { method: "POST", body: JSON.stringify({ password }) }));

export const setPersonalVaultFolderPassword = async (folderName: string, newPassword: string | null, vaultToken?: string | null): Promise<{ token: string | null }> =>
  handle(
    await fetchWithAuth(`${BASE}/folder/${encodeURIComponent(folderName)}/set-password`, {
      method: "POST",
      headers: vaultHeader(vaultToken),
      body: JSON.stringify({ newPassword }),
    }),
  );

export const resetPersonalVaultFolderPassword = async (folderName: string, accountPassword: string, newPassword: string | null): Promise<{ token: string | null }> =>
  handle(
    await fetchWithAuth(`${BASE}/folder/${encodeURIComponent(folderName)}/reset-password`, {
      method: "POST",
      body: JSON.stringify({ accountPassword, newPassword }),
    }),
  );

export const deletePersonalVaultFile = async (id: number, vaultToken?: string | null) =>
  handle(await fetchWithAuth(`${BASE}/${id}`, { method: "DELETE", headers: vaultHeader(vaultToken) }));

export const deletePersonalVaultFilesBulk = async (ids: number[], vaultToken?: string | null) =>
  handle(await fetchWithAuth(`${BASE}/bulk`, { method: "DELETE", headers: vaultHeader(vaultToken), body: JSON.stringify({ ids }) }));

export const deletePersonalVaultFolder = async (folderName: string, vaultToken?: string | null) =>
  handle(await fetchWithAuth(`${BASE}/folder/${encodeURIComponent(folderName)}`, { method: "DELETE", headers: vaultHeader(vaultToken) }));

// ─── Files on the phone ─────────────────────────────────────────────────────

const safeName = (name: string) => name.replace(/[\\/:*?"<>|]+/g, "_").slice(-120) || "file";

/** Downloads a record's file (signed in, with the vault token for a protected Personal Vault folder) into the cache. */
export async function downloadRecord(record: UnifiedRecord, vaultToken?: string | null): Promise<string> {
  const token = await getToken();
  const dir = `${FileSystem.cacheDirectory}records/${record.id}/`;
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
  const target = `${dir}${safeName(record.filename)}`;
  const res = await FileSystem.downloadAsync(apiUrl(record.url), target, {
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "X-Client": APP_CLIENT,
      ...(record.source === "personal" ? vaultHeader(vaultToken) : {}),
    },
  });
  if (res.status !== 200) {
    // The server answered with its error as JSON, which landed in the target file.
    const text = await FileSystem.readAsStringAsync(target).catch(() => "");
    await FileSystem.deleteAsync(target, { idempotent: true });
    let message = `HTTP ${res.status}`;
    try {
      message = JSON.parse(text)?.error || message;
    } catch {
      /* not JSON */
    }
    throw new Error(message);
  }
  return target;
}

/** Preview: the phone's own viewer: Quick Look on iOS, the app for the file's type on Android. Falls back to the share
 * sheet when nothing on the phone can show the type. */
export async function previewRecord(record: UnifiedRecord, vaultToken?: string | null) {
  const uri = await downloadRecord(record, vaultToken);
  const file = new File(uri);
  const mimeType = record.mimeType || undefined;
  if (await File.canPreview(file, { mimeType }).catch(() => false)) {
    await File.preview(file, { title: record.filename, mimeType });
    return;
  }
  if (Platform.OS === "android") {
    try {
      const contentUri = await FileSystem.getContentUriAsync(uri);
      await IntentLauncher.startActivityAsync("android.intent.action.VIEW", { data: contentUri, flags: 1, type: mimeType || "*/*" });
      return;
    } catch {
      // No app opens this type: the share sheet below.
    }
  }
  await Sharing.shareAsync(uri, { mimeType, dialogTitle: record.filename });
}

/** Download: the share sheet, where the file can be saved to the phone or Drive or sent on. */
export async function downloadAndShareRecord(record: UnifiedRecord, vaultToken?: string | null) {
  const uri = await downloadRecord(record, vaultToken);
  if (!(await Sharing.isAvailableAsync())) throw new Error("Saving files isn't available on this phone.");
  await Sharing.shareAsync(uri, { mimeType: record.mimeType || undefined, dialogTitle: `Save ${record.filename}` });
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** iOS hands a picture picked from Photos over as "unknown" / "unknown 2"; give it a name a person can tell apart
 * ("Photo 2026-12-31 11.04.jpeg"), keeping its extension. Real names are kept as they are. */
function readableName(name: string | undefined, mimeType: string | undefined, index: number): string {
  const n = (name || "").trim();
  const ext = (/\.[A-Za-z0-9]{1,8}$/.exec(n)?.[0] ?? (mimeType?.split("/")[1] ? `.${mimeType.split("/")[1]}` : "")).toLowerCase();
  if (n && !/^unknown( \d+)?(\.[A-Za-z0-9]{1,8})?$/i.test(n)) return n;
  const d = new Date();
  const stamp = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}.${pad2(d.getMinutes())}`;
  const kind = mimeType?.startsWith("image/") ? "Photo" : mimeType?.startsWith("video/") ? "Video" : "File";
  return `${kind} ${stamp}${index ? ` (${index + 1})` : ""}${ext}`;
}

/** Picks one or more files of any type, copied into a fresh cache folder under their own names. */
export async function pickFiles(): Promise<PickedFile[]> {
  const result = await DocumentPicker.getDocumentAsync({ type: "*/*", multiple: true, copyToCacheDirectory: true });
  if (result.canceled || !result.assets?.length) return [];
  const dir = new Directory(Paths.cache, `vault-upload-${Date.now()}`);
  dir.create({ intermediates: true, idempotent: true });
  return result.assets.map((a, i) => {
    const name = readableName(a.name, a.mimeType, i);
    const dest = new File(dir, safeName(name));
    new File(a.uri).copy(dest);
    return { uri: dest.uri, name, size: a.size ?? dest.size ?? 0 };
  });
}
