import { Moon, Sun } from "lucide-react";
import { useTheme } from "../theme";

/** Sun/moon button: switches between light and dark. */
export default function ThemeToggle({ className = "" }: { className?: string }) {
  const { resolved, toggle } = useTheme();
  const dark = resolved === "dark";
  return (
    <button onClick={toggle} aria-label={dark ? "Switch to light mode" : "Switch to dark mode"} title={dark ? "Light mode" : "Dark mode"}
      className={`relative h-9 w-9 overflow-hidden rounded-full text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 ${className}`}>
      <Sun size={19} className={`absolute inset-0 m-auto transition-all duration-300 ${dark ? "rotate-0 scale-100 opacity-100" : "-rotate-90 scale-50 opacity-0"}`} />
      <Moon size={19} className={`absolute inset-0 m-auto transition-all duration-300 ${dark ? "rotate-90 scale-50 opacity-0" : "rotate-0 scale-100 opacity-100"}`} />
    </button>
  );
}
