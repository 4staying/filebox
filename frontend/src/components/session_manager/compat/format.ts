// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); number and token formatting helpers (English locale only).
// Filebox custom compatibility module (browser + theme tokens, no Tauri/Radix/Tailwind/cc-switch settings).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
export function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function getLocaleFromLanguage(_language?: string): string {
  return "en-US";
}

export function getResolvedLang(i18n?: { resolvedLanguage?: string; language?: string } | string): string {
  if (typeof i18n === "string") return i18n || "en";
  return i18n?.resolvedLanguage || i18n?.language || "en";
}

export function fmtInt(value: unknown, locale = "en-US"): string {
  const n = parseFiniteNumber(value);
  return n == null ? "0" : new Intl.NumberFormat(locale).format(Math.round(n));
}

export function formatTokensCompact(value: unknown, locale = "en-US"): string {
  const num = parseFiniteNumber(value);
  if (num == null) return "--";
  const abs = Math.abs(num);
  if (abs < 10_000) return new Intl.NumberFormat(locale).format(Math.round(num));
  const units: Array<[number, string]> = [[1e9, "B"], [1e6, "M"], [1e3, "K"]];
  for (let i = 0; i < units.length; i++) {
    const [size, suffix] = units[i];
    if (abs >= size) {
      const scaled = Number((num / size).toPrecision(3));
      if (Math.abs(scaled) >= 1000 && i > 0) {
        const [biggerSize, biggerSuffix] = units[i - 1];
        return String(Number((num / biggerSize).toPrecision(3))) + biggerSuffix;
      }
      return String(scaled) + suffix;
    }
  }
  return String(num);
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
