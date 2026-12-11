// RN port of src/lib/fetchWithAuth.ts. Same contract (Bearer token, 401/403
// handling, ApiError), adapted for two things the web version leans on that
// don't exist here: localStorage/sessionStorage (-> expo-secure-store,
// async) and window.location.href (-> sessionEvents, consumed by
// AuthContext).
import { apiUrl } from "@/utils/apiBase";
import { getToken, clearAuthStorage } from "./authStorage";
import { emitSessionExpired } from "./sessionEvents";
import { APP_CLIENT, appSessionId } from "./appSession";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export interface FetchWithAuthOptions extends RequestInit {
  skipActivityLog?: boolean;
}

// A Promise (not a boolean) so concurrent 401s share the same in-flight
// clear+emit instead of racing: two requests can both observe the flag
// unset before either sets it, but only the assignment below is
// synchronous — the awaited work happens inside it, so the second request
// always sees the first's in-progress promise, not a stale flag.
let sessionExpiredFlow: Promise<void> | null = null;

export async function fetchWithAuth(
  url: string,
  options: FetchWithAuthOptions = {},
): Promise<Response> {
  const { skipActivityLog, ...fetchOptions } = options;
  const token = await getToken();

  if (sessionExpiredFlow) {
    if (token) {
      sessionExpiredFlow = null;
    } else {
      throw new ApiError("Authentication redirect in progress.", 401);
    }
  }

  const isFormData =
    typeof FormData !== "undefined" && fetchOptions.body instanceof FormData;

  let response: Response;
  try {
    response = await fetch(apiUrl(url), {
      ...fetchOptions,
      headers: {
        ...(!isFormData ? { "Content-Type": "application/json" } : {}),
        ...(fetchOptions.headers || {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(skipActivityLog ? { "X-Skip-Activity-Log": "1" } : {}),
        // Which app and session this is, for the Activity Browser (see ./appSession).
        "X-Client": APP_CLIENT,
        ...(token ? { "X-Session-Id": appSessionId() } : {}),
      },
    });
  } catch (err: unknown) {
    if (err instanceof Error && err.name === "AbortError") throw err;
    console.error("Network error:", err);
    throw new Error("Can't reach the server. Check your internet connection and try again.");
  }

  // A login call's own 401 (staff or customer) ("Invalid credentials") / 403 ("User inactive") are
  // answers, not an expired session -- hand them back so AuthContext.login()
  // can surface the server's real message. Changing one's password is the same: its 401 means "Current password is
  // incorrect" (backend/routes/userProfile.js), 403 "managed by HR".
  if (/^\/?api\/(users|crm-portal)\/login(\?|$)/.test(url)) return response;
  if (/^\/?api\/user-profile\/\d+\/change-password$/.test(url)) return response;

  if (response.status === 401) {
    if (!sessionExpiredFlow) {
      sessionExpiredFlow = (async () => {
        try {
          await clearAuthStorage();
          emitSessionExpired();
        } finally {
          sessionExpiredFlow = null;
        }
      })();
    }
    await sessionExpiredFlow;
    throw new ApiError("Your session has ended. Sign in again to continue.", response.status);
  }

  if (response.status === 403) {
    throw new ApiError(
      "You don't have permission for this. Ask your admin for access if you need it.",
      response.status,
    );
  }

  return response;
}
