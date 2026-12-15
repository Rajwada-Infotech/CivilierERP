import { useEffect } from "react";
import { isUserBusy, trackUserActivity } from "@/lib/userBusy";
import { autoReload } from "@/lib/autoReload";

const CHECK_MS = 60_000;
const SETTLE_MS = 4_000;

const entryScript = (html: string) => /<script[^>]+type="module"[^>]+src="([^"]+)"/i.exec(html)?.[1] ?? null;

/**
 * After a new build goes live, an open tab keeps running the old one until it reloads. This reloads it - but only
 * when the person is not working (see isUserBusy: no dialog, pop-up or form route open, no focused field, no typing
 * in the last two minutes, no tap / click / key in the last 30 seconds). A form waits until it is saved and closed
 * (the same check keeps running).
 */
export function NewBuildWatcher() {
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    trackUserActivity();
    let current: string | null = null;
    let stale = false;

    const check = async () => {
      try {
        const res = await fetch("/index.html", { cache: "no-store" });
        if (!res.ok) return;
        const latest = entryScript(await res.text());
        if (!latest) return;
        if (current === null) current = latest;
        else if (latest !== current) stale = true;
      } catch {
        /* offline or mid-deploy: try again next time */
      }
    };

    const first = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute("src");
    current = first ?? null;
    const poll = window.setInterval(() => { if (!stale && !document.hidden) void check(); }, CHECK_MS);
    const settle = window.setInterval(() => { if (stale && !isUserBusy()) autoReload(); }, SETTLE_MS);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(settle);
    };
  }, []);

  return null;
}
