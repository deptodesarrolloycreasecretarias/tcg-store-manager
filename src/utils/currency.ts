// Moneda de la tienda (Configuración → Tienda). 1 crédito = 1 unidad de esta moneda.
// Debe coincidir con `SUPPORTED_CURRENCIES` en src-tauri/src/settings.rs.

export type CurrencyInfo = {
  code: string;
  name: string;
  /** Botones rápidos de "Recibido" en el punto de venta. */
  quick: number[];
  /** Billetes y monedas para contar la caja (de mayor a menor). */
  bills: number[];
  coins: number[];
};

export const CURRENCIES: CurrencyInfo[] = [
  { code: "MXN", name: "Peso mexicano", quick: [50, 100, 200, 500], bills: [1000, 500, 200, 100, 50, 20], coins: [20, 10, 5, 2, 1, 0.5] },
  { code: "USD", name: "Dólar estadounidense", quick: [5, 10, 20, 50], bills: [100, 50, 20, 10, 5, 1], coins: [1, 0.25, 0.1, 0.05, 0.01] },
  { code: "EUR", name: "Euro", quick: [5, 10, 20, 50], bills: [500, 200, 100, 50, 20, 10, 5], coins: [2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01] },
  { code: "COP", name: "Peso colombiano", quick: [10000, 20000, 50000, 100000], bills: [100000, 50000, 20000, 10000, 5000, 2000], coins: [1000, 500, 200, 100, 50] },
  { code: "CLP", name: "Peso chileno", quick: [2000, 5000, 10000, 20000], bills: [20000, 10000, 5000, 2000, 1000], coins: [500, 100, 50, 10] },
  { code: "PEN", name: "Sol peruano", quick: [10, 20, 50, 100], bills: [200, 100, 50, 20, 10], coins: [5, 2, 1, 0.5, 0.2, 0.1] },
  { code: "ARS", name: "Peso argentino", quick: [1000, 2000, 10000, 20000], bills: [20000, 10000, 2000, 1000, 500, 200, 100], coins: [] },
  { code: "GTQ", name: "Quetzal", quick: [10, 20, 50, 100], bills: [200, 100, 50, 20, 10, 5, 1], coins: [1, 0.5, 0.25, 0.1, 0.05] },
];

export const DEFAULT_CURRENCY = "MXN";

let current: CurrencyInfo = CURRENCIES[0];
let formatter = makeFormatter(current.code);
let symbol = symbolOf(formatter);

function makeFormatter(code: string) {
  return new Intl.NumberFormat("es-MX", { style: "currency", currency: code, currencyDisplay: "narrowSymbol", minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function symbolOf(f: Intl.NumberFormat): string {
  return f.formatToParts(0).find((p) => p.type === "currency")?.value ?? "$";
}

/** La llama BrandProvider al cargar la configuración pública. */
export function setCurrency(code: string | null | undefined) {
  const info = CURRENCIES.find((c) => c.code === code) ?? CURRENCIES[0];
  if (info.code === current.code) return;
  current = info;
  formatter = makeFormatter(info.code);
  symbol = symbolOf(formatter);
}

export const currency = (): CurrencyInfo => current;
export const currencySymbol = (): string => symbol;

/** "$150", "€12.5", "S/ 20". */
export function formatCurrency(n: number): string {
  return formatter.format(n);
}
