import { useCallback, useEffect, useState } from "react";
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Slider, Stack, Typography } from "@mui/material";
import ZoomInRounded from "@mui/icons-material/ZoomInRounded";
import ZoomOutRounded from "@mui/icons-material/ZoomOutRounded";
import Cropper, { type Area } from "react-easy-crop";
import { ApiErrorAlert } from "./ErrorAlert";

export const PHOTO_SIZE = 512;
const MAX_BYTES = 1024 * 1024;

/** Recorta el área elegida a un cuadrado de 512×512 en canvas y la codifica (WebP o JPEG). */
async function cropToBlob(src: string, area: Area): Promise<Blob> {
  const img = new Image();
  img.src = src;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = PHOTO_SIZE;
  canvas.height = PHOTO_SIZE;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#141822";
  ctx.fillRect(0, 0, PHOTO_SIZE, PHOTO_SIZE);
  ctx.drawImage(img, area.x, area.y, area.width, area.height, 0, 0, PHOTO_SIZE, PHOTO_SIZE);
  const encode = (type: string, q: number) =>
    new Promise<Blob | null>((res) => canvas.toBlob((b) => res(b), type, q));
  for (const q of [0.88, 0.75, 0.6]) {
    const b = (await encode("image/webp", q)) ?? (await encode("image/jpeg", q));
    // Algunos WebView no codifican WebP y devuelven PNG: en ese caso usar JPEG.
    const blob = b && b.type === "image/png" ? await encode("image/jpeg", q) : b;
    if (blob && blob.size <= MAX_BYTES) return blob;
  }
  throw new Error("No se pudo reducir la imagen a menos de 1 MB");
}

type Props = {
  file: File | null;
  onClose: () => void;
  onConfirm: (blob: Blob) => Promise<unknown>;
};

export function PhotoCropDialog({ file, onClose, onConfirm }: Props) {
  const [src, setSrc] = useState<string | null>(null);
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [area, setArea] = useState<Area | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setSrc(url);
    setZoom(1);
    setCrop({ x: 0, y: 0 });
    setError(null);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const onComplete = useCallback((_: Area, px: Area) => setArea(px), []);

  const save = async () => {
    if (!src || !area) return;
    setBusy(true);
    setError(null);
    try {
      const blob = await cropToBlob(src, area);
      await onConfirm(blob);
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={!!file} onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Recortar foto</DialogTitle>
      <DialogContent>
        <Box sx={{ position: "relative", height: 340, borderRadius: "14px", overflow: "hidden", bgcolor: "#000" }}>
          {src && (
            <Cropper
              image={src}
              crop={crop}
              zoom={zoom}
              aspect={1}
              cropShape="round"
              showGrid={false}
              onCropChange={setCrop}
              onZoomChange={setZoom}
              onCropComplete={onComplete}
            />
          )}
        </Box>
        <Stack direction="row" spacing={2} alignItems="center" sx={{ mt: 2, px: 1 }}>
          <ZoomOutRounded color="action" />
          <Slider value={zoom} min={1} max={4} step={0.01} onChange={(_, v) => setZoom(v as number)} aria-label="Zoom" />
          <ZoomInRounded color="action" />
        </Stack>
        <Typography variant="caption" color="text.secondary">
          Arrastra para encuadrar. La foto se guarda cuadrada de {PHOTO_SIZE}×{PHOTO_SIZE} px.
        </Typography>
        <ApiErrorAlert error={error} sx={{ mt: 2 }} />
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose} disabled={busy}>
          Cancelar
        </Button>
        <Button variant="contained" onClick={() => void save()} loading={busy} disabled={!area}>
          Guardar foto
        </Button>
      </DialogActions>
    </Dialog>
  );
}
