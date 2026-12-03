import { Box, type SxProps, type Theme } from "@mui/material";
import genericLogo from "../assets/logo.png";
import { useBrand } from "../theme/BrandProvider";

type Props = { height: number; glow?: boolean; float?: boolean; sx?: SxProps<Theme> };

/** Logo de la tienda (si subió uno en Configuración → Tienda) o el de TCG Store Manager. */
export function Logo({ height, glow = false, float = false, sx }: Props) {
  const { logoUrl, storeName } = useBrand();
  return (
    <Box
      component="img"
      src={logoUrl ?? genericLogo}
      alt={storeName}
      draggable={false}
      sx={{
        height,
        width: "auto",
        display: "block",
        userSelect: "none",
        objectFit: "contain",
        flexShrink: 0,
        filter: glow
          ? "drop-shadow(0 0 18px color-mix(in srgb, var(--gg-secondary) 45%, transparent)) drop-shadow(0 0 30px color-mix(in srgb, var(--gg-primary) 30%, transparent))"
          : "drop-shadow(0 4px 10px rgba(0,0,0,.5))",
        animation: float ? "gg-float 6s ease-in-out infinite" : undefined,
        ...sx,
      }}
    />
  );
}
