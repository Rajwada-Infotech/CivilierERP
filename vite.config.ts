import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import net from "net";
import fs from "fs";

// Dev proxy while the backend restarts (nodemon restarts it on every backend file change, e.g. after a pull):
//  - GET / HEAD requests wait for it (its port is checked every 500 ms, for up to 20 s) and are then sent once, so a
//    page loading mid-restart just takes a moment longer instead of failing;
//  - anything else (a save) gets a 503 with a plain message rather than a bare 502, since its body can't be replayed;
//  - the log says once that the backend is down and once that it's back, instead of a stack trace per request.
// Vite adds its own error listener after `configure` (it logs every failure and answers 502); ours replaces it.
type ProxyLike = {
  on: (event: string, fn: (...args: any[]) => void) => unknown;
  web: (req: any, res: any, opts?: any) => void;
};
const CHECK_EVERY_MS = 500;
const WAIT_UP_TO_MS = 20_000;
let backendDown = false;

function portOpen(target: string): Promise<boolean> {
  const u = new URL(target);
  return new Promise((resolve) => {
    const sock = net.connect({ host: u.hostname === "localhost" ? "127.0.0.1" : u.hostname, port: Number(u.port || 80) });
    const done = (ok: boolean) => { sock.destroy(); resolve(ok); };
    sock.setTimeout(1000, () => done(false));
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });
}
async function waitForBackend(target: string, isGone: () => boolean): Promise<boolean> {
  const until = Date.now() + WAIT_UP_TO_MS;
  while (Date.now() < until && !isGone()) {
    if (await portOpen(target)) return true;
    await new Promise((r) => setTimeout(r, CHECK_EVERY_MS));
  }
  return false;
}

function gracefulProxy(target: string) {
  return (proxy: ProxyLike) => {
    const on = proxy.on.bind(proxy);
    let ours = false;
    proxy.on = (event: string, fn: (...args: any[]) => void) => (event === "error" && ours ? proxy : on(event, fn));
    on("error", async (err: NodeJS.ErrnoException, req: any, res: any) => {
      const down = err.code === "ECONNREFUSED" || err.code === "ECONNRESET" || err.code === "ECONNABORTED";
      if (!down) console.error("[proxy error]", req?.url, err.message);
      else if (!backendDown) {
        backendDown = true;
        console.log(`[proxy] backend at ${target} is not answering (restarting?) - holding page requests until it is back`);
      }
      // WebSocket upgrade: res is the socket; the client (socket.io) reconnects by itself.
      if (!res || typeof res.writeHead !== "function") {
        res?.end?.();
        return;
      }
      if (res.headersSent || res.writableEnded) return;
      const method = String(req?.method || "GET").toUpperCase();
      if (down && (method === "GET" || method === "HEAD") && !req.__proxyRetried) {
        req.__proxyRetried = true;
        if (await waitForBackend(target, () => res.writableEnded || req.socket?.destroyed)) {
          if (backendDown) {
            backendDown = false;
            console.log("[proxy] backend is back");
          }
          proxy.web(req, res);
          return;
        }
      }
      if (res.headersSent || res.writableEnded) return;
      res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "2" });
      res.end(JSON.stringify({ error: "The server is restarting. Try again in a moment." }));
    });
    ours = true;
  };
}

// The project folder as Windows actually spells it. Started from a differently-cased path (e.g. "...\desktop\..."),
// Vite served some files twice - once as /src/..., once as /@fs/<other casing>/... - so modules like AuthContext existed
// twice and the page crashed ("useAuth must be used inside AuthProvider").
const ROOT = fs.realpathSync.native(import.meta.dirname);

// https://vitejs.dev/config/
/** A chunk-group test matching modules of the named packages ("d3-*" matches every d3-… package). */
function nm(...pkgs: string[]) {
  const names = pkgs.map((p) => p.replace(/[.+?^${}()|[\]\\/]/g, "\\$&").replace(/\*/g, "[^\\\\/]*")).join("|");
  const re = new RegExp(`[\\\\/]node_modules[\\\\/](?:${names})[\\\\/]`);
  return (id: string) => re.test(id);
}

