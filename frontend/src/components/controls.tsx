// Material-style form controls: Switch and Checkbox.
import { Check } from "lucide-react";
import { ReactNode, useId } from "react";

export function Switch({ checked, onChange, disabled, label, size = "md" }: {
  checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string; size?: "sm" | "md";
}) {
  const track = size === "sm" ? "h-5 w-9" : "h-6 w-11";
  const thumb = size === "sm" ? "h-4 w-4" : "h-5 w-5";
  const shift = size === "sm" ? "translate-x-4" : "translate-x-5";
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`group relative inline-flex shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors duration-200 outline-none
        focus-visible:ring-4 focus-visible:ring-brand-100 disabled:cursor-not-allowed disabled:opacity-50 ${track}
        ${checked ? "bg-brand-600" : "bg-slate-300"}`}>
      <span className={`flex items-center justify-center rounded-full bg-white shadow-md transition-transform duration-200 ease-[cubic-bezier(.3,1.4,.6,1)]
        group-active:scale-90 ${thumb} ${checked ? shift : "translate-x-0"}`}>
        {checked && <Check size={size === "sm" ? 10 : 12} strokeWidth={3.5} className="text-brand-600" />}
      </span>
    </button>
  );
}

export function Checkbox({ checked, onChange, label, description, disabled }: {
  checked: boolean; onChange: (v: boolean) => void; label: ReactNode; description?: ReactNode; disabled?: boolean;
}) {
  const id = useId();
  return (
    <label htmlFor={id} className={`group inline-flex items-start gap-2.5 text-sm ${disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}>
      <span className="relative mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center">
        {/* Material ripple halo */}
        <span className="absolute -inset-2 rounded-full bg-brand-500/0 transition group-hover:bg-brand-500/10 group-active:bg-brand-500/20" />
        <input id={id} type="checkbox" className="peer sr-only" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <span className={`relative flex h-5 w-5 items-center justify-center rounded-md border-2 transition-all duration-150
          peer-focus-visible:ring-4 peer-focus-visible:ring-brand-100
          ${checked ? "border-brand-600 bg-brand-600" : "border-slate-300 bg-surface group-hover:border-brand-500"}`}>
          <Check size={13} strokeWidth={3.5} className={`text-white transition-all duration-150 ${checked ? "scale-100 opacity-100" : "scale-50 opacity-0"}`} />
        </span>
      </span>
      <span>
        <span className="font-medium text-slate-700">{label}</span>
        {description && <span className="block text-xs text-slate-500">{description}</span>}
      </span>
    </label>
  );
}
