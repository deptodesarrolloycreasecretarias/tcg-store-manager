import type { ReactNode } from "react";
import { Box, Card, CardContent, Stack, Typography, alpha } from "@mui/material";

/** Tarjeta de sección para formularios de Configuración. */
export function SectionCard({
  icon,
  title,
  subtitle,
  action,
  children,
}: {
  icon?: ReactNode;
  title: string;
  subtitle?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardContent sx={{ p: 3, "&:last-child": { pb: 3 } }}>
        <Stack direction="row" alignItems="center" spacing={1.75} sx={{ mb: 2.5 }}>
          {icon && (
            <Box
              sx={(t) => ({
                display: "grid",
                placeItems: "center",
                width: 42,
                height: 42,
                borderRadius: "10px",
                color: t.palette.secondary.main,
                background: alpha(t.palette.secondary.main, 0.12),
                border: `1px solid ${alpha(t.palette.secondary.main, 0.25)}`,
              })}
            >
              {icon}
            </Box>
          )}
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography variant="h6" sx={{ lineHeight: 1.2 }}>
              {title}
            </Typography>
            {subtitle && (
              <Typography variant="body2" color="text.secondary">
                {subtitle}
              </Typography>
            )}
          </Box>
          {action}
        </Stack>
        {children}
      </CardContent>
    </Card>
  );
}
