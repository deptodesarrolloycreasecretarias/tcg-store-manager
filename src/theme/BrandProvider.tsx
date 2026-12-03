import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { CssBaseline, ThemeProvider } from "@mui/material";
import { useQuery } from "@tanstack/react-query";
import { api, qk } from "../api/endpoints";
import type { PublicSettings } from "../api/types";
import { BRAND, createAppTheme } from "./theme";
import { setCurrency } from "../utils/currency";

type ColorPreview = { primaryColor: string; secondaryColor: string } | null;

type BrandCtx = {
  storeName: string;
  /** Ciudad de la tienda ("" si no se configuró). */
  storeCity: string;
  /** Código ISO de la moneda de la tienda. */
  currency: string;
  primaryColor: string;
  secondaryColor: string;
  /** Logo subido por la tienda (object URL) o null para usar el genérico. */
  logoUrl: string | null;
  logoVersion: string | null;
  /** Sobrescribe temporalmente los colores (vista previa en Configuración). */
  setPreview: (p: ColorPreview) => void;
};

const Ctx = createContext<BrandCtx | null>(null);

const DEFAULTS: PublicSettings = {
  storeName: "TCG Store Manager",
  primaryColor: BRAND.red,
  secondaryColor: BRAND.blue,
};

export function BrandProvider({ children }: { children: ReactNode }) {
  const { data } = useQuery({
    queryKey: qk.publicSettings,
    queryFn: api.publicSettings,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const [preview, setPreview] = useState<ColorPreview>(null);

  const base = data ?? DEFAULTS;
  const primaryColor = preview?.primaryColor ?? base.primaryColor;
  const secondaryColor = preview?.secondaryColor ?? base.secondaryColor;
  const storeName = base.storeName || DEFAULTS.storeName;
  const logoVersion = base.logoVersion ?? null;
  const storeCity = base.storeCity ?? "";
  const currency = base.currency ?? "MXN";
  // Antes de pintar a los hijos: formatMoney usa la moneda configurada.
  setCurrency(currency);

  // El logo se descarga como Blob (no como <img src> a otro origen) para que las
  // exportaciones a PNG no queden "contaminadas" por CORS.
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!logoVersion) {
      setLogoUrl(null);
      return;
    }
    let alive = true;
    let url: string | null = null;
    api
      .storeLogo(logoVersion)
      .then((blob) => {
        url = URL.createObjectURL(blob);
        if (alive) setLogoUrl(url);
        else URL.revokeObjectURL(url);
      })
      .catch(() => alive && setLogoUrl(null));
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [logoVersion]);

  const theme = useMemo(() => createAppTheme(primaryColor, secondaryColor), [primaryColor, secondaryColor]);

  useEffect(() => {
    document.title = storeName;
    const root = document.documentElement.style;
    root.setProperty("--gg-primary", theme.palette.primary.main);
    root.setProperty("--gg-secondary", theme.palette.secondary.main);
  }, [storeName, theme]);

  const value = useMemo(
    () => ({ storeName, storeCity, currency, primaryColor, secondaryColor, logoUrl, logoVersion, setPreview }),
    [storeName, storeCity, currency, primaryColor, secondaryColor, logoUrl, logoVersion],
  );

  return (
    <Ctx.Provider value={value}>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        {children}
      </ThemeProvider>
    </Ctx.Provider>
  );
}

export function useBrand() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useBrand debe usarse dentro de BrandProvider");
  return v;
}
