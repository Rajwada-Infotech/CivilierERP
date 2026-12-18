import axios from "axios";
import { getToken } from "../utils/tokenStorage";
import { activityHeaders } from "@/lib/fetchWithAuth";
import { freshHeader, refreshAfterWrite } from "@/lib/queryClient";
import { forbiddenMessage, isRead, reportForbidden } from "@/lib/forbidden";

// Use relative /api path — the Vite dev proxy forwards to localhost:5000
// and production nginx rewrites /api → backend. Never rely on VITE_API_URL.
const api = axios.create({
  baseURL: "/api",
  withCredentials: true,
});

api.interceptors.request.use((config) => {
  const token = getToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  Object.assign(config.headers, activityHeaders());
  const method = (config.method || "get").toLowerCase();
  if (method === "get" || method === "head") Object.assign(config.headers, freshHeader());
  return config;
});

api.interceptors.response.use(
  (response) => {
    // A save: lists on screen read again (see lib/queryClient.ts refreshAfterWrite).
    const method = (response.config?.method || "get").toLowerCase();
    if (method !== "get" && method !== "head") refreshAfterWrite();
    return response;
  },
  async (error) => {
    const isLoginRoute = error.config?.url?.includes("/users/login");
    const isUsersListRoute = error.config?.url === "/users";
    // Only auto-redirect on 401 for authenticated routes — never for the login call itself — and only
    // when the token the request carried is still this tab's session and the server confirms it is
    // dead (a stray 401 from before a fresh login must not sign the new session out).
    if (error.response?.status === 401 && !isLoginRoute && !isUsersListRoute) {
      const sent = String(error.config?.headers?.Authorization || "").replace(/^Bearer /, "");
      if (sent && getToken() === sent) {
        const check = await fetch("/api/user-rights/my", { headers: { Authorization: `Bearer ${sent}` } }).catch((): null => null);
        if (check?.status === 401 && getToken() === sent) {
          sessionStorage.removeItem("token");
          sessionStorage.removeItem("user");
          window.location.href = "/login";
        }
      }
    }
    if (error.response?.status === 403 && !isRead(error.config?.method)) reportForbidden(forbiddenMessage(error.response.data));
    return Promise.reject(error);
  },
);

export default api;