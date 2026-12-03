import { useRef } from "react";
import { Alert, Box, Button, Stack, Typography, alpha } from "@mui/material";
import UploadRounded from "@mui/icons-material/UploadRounded";
import DeleteOutlineRounded from "@mui/icons-material/DeleteOutlineRounded";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { errorMessage } from "../../api/client";
import { api, qk } from "../../api/endpoints";
import type { PublicSettings } from "../../api/types";
import { Logo } from "../../components/Logo";
import { useToast } from "../../components/Toast";
import { useBrand } from "../../theme/BrandProvider";

const MAX_SIDE = 512;
const MAX_BYTES = 1024 * 1024;

/** Reduce la imagen a ≤ 512 px por lado (PNG, conserva la transparencia). */
async function prepareLogo(file: File): Promise<Blob> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) throw new Error("El logo debe ser una imagen PNG, JPEG o WebP");
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size <= MAX_BYTES) {
    bitmap.close();
    return file;
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
  if (!blob) throw new Error("No se pudo procesar la imagen");
  if (blob.size > MAX_BYTES) throw new Error("El logo no puede pesar más de 1 MB");
  return blob;
}

/** Subir, cambiar o quitar el logo de la tienda (solo ADMIN, en Configuración → Tienda). */
export function StoreLogoField() {
  const qc = useQueryClient();
  const toast = useToast();
  const { logoVersion } = useBrand();
  const input = useRef<HTMLInputElement>(null);
  const onSaved = (p: PublicSettings) => qc.setQueryData(qk.publicSettings, (old: PublicSettings | undefined) => ({ ...old, ...p }));

  const upload = useMutation({
    mutationFn: async (file: File) => api.uploadStoreLogo(await prepareLogo(file)),
    onSuccess: (p) => {
      onSaved(p);
      toast({ message: "Logo actualizado" });
    },
  });
  const remove = useMutation({
    mutationFn: api.deleteStoreLogo,
    onSuccess: (p) => {
      onSaved(p);
      toast({ message: "Se usará el logo de TCG Store Manager" });
    },
  });

  return (
    <Stack spacing={1.25}>
      <Stack direction="row" spacing={2} alignItems="center">
        <Box sx={{ width: 96, height: 96, borderRadius: 2, display: "grid", placeItems: "center", bgcolor: alpha("#fff", 0.04), border: `1px dashed ${alpha("#fff", 0.16)}`, flexShrink: 0 }}>
          <Logo height={80} sx={{ maxWidth: 88 }} />
        </Box>
        <Stack spacing={1} sx={{ minWidth: 0 }}>
          <Typography fontWeight={600}>Logo de la tienda</Typography>
          <Typography variant="body2" color="text.secondary">
            {logoVersion ? "Logo propio." : "Sin logo propio: se muestra el de TCG Store Manager."} PNG con fondo transparente se ve mejor.
          </Typography>
          <Stack direction="row" spacing={1}>
            <Button size="small" variant="outlined" startIcon={<UploadRounded />} loading={upload.isPending} onClick={() => input.current?.click()}>
              {logoVersion ? "Cambiar logo" : "Subir logo"}
            </Button>
            {logoVersion && (
              <Button size="small" color="inherit" startIcon={<DeleteOutlineRounded />} loading={remove.isPending} onClick={() => remove.mutate()}>
                Quitar logo
              </Button>
            )}
          </Stack>
        </Stack>
      </Stack>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        aria-label="Archivo del logo"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) upload.mutate(f);
        }}
      />
      {(upload.error || remove.error) && <Alert severity="error">{errorMessage(upload.error ?? remove.error)}</Alert>}
    </Stack>
  );
}