/** The package manager that started Vite ("bun", "npm", ...), as Vite itself works it out. */
const PACKAGE_MANAGER = (process.env.npm_config_user_agent?.split(" ")[0].split("/")[0] || "npm").replace(/[^a-z]/gi, "");

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ROOT, "");
  const backendUrl = env.VITE_BACKEND_URL || "http://localhost:5000";
  return {
  root: ROOT,
  // One dependency cache per package manager. Vite re-bundles every dependency (~6 s) when "the lockfile changed", and
  // it reads the lockfile of whichever manager started it (bun.lock under bun, package-lock under npm): with one shared
  // cache, every switch between `bun run dev` and `npm run dev` threw the other's cache away.
  cacheDir: `node_modules/.vite${PACKAGE_MANAGER === "npm" ? "" : `-${PACKAGE_MANAGER}`}`,
  server: {
    host: "::",
    port: 8080,
    hmr: {
      overlay: false,
    },
    proxy: {
      "/api": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
        ws: true,
        // Was 0 (infinite) — a backend restart mid-request left the proxy
        // holding a dead socket that never errored out, so every request
        // through it hung forever instead of failing fast. 30s is generous
        // enough for slow reports/exports but still bounded.
        timeout: 30_000,
        proxyTimeout: 30_000,
        configure: gracefulProxy(backendUrl),
      },
      "/socket.io": {
        target: backendUrl,
        changeOrigin: true,
        ws: true,
        secure: false,
        configure: gracefulProxy(backendUrl),
      },
    },
  },
  plugins: [react()],
  build: {
    // Raise the warning threshold slightly — jspdf/html2canvas are
    // intentionally large and can't be split further without async imports.
    chunkSizeWarningLimit: 600,

    rollupOptions: {
      output: {
        // Vendor chunks as prioritised groups. A group also takes in the packages its own packages import, so
        // the core runtime (React, router, query) is claimed first: with plain manualChunks React landed inside
        // the charts chunk and every page, the landing page included, downloaded recharts and jsPDF to get it.
        // Icon packs are split in two (see the icon groups below): one group per pack put every icon used
        // anywhere on the first page.
        codeSplitting: {
          groups: [
            {
              name: "vendor-framework",
              priority: 100,
              // Also the small helpers everything shares: Vite's preload helper (every lazy page) and prop-types /
              // react-is. Left ungrouped they were taken in by jsPDF and recharts, which then loaded up front.
              test: (id: string) =>
                id.includes("vite/preload-helper") ||
                nm("react", "react-dom", "scheduler", "react-router", "react-router-dom", "@remix-run", "@tanstack", "prop-types", "react-is", "object-assign")(id),
            },
            // Icons: the few the first page draws ride with it; every other icon of a pack shares one file,
            // fetched with the first page that uses any of them.
            { name: "icons-initial", priority: 95, tags: ["$initial"], test: nm("lucide-react", "iconsax-react") },
            { name: "vendor-lucide", priority: 94, test: nm("lucide-react") },
            { name: "vendor-iconsax", priority: 94, test: nm("iconsax-react") },
            { name: "vendor-radix", priority: 90, test: nm("@radix-ui") },
            { name: "vendor-ui-utils", priority: 90, test: nm("sonner", "cmdk", "vaul", "embla-carousel", "embla-carousel-react", "tailwind-merge", "class-variance-authority", "clsx") },
            { name: "vendor-http", priority: 90, test: nm("axios") },
            { name: "vendor-socketio", priority: 90, test: nm("socket.io-client", "engine.io-client", "@socket.io", "socket.io-parser", "engine.io-parser") },
            { name: "vendor-motion", priority: 80, test: nm("framer-motion", "motion-dom", "motion-utils") },
            { name: "vendor-dates", priority: 80, test: nm("date-fns", "date-fns-jalali", "react-day-picker") },
            { name: "vendor-forms", priority: 80, test: nm("react-hook-form", "@hookform", "zod") },
            // Page-only heavy libraries: downloaded by the pages that use them, never up front.
            { name: "vendor-jspdf", priority: 50, test: nm("jspdf", "jspdf-autotable") },
            { name: "vendor-html2canvas", priority: 50, test: nm("html2canvas") },
            { name: "vendor-react-pdf", priority: 50, test: nm("@react-pdf") },
            { name: "vendor-pdf-support", priority: 50, test: nm("fontkit", "hyphen", "linebreak", "png-js", "unicode-properties", "yoga-layout") },
            { name: "vendor-export-utils", priority: 50, test: nm("dompurify", "fflate") },
            { name: "vendor-charts", priority: 50, test: nm("recharts", "victory-vendor", "d3-*") },
            { name: "vendor-xlsx", priority: 50, test: nm("xlsx") },
            { name: "vendor-maps", priority: 50, test: nm("leaflet", "react-leaflet", "@react-leaflet") },
            { name: "vendor-konva", priority: 50, test: nm("konva", "react-konva", "react-reconciler") },
            // pdf.js: draws PDF layout drawings onto the markup canvas (src/lib/pdfFirstPage.ts).
            { name: "vendor-pdfjs", priority: 50, test: nm("pdfjs-dist") },
            // canvg and what it brings (jspdf's html / svg rendering).
            { name: "vendor-canvg", priority: 50, test: nm("canvg", "core-js", "stackblur-canvas", "svg-pathdata", "rgbcolor") },
            // Everything else in node_modules.
            { name: "vendor-misc", priority: 10, test: (id: string) => /[\\/]node_modules[\\/]/.test(id) },
          ],
        },
      },
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(ROOT, "./src"),
    },
  },
};
});
