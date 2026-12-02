/**
 * Anvayo Tracker brand. The book mark is a vector redraw of the Anvayo logo (public/brand/anvayo-logo.png);
 * the "anvayo" lettering is the original artwork, used as a mask so it can take any colour (purple on light,
 * white on the dark sidebar). Brand colours: deep #3D1F60, mid #9E74B2, light #C19FCA.
 */
export const BRAND = { deep: "#3D1F60", mid: "#9E74B2", light: "#C19FCA" } as const;

// Paths in the original logo's coordinate space (x 365–1325, y 0–691).
const RAY_LEFT = "M672 92 700 63 777 147 762 163Z";
const RAY_MID = "M825 0H865L857 118H833Z";
const RAY_RIGHT = "M914 148 990 63 1018 92 930 163Z";
const PAGE_LEFT = "M557 137 773 242Q817 264 817 312V563L600 458Q557 437 557 388V240L757 336V315Q757 296 737 285L557 197Z";
const PAGE_RIGHT = "M1133 137 917 242Q873 264 873 312V563L1090 458Q1133 437 1133 388V240L933 336V315Q933 296 953 285L1133 197Z";
const TRAY = "M518 359 374 429Q365 434 365 445T374 461L845 691 1316 461Q1325 456 1325 445T1316 429L1172 359V390Q1172 408 1167 424L1205 442Q1208 445 1205 448L845 624 485 448Q482 445 485 442L523 424Q518 408 518 390Z";

type MarkTone = "color" | "white";

/** The open-book mark alone. `white` is for coloured or dark backgrounds and notification badges. */
export function BookMark({ size = 32, tone = "color", className = "" }: { size?: number; tone?: MarkTone; className?: string }) {
  const c = tone === "white"
    ? { deep: "#fff", mid: "#fff", light: "rgba(255,255,255,.75)", page: "rgba(255,255,255,.9)" }
    : { deep: BRAND.deep, mid: BRAND.mid, light: BRAND.light, page: BRAND.mid };
  return (
    <svg viewBox="345 -10 1000 712" width={size} height={size * 0.712} className={className} role="img" aria-label="Anvayo">
      <path d={RAY_LEFT} fill={c.light} />
      <path d={RAY_MID} fill={c.mid} />
      <path d={RAY_RIGHT} fill={c.deep} />
      <path d={PAGE_LEFT} fill={c.page} />
      <path d={PAGE_RIGHT} fill={c.page} />
      <path d={TRAY} fill={c.deep} />
    </svg>
  );
}

/** The mark on a white rounded tile: the app icon look, readable on any background (incl. the dark sidebar). */
export function AppTile({ size = 36 }: { size?: number }) {
  return (
    <span className="flex shrink-0 items-center justify-center rounded-xl bg-white shadow-sm ring-1 ring-black/5"
      style={{ width: size, height: size, borderRadius: size * 0.28 }}>
      <BookMark size={size * 0.74} />
    </span>
  );
}

/** "anvayo" in the original lettering, in any colour (currentColor). */
export function Wordmark({ height = 18, className = "" }: { height?: number; className?: string }) {
  const mask = "url(/brand/anvayo-wordmark.png) center / contain no-repeat";
  return (
    <span role="img" aria-label="anvayo" className={`inline-block bg-current ${className}`}
      style={{ height, width: height * 4.73, WebkitMask: mask, mask }} />
  );
}

/** Tile + "anvayo" + "Tracker": the product logo used in the app shell and on the sign-in screens. */
export function BrandLockup({ onDark = false, size = "md" }: { onDark?: boolean; size?: "md" | "lg" }) {
  const lg = size === "lg";
  return (
    <span className="flex items-center gap-2.5" aria-label="Anvayo Tracker">
      <AppTile size={lg ? 42 : 36} />
      <span className="flex flex-col leading-none">
        <Wordmark height={lg ? 21 : 17} className={onDark ? "text-white" : "text-[#3D1F60] dark:text-white"} />
        <span className={`mt-1.5 text-[11px] font-semibold uppercase tracking-[0.22em] ${onDark ? "text-[#C19FCA]" : "text-[#9E74B2]"}`}>Tracker</span>
      </span>
    </span>
  );
}
