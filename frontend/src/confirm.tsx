// App-wide confirmation dialog. Use instead of window.confirm():
//   const confirm = useConfirm();
//   if (await confirm({ title: "Delete WEB-12?", tone: "danger", confirmText: "Delete" })) remove();
import { AlertTriangle, HelpCircle, Info } from "lucide-react";
import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";

export interface ConfirmOptions {
  title: string;
  message?: ReactNode;
  confirmText?: string;
  cancelText?: string;
  /** danger = destructive (red), warning = amber, default = brand */
  tone?: "danger" | "warning" | "default";
}

type Ask = (opts: ConfirmOptions) => Promise<boolean>;
const Ctx = createContext<Ask | null>(null);

const TONES = {
  danger: { icon: AlertTriangle, ring: "bg-red-50 text-red-600 ring-8 ring-red-50/50", btn: "bg-red-600 text-white shadow-sm shadow-red-600/30 hover:bg-red-700" },
  warning: { icon: HelpCircle, ring: "bg-amber-50 text-amber-600 ring-8 ring-amber-50/50", btn: "bg-amber-500 text-white shadow-sm shadow-amber-500/30 hover:bg-amber-600" },
  default: { icon: Info, ring: "bg-brand-50 text-brand-600 ring-8 ring-brand-50/50", btn: "bg-gradient-to-b from-brand-500 to-brand-600 text-white shadow-sm shadow-brand-600/30 hover:from-brand-600 hover:to-brand-700" },
};

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOptions & { resolve: (v: boolean) => void }) | null>(null);
  const [leaving, setLeaving] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);

  const ask = useCallback<Ask>((opts) => new Promise((resolve) => {
    restoreFocus.current = document.activeElement as HTMLElement;
    setLeaving(false);
    setState({ ...opts, resolve });
  }), []);

  const close = useCallback((result: boolean) => {
    if (!state) return;
    setLeaving(true);
    const { resolve } = state;
    window.setTimeout(() => {
      setState(null);
      resolve(result);
      restoreFocus.current?.focus?.();
    }, 120);
  }, [state]);

  useEffect(() => {
    if (!state) return;
    // Destructive actions focus "Cancel" so a stray Enter doesn't delete anything.
    (state.tone === "danger" ? cancelRef : okRef).current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(false); }
      if (e.key === "Tab") {
        // keep focus inside the dialog
        const els = [cancelRef.current, okRef.current].filter(Boolean) as HTMLElement[];
        const i = els.indexOf(document.activeElement as HTMLElement);
        e.preventDefault();
        els[(i + (e.shiftKey ? -1 : 1) + els.length) % els.length]?.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [state, close]);

  const tone = TONES[state?.tone ?? "default"];
  const Icon = tone.icon;

  return (
    <Ctx.Provider value={ask}>
      {children}
      {state && (
        <div className={`fixed inset-0 z-[200] flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm transition-opacity duration-150 ${leaving ? "opacity-0" : "animate-[dropdown-in_150ms_ease-out]"}`}
          onMouseDown={() => close(false)}>
          <div role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby={state.message ? "confirm-message" : undefined}
            onMouseDown={(e) => e.stopPropagation()}
            className={`w-full max-w-md rounded-2xl border border-slate-200 bg-surface p-6 shadow-2xl transition-all duration-150 ${leaving ? "scale-95 opacity-0" : "animate-[confirm-in_180ms_cubic-bezier(.2,1.2,.4,1)]"}`}>
            <div className="flex gap-4">
              <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${tone.ring}`}><Icon size={22} /></span>
              <div className="min-w-0 pt-1">
                <h2 id="confirm-title" className="text-lg font-semibold text-slate-900">{state.title}</h2>
                {state.message && <div id="confirm-message" className="mt-1.5 text-sm leading-relaxed text-slate-600">{state.message}</div>}
              </div>
            </div>
            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button ref={cancelRef} className="btn-secondary" onClick={() => close(false)}>{state.cancelText ?? "Cancel"}</button>
              <button ref={okRef} className={`btn ${tone.btn}`} onClick={() => close(true)}>{state.confirmText ?? "Confirm"}</button>
            </div>
          </div>
        </div>
      )}
    </Ctx.Provider>
  );
}

export function useConfirm() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useConfirm must be used inside ConfirmProvider");
  return ctx;
}
