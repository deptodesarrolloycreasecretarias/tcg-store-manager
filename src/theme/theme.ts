import { alpha, createTheme, type Theme } from "@mui/material/styles";

export const BRAND = {
  red: "#D23C46",
  blue: "#2FA3E6",
  black: "#0B0D12",
  surface: "#141822",
  surface2: "#1B2030",
  text: "#F5F7FA",
};

export const DISPLAY_FONT = '"Oxanium", "Inter", system-ui, sans-serif';
export const BODY_FONT = '"Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

const HEX = /^#[0-9a-f]{6}$/i;
export const isHexColor = (c: unknown): c is string => typeof c === "string" && HEX.test(c);

declare module "@mui/material/styles" {
  interface Palette {
    surface: { main: string; raised: string };
  }
  interface PaletteOptions {
    surface?: { main: string; raised: string };
  }
}

export function createAppTheme(primary = BRAND.red, secondary = BRAND.blue): Theme {
  const p = isHexColor(primary) ? primary : BRAND.red;
  const s = isHexColor(secondary) ? secondary : BRAND.blue;

  return createTheme({
    palette: {
      mode: "dark",
      primary: { main: p },
      secondary: { main: s },
      background: { default: BRAND.black, paper: BRAND.surface },
      surface: { main: BRAND.surface, raised: BRAND.surface2 },
      text: { primary: BRAND.text, secondary: alpha(BRAND.text, 0.66) },
      divider: alpha("#FFFFFF", 0.08),
      success: { main: "#3DD68C" },
      warning: { main: "#F5B94A" },
      error: { main: "#FF5C6A" },
      info: { main: s },
    },
    shape: { borderRadius: 14 },
    typography: {
      fontFamily: BODY_FONT,
      h1: { fontFamily: DISPLAY_FONT, fontWeight: 700, letterSpacing: "0.01em" },
      h2: { fontFamily: DISPLAY_FONT, fontWeight: 700, letterSpacing: "0.01em" },
      h3: { fontFamily: DISPLAY_FONT, fontWeight: 700 },
      h4: { fontFamily: DISPLAY_FONT, fontWeight: 700 },
      h5: { fontFamily: DISPLAY_FONT, fontWeight: 600 },
      h6: { fontFamily: DISPLAY_FONT, fontWeight: 600 },
      overline: { fontFamily: DISPLAY_FONT, fontWeight: 600, letterSpacing: "0.14em" },
      button: { fontWeight: 600, textTransform: "none", letterSpacing: "0.01em" },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          body: { backgroundColor: BRAND.black },
          "::selection": { background: alpha(p, 0.4) },
        },
      },
      MuiPaper: {
        styleOverrides: {
          root: {
            backgroundImage: "none",
          },
        },
      },
      MuiCard: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          root: {
            background: `linear-gradient(160deg, ${alpha(BRAND.surface2, 0.82)} 0%, ${alpha(BRAND.surface, 0.78)} 100%)`,
            backdropFilter: "blur(10px)",
            border: `1px solid ${alpha("#FFFFFF", 0.07)}`,
            borderRadius: 18,
          },
        },
      },
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: {
          root: { borderRadius: 12, paddingInline: 18, minHeight: 40 },
          sizeLarge: { minHeight: 50, fontSize: "1rem" },
          containedPrimary: {
            backgroundImage: `linear-gradient(135deg, ${p} 0%, ${alpha(p, 0.82)} 100%)`,
            boxShadow: `0 6px 20px -8px ${alpha(p, 0.8)}`,
            "&:hover": { boxShadow: `0 8px 26px -6px ${alpha(p, 0.9)}` },
          },
          containedSecondary: {
            backgroundImage: `linear-gradient(135deg, ${s} 0%, ${alpha(s, 0.82)} 100%)`,
            boxShadow: `0 6px 20px -8px ${alpha(s, 0.8)}`,
          },
        },
      },
      MuiDialog: {
        styleOverrides: {
          paper: {
            background: BRAND.surface2,
            border: `1px solid ${alpha("#FFFFFF", 0.08)}`,
            borderRadius: 20,
          },
        },
      },
      MuiDialogTitle: {
        styleOverrides: { root: { fontFamily: DISPLAY_FONT, fontWeight: 700, fontSize: "1.3rem" } },
      },
      MuiTextField: { defaultProps: { fullWidth: true } },
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            borderRadius: 12,
            backgroundColor: alpha("#000000", 0.18),
          },
        },
      },
      MuiChip: {
        styleOverrides: { root: { fontWeight: 600, borderRadius: 8 } },
      },
      MuiTab: {
        styleOverrides: {
          root: { textTransform: "none", fontWeight: 600, fontSize: "0.95rem", minHeight: 52 },
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: { borderColor: alpha("#FFFFFF", 0.06) },
          head: {
            fontFamily: DISPLAY_FONT,
            fontWeight: 600,
            letterSpacing: "0.04em",
            color: alpha(BRAND.text, 0.7),
            textTransform: "uppercase",
            fontSize: "0.75rem",
          },
        },
      },
      MuiTooltip: {
        styleOverrides: {
          tooltip: { backgroundColor: BRAND.surface2, border: `1px solid ${alpha("#FFF", 0.1)}`, fontSize: 13 },
        },
      },
    },
  });
}
