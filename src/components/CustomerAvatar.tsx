import { createContext, useContext } from "react";
import { Avatar, alpha, type SxProps, type Theme } from "@mui/material";
import { useCustomerPhoto } from "../hooks/useCustomerPhoto";

/**
 * Fase 6: en las pantallas públicas las fotos no se piden con sesión sino por URL directa
 * (endpoints `/api/public/...`). Este contexto traduce `id` + versión a esa URL.
 */
export const PhotoUrlContext = createContext<((id: number, version: string | null) => string | null) | null>(null);
import { avatarColor, initials } from "../utils/format";

type Props = {
  customer: { id: number; name: string; nickname?: string | null; hasPhoto: boolean; photoVersion: string | null };
  size?: number;
  sx?: SxProps<Theme>;
};

/** Foto del cliente o sus iniciales con un color derivado del id. */
export function CustomerAvatar({ customer, size = 40, sx }: Props) {
  const resolver = useContext(PhotoUrlContext);
  const authUrl = useCustomerPhoto(resolver ? null : customer.id, customer.hasPhoto, customer.photoVersion);
  const url = resolver ? (customer.hasPhoto ? resolver(customer.id, customer.photoVersion) : null) : authUrl;
  const color = avatarColor(`c${customer.id * 7919}`);
  const label = customer.nickname || customer.name;
  return (
    <Avatar
      src={url ?? undefined}
      alt={label}
      sx={[
        {
          width: size,
          height: size,
          fontSize: size * 0.38,
          fontFamily: '"Oxanium", sans-serif',
          fontWeight: 700,
          color: "#fff",
          background: url ? alpha("#000", 0.3) : `linear-gradient(140deg, ${color} 0%, ${alpha(color, 0.55)} 100%)`,
          border: `2px solid ${alpha("#fff", 0.16)}`,
          boxShadow: `0 6px 18px -8px ${alpha(color, 0.8)}`,
          flexShrink: 0,
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      {initials(label)}
    </Avatar>
  );
}
