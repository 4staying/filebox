// Source baseline: farion1231/cc-switch v4.0.67 (commit 60e977cdca622636e9b0a7400de2b8a85625a070); USD money formatting hook replacing cc-switch currency settings hook.
// Filebox custom compatibility module (browser + theme tokens, no Tauri/Radix/Tailwind/cc-switch settings).
// <FILEBOX_SPECIFIC_CODE>
// 
// </FILEBOX_SPECIFIC_CODE>
function parseUsd(usd: unknown): number | null {
  const n = typeof usd === "number" ? usd : typeof usd === "string" ? Number(usd) : NaN;
  return Number.isFinite(n) ? n : null;
}

export function useMoneyFormat() {
  return {
    currency: "USD",
    rate: 1,
    money: (usd: unknown, digits = 2, fallback = "$0.00") => {
      const n = parseUsd(usd);
      return n == null ? fallback : "$" + n.toFixed(digits);
    },
    moneyCompact: (usd: number) => {
      const n = parseUsd(usd);
      if (n == null) return "$0.00";
      if (Math.abs(n) >= 1000) return "$" + (n / 1000).toFixed(1) + "K";
      return "$" + n.toFixed(2);
    },
    moneyShort: (usd: unknown) => {
      const n = parseUsd(usd);
      return n == null ? "$0" : "$" + n.toFixed(2);
    },
    moneyTick: (usd: unknown) => {
      const n = parseUsd(usd);
      return n == null ? "$0" : "$" + n.toFixed(1);
    },
    usdHint: (_usd: unknown, _digits = 6): string | undefined => undefined,
    moneyTitle: (usd: unknown, digits = 2) => {
      const n = parseUsd(usd);
      return n == null ? "$0.00" : "$" + n.toFixed(digits);
    },
  };
}
// <FILEBOX_SPECIFIC_CODE></FILEBOX_SPECIFIC_CODE>
