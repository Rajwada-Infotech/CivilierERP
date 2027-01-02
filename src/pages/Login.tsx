// Sign in, drawn as one sheet. Left: the form (./login/LoginCard) over a title block (date, Android app, version).
// Right, on wide screens: an ink panel with the company's projects as a city going up (./login/Blueprint) over its
// figures, the two bottom strips on one line. The two halves talk: a failed sign-in flashes the cranes red, and
// signing in hands the site over, then the welcome wipes across the screen (HandoverCurtain) and uncovers the app.
// config holds the look.
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { MotionConfig } from "framer-motion";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { LOGIN_HANDOVER_KEY } from "@/contexts/auth.utils";
import { useAppVersion } from "@/hooks/useAppVersion";
import { SHEET_FRAME_CSS } from "@/components/sheet/Sheet";
import { fmtDate } from "@/lib/format";
import { LOGIN_CSS, type PublicStats } from "./login/config";
import { MobileBand, PlanFigures, PlanPanel } from "./login/Blueprint";
import { LoginCard } from "./login/LoginCard";
import { handover } from "@/components/HandoverCurtain";
import { useSignBackInShortcut } from "@/hooks/useGlobalShortcuts";

export default function Login() {
  const { appVersion } = useAppVersion();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [loginSuccess, setLoginSuccess] = useState(false);
  const [stats, setStats] = useState<PublicStats | null>(null);
  // Bumped on every failed sign-in, so the masterplan can flash its cranes.
  const [alertTick, setAlertTick] = useState(0);

  useEffect(() => {
    fetch("/api/public-stats")
      .then((r) => {
        if (!r.ok) throw new Error("stats unavailable");
        return r.json();
      })
      .then((d) => setStats(d))
      .catch(() => {
        /* keep null: the figures show as placeholders */
      });
  }, []);

  const { login, resumeSession, currentUser } = useAuth();
  const navigate = useNavigate();

  // Signing in holds this page for its handover (App's /login route checks the flag). Left behind by a reload in that
  // moment, the flag is cleared and a signed-in user goes on into the app.
  useEffect(() => {
    if (!sessionStorage.getItem(LOGIN_HANDOVER_KEY)) return;
    sessionStorage.removeItem(LOGIN_HANDOVER_KEY);
    if (currentUser) navigate("/", { replace: true });
    // Only on arriving at the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Where a signed-in user lands, and the welcome curtain over the way in — shared by signing in and Alt S I.
  const enterApp = (result: { role?: string; userId?: string; name?: string }) => {
    setLoginSuccess(true);
    const role = result.role;
    const uid = result.userId ?? "";
    // The Home URL carries the user's name, not their id (the page never reads it; it's only a label).
    const slug = (result.name || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    const to =
      role === "customer" ? `/customer-portal/${uid}`
        : role === "supplier" ? "/supplier"
        : role === "dba" ? `/dba/${uid}`
        : slug ? `/home/${slug}` : "/home";
    // The site tops out on the right, the welcome wipes across the whole screen, and the app opens under it
    // (the curtain uncovers it by itself).
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setTimeout(() => handover.cover(result.name || ""), still ? 0 : 550);
    setTimeout(() => {
      sessionStorage.removeItem(LOGIN_HANDOVER_KEY);
      navigate(to, { replace: true });
    }, still ? 600 : 1350);
  };

  // Alt, S then I: back into the session that Alt, S then O just left, with the same welcome as signing in.
  useSignBackInShortcut((token, user) => {
    if (isLoading || loginSuccess) return;
    sessionStorage.setItem(LOGIN_HANDOVER_KEY, "1");
    const result = resumeSession(token, user);
    if (result.success) enterApp(result);
    else sessionStorage.removeItem(LOGIN_HANDOVER_KEY);
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading) return;
    setError("");
    setIsLoading(true);
    sessionStorage.setItem(LOGIN_HANDOVER_KEY, "1");
    try {
      const result = await login(email, password);
      if (result.success) {
        enterApp(result);
      } else {
        sessionStorage.removeItem(LOGIN_HANDOVER_KEY);
        setError(result.error || "Invalid email or password.");
        setAlertTick((n) => n + 1);
        setIsLoading(false);
      }
    } catch (err) {
      sessionStorage.removeItem(LOGIN_HANDOVER_KEY);
      toast.error(err instanceof Error ? err.message : "Couldn't sign you in. Check your email and password, then try again.");
      setError("Unable to connect. Please check your connection and try again.");
      setAlertTick((n) => n + 1);
      setIsLoading(false);
    }
  };

  return (
    // reducedMotion="user": everything here holds still for anyone whose system asks for less motion.
    <MotionConfig reducedMotion="user">
      <div className="login-page bw-login-lift min-h-[100dvh] lg:h-[100dvh] lg:overflow-hidden w-full bg-background p-1.5 sm:p-2.5 flex relative">
        <style>{SHEET_FRAME_CSS + LOGIN_CSS}</style>

        <div className="sheet-frame sheet-in login-sheet flex-1 min-w-0 min-h-0 flex flex-col lg:grid lg:grid-cols-[minmax(420px,5fr)_7fr] lg:grid-rows-[minmax(0,1fr)_auto]">
          {/* Left: logo, then the form on its drawing board. */}
          <main className="relative flex-1 flex flex-col lg:min-h-0 lg:col-start-1 lg:row-start-1">
            <header className="px-6 sm:px-10 py-4 flex items-center gap-2.5 shrink-0" style={{ borderBottom: "1px solid var(--rule)" }}>
              <img src="/Civilier.png" alt="" width={30} height={30} className="object-contain bw-color-keep" style={{ width: 30, height: 30 }} />
              <span className="font-heading font-semibold text-base tracking-tight text-foreground">CivilierERP</span>
            </header>
            <MobileBand />
            <div className="flex-1 flex flex-col overflow-x-hidden lg:min-h-0 lg:overflow-y-auto">
              <div className="relative grow shrink-0 flex items-center justify-center overflow-hidden px-8 sm:px-12 py-[clamp(1.75rem,4vh,3rem)]">
                <LoginCard
                  email={email}
                  password={password}
                  error={error}
                  isLoading={isLoading}
                  loginSuccess={loginSuccess}
                  onEmail={(v) => {
                    setEmail(v);
                    setError("");
                  }}
                  onPassword={(v) => {
                    setPassword(v);
                    setError("");
                  }}
                  onSubmit={handleSubmit}
                  onNavigate={(path) => navigate(path)}
                />
              </div>
            </div>
          </main>

          {/* Left of the bottom strip: the sheet's title block. */}
          <footer className="lg:col-start-1 lg:row-start-2" style={{ borderTop: "1px solid var(--rule)" }}>
            <div className="ls-tb">
              <div>
                <p className="label">Date</p>
                <p className="figure ls-tb-v">{fmtDate(new Date())}</p>
              </div>
              <div>
                <p className="label">On your phone</p>
                <p className="ls-tb-v"><button type="button" onClick={() => navigate("/download-android-app")} className="ls-link">Get the Android app</button></p>
              </div>
              <div>
                <p className="label">Version</p>
                <p className="figure ls-tb-v">v{appVersion}</p>
              </div>
            </div>
          </footer>

          {/* Right, on wide screens: the masterplan, and the figures on the bottom strip. */}
          <section aria-label="The company's projects" className="ls-ink hidden lg:flex flex-col min-h-0 overflow-hidden lg:col-start-2 lg:row-start-1">
            <PlanPanel stats={stats} complete={loginSuccess} alert={alertTick} />
          </section>
          <div className="ls-ink hidden lg:block lg:col-start-2 lg:row-start-2">
            <PlanFigures stats={stats} />
          </div>
        </div>
      </div>
    </MotionConfig>
  );
}
