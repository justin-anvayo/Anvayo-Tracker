import { ArrowRight, BarChart3, Bell, Eye, EyeOff, KanbanSquare, Lock, Mail, Users } from "lucide-react";
import { BrandLockup } from "../components/Brand";
import { FormEvent, ReactNode, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { ApiError } from "../api";
import { useAuth } from "../auth";
import ThemeToggle from "../components/ThemeToggle";

// Test accounts only (local development; not in the production build). Never list real people here.
const DEMO_ACCOUNTS = [
  { email: "hr@example.com", label: "HR" },
  { email: "manager@example.com", label: "Manager" },
  { email: "projectadmin@example.com", label: "Project Admin" },
  { email: "qa@example.com", label: "QA" },
  { email: "viewer@example.com", label: "Viewer" },
];

export default function Login() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to="/" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await login(email, password);
      if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
      navigate((location.state as { from?: string })?.from ?? "/", { replace: true });
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? "Wrong email or password." : String((err as Error).message));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell title="Welcome back" subtitle="Log in to your workspace to continue.">
      <form onSubmit={submit} className="space-y-5">
        <div>
          <label className="label" htmlFor="email">Work email</label>
          <div className="relative">
            <Mail size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input id="email" type="email" className="input py-2.5 pl-10" placeholder="you@company.com" value={email}
              onChange={(e) => setEmail(e.target.value)} required autoFocus autoComplete="email" />
          </div>
        </div>
        <div>
          <label className="label" htmlFor="password">Password</label>
          <div className="relative">
            <Lock size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input id="password" type={show ? "text" : "password"} className="input py-2.5 pl-10 pr-10" placeholder="••••••••"
              value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
            <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-slate-400 hover:text-slate-700">
              {show ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
        </div>
        {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-red-200">{error}</p>}
        <button className="btn-primary w-full py-2.5 text-base" disabled={busy}>
          {busy ? "Logging in…" : <>Log in <ArrowRight size={18} /></>}
        </button>
        <p className="text-center text-xs text-slate-500">Forgot your password? Ask HR to resend your invite link.</p>
      </form>

      {import.meta.env.DEV && (
        <div className="mt-8 rounded-xl border border-dashed border-slate-300 p-4">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">Demo accounts · Demo@12345</p>
          <div className="flex flex-wrap gap-2">
            {DEMO_ACCOUNTS.map((a) => (
              <button key={a.email} type="button" className="chip cursor-pointer bg-slate-100 py-1 text-slate-700 hover:bg-brand-50 hover:text-brand-700"
                onClick={() => { setEmail(a.email); setPassword("Demo@12345"); }}>
                {a.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </AuthShell>
  );
}

function Logo({ light = false }: { light?: boolean }) {
  return <BrandLockup onDark={light} size="lg" />;
}

/** Split-screen frame shared by Login and Set password. */
export function AuthShell({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-screen bg-surface">
      {/* Brand panel */}
      <div className="theme-fixed relative hidden w-1/2 overflow-hidden bg-gradient-to-br from-[#2A1245] via-[#3D1F60] to-[#6E4A8E] p-12 text-white lg:flex lg:flex-col">
        <div className="absolute -left-24 -top-24 h-96 w-96 rounded-full bg-white/10 blur-3xl" />
        <div className="absolute -bottom-32 -right-20 h-[28rem] w-[28rem] rounded-full bg-[#9E74B2]/35 blur-3xl" />
        <div className="absolute inset-0 opacity-[0.07] [background-image:linear-gradient(white_1px,transparent_1px),linear-gradient(90deg,white_1px,transparent_1px)] [background-size:40px_40px]" />

        <div className="relative"><Logo light /></div>

        <div className="relative my-auto max-w-lg">
          <h2 className="text-4xl font-extrabold leading-tight tracking-tight xl:text-5xl">Plan, track and ship work — together.</h2>
          <p className="mt-4 text-lg text-[#E6D8EE]">Projects, boards, people and live updates in one place for your whole team.</p>

          <div className="relative mt-12 h-56">
            <div className="absolute left-0 top-0 w-64 animate-float rounded-2xl bg-white/95 p-4 text-slate-800 shadow-2xl">
              <div className="mb-3 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-500">WEB-42</span>
                <span className="chip bg-blue-50 text-blue-700"><span className="h-1.5 w-1.5 rounded-full bg-blue-500" />In Progress</span>
              </div>
              <p className="text-sm font-semibold">Payment checkout flow</p>
              <div className="mt-3 flex items-center justify-between">
                <div className="flex -space-x-2">
                  {["bg-pink-500", "bg-teal-500", "bg-amber-500"].map((c, i) => <span key={i} className={`h-6 w-6 rounded-full ring-2 ring-surface ${c}`} />)}
                </div>
                <div className="h-1.5 w-24 rounded-full bg-slate-100"><div className="h-full w-2/3 rounded-full bg-gradient-to-r from-brand-600 to-brand-400" /></div>
              </div>
            </div>
            <div className="absolute right-0 top-20 w-56 animate-float rounded-2xl bg-white/95 p-4 text-slate-800 shadow-2xl [animation-delay:-3s]">
              <p className="text-xs font-semibold text-slate-500">Resolved this week</p>
              <p className="mt-1 text-3xl font-bold">128 <span className="text-sm font-semibold text-emerald-600">+24%</span></p>
              <div className="mt-3 flex h-10 items-end gap-1.5">
                {[40, 65, 45, 80, 60, 95, 75].map((h, i) => (
                  <div key={i} className="flex-1 rounded-sm bg-gradient-to-t from-brand-600 to-brand-300" style={{ height: `${h}%` }} />
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="relative grid grid-cols-2 gap-4 text-sm text-[#E6D8EE] xl:grid-cols-4">
          {[[KanbanSquare, "Kanban boards"], [BarChart3, "Live dashboard"], [Bell, "Real-time alerts"], [Users, "Team directory"]].map(([Icon, text]) => {
            const I = Icon as typeof Users;
            return <div key={text as string} className="flex items-center gap-2"><I size={16} />{text as string}</div>;
          })}
        </div>
      </div>

      {/* Form panel */}
      <div className="relative flex w-full items-center justify-center p-6 sm:p-12 lg:w-1/2">
        <ThemeToggle className="absolute right-4 top-4" />
        <div className="w-full max-w-md animate-fade-in">
          <div className="mb-10 lg:hidden"><Logo /></div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">{title}</h1>
          {subtitle && <p className="mb-8 mt-2 text-slate-500">{subtitle}</p>}
          {children}
          <p className="mt-10 text-center text-xs text-slate-400">© {new Date().getFullYear()} Anvayo · Internal use only</p>
        </div>
      </div>
    </div>
  );
}
