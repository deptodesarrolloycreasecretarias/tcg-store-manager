// Fase 6: Configuración → Red. Servidor en la red local, códigos QR y dispositivos conectados.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Card,
  Chip,
  FormControlLabel,
  IconButton,
  MenuItem,
  Skeleton,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import WifiTetheringRounded from "@mui/icons-material/WifiTetheringRounded";
import QrCode2Rounded from "@mui/icons-material/QrCode2Rounded";
import PrintRounded from "@mui/icons-material/PrintRounded";
import ContentCopyRounded from "@mui/icons-material/ContentCopyRounded";
import ShieldRounded from "@mui/icons-material/ShieldRounded";
import DevicesRounded from "@mui/icons-material/DevicesRounded";
import LinkOffRounded from "@mui/icons-material/LinkOffRounded";
import LockRounded from "@mui/icons-material/LockRounded";
import SaveRounded from "@mui/icons-material/SaveRounded";
import BadgeRounded from "@mui/icons-material/BadgeRounded";
import TvRounded from "@mui/icons-material/TvRounded";
import SportsEsportsRounded from "@mui/icons-material/SportsEsportsRounded";
import QRCode from "qrcode";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { errorMessage } from "../../api/client";
import { networkApi, nqk, type NetworkSession, type NetworkStatus, type UpdateNetworkRequest } from "../../api/network";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { SectionCard } from "../../components/SectionCard";
import { useToast } from "../../components/Toast";
import { useBrand } from "../../theme/BrandProvider";
import { formatDateTime, formatRelative, ROLE_LABEL } from "../../utils/format";

const LINKS = [
  { key: "staff", title: "Staff", hash: "#/login", icon: <BadgeRounded />, hint: "Entra con tu usuario y PIN", color: "#D23C46" },
  { key: "tv", title: "Pantalla / TV", hash: "#/tv", icon: <TvRounded />, hint: "Cruces, reloj, clasificación y ranking", color: "#2FA3E6" },
  { key: "players", title: "Jugadores", hash: "#/jugador", icon: <SportsEsportsRounded />, hint: "Tu mesa, tu rival y tus resultados", color: "#3DD68C" },
] as const;

export function NetworkTab() {
  const status = useQuery({ queryKey: nqk.status, queryFn: networkApi.status, refetchInterval: 10_000 });
  if (status.isLoading) return <Skeleton variant="rounded" height={420} />;
  if (status.error || !status.data) return <Alert severity="error">{errorMessage(status.error)}</Alert>;
  return <NetworkPanel s={status.data} />;
}

function NetworkPanel({ s }: { s: NetworkStatus }) {
  const qc = useQueryClient();
  const toast = useToast();
  const readOnly = s.callerOrigin === "LAN";
  const [port, setPort] = useState(String(s.configuredPort));
  const [addr, setAddr] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  useEffect(() => setPort(String(s.configuredPort)), [s.configuredPort]);

  const address = (addr && s.addresses.includes(addr) ? addr : s.addresses[0]) ?? null;
  const base = address ? address.replace(/\/+$/, "") + "/" : null;

  const update = useMutation({
    mutationFn: (body: UpdateNetworkRequest) => networkApi.update(body),
    onSuccess: (ns, body) => {
      qc.setQueryData(nqk.status, ns);
      void qc.invalidateQueries({ queryKey: ["settings"] });
      if (body.enabled === true && ns.running) toast({ title: "Red local abierta", message: `Escuchando en el puerto ${ns.port}` });
      else if (body.enabled === false) toast({ message: "Servidor de red apagado. Se cerraron las sesiones de la red." });
      else toast({ message: "Cambios guardados" });
    },
    onError: (e) => {
      toast({ severity: "error", message: errorMessage(e) });
      void qc.invalidateQueries({ queryKey: nqk.status });
    },
  });

  const portNum = Number(port);
  const portError = !/^\d+$/.test(port) || portNum < 1024 || portNum > 65535 ? "Entre 1024 y 65535" : null;

  const state = s.running
    ? { label: `Escuchando en el puerto ${s.port}`, color: "#3DD68C" }
    : s.enabled || s.error
      ? { label: "Error al abrir el puerto", color: "#FF5C6A" }
      : { label: "Apagado", color: "#8A93A6" };

  return (
    <Stack spacing={3}>
      {readOnly && (
        <Alert severity="info" icon={<LockRounded />}>
          Solo se cambia desde la PC principal. Aquí puedes ver el estado y los códigos QR.
        </Alert>
      )}

      <SectionCard icon={<WifiTetheringRounded />} title="Servidor en la red local" subtitle="Permite que celulares, tabletas y TVs de la tienda abran TCG Store Manager en el navegador, sin instalar nada.">
        <Stack spacing={2.5}>
          <Stack direction="row" spacing={2} alignItems="center" sx={{ flexWrap: "wrap", rowGap: 1.5 }}>
            <FormControlLabel
              control={<Switch checked={s.enabled} disabled={readOnly || update.isPending} onChange={(e) => update.mutate({ enabled: e.target.checked })} />}
              label={<Typography fontWeight={700}>Abrir en la red local</Typography>}
            />
            <Chip
              label={state.label}
              icon={<Box component="span" sx={{ width: 10, height: 10, borderRadius: "50%", bgcolor: state.color, ml: "10px !important", boxShadow: `0 0 10px ${state.color}`, animation: s.running ? "gg-twinkle 1.2s ease-in-out infinite alternate" : "none" }} />}
              sx={{ color: state.color, background: alpha(state.color, 0.12), border: `1px solid ${alpha(state.color, 0.35)}`, fontWeight: 700 }}
            />
            {s.running && <Chip variant="outlined" label={`${s.connectedClients} ${s.connectedClients === 1 ? "dispositivo en vivo" : "dispositivos en vivo"}`} />}
          </Stack>
          {s.error && (
            <Alert severity="error">
              <AlertTitle>No se pudo abrir el servidor</AlertTitle>
              {s.error}
            </Alert>
          )}
          <Stack direction={{ xs: "column", md: "row" }} spacing={2} alignItems={{ md: "flex-start" }}>
            <Stack direction="row" spacing={1} alignItems="flex-start">
              <TextField
                label="Puerto"
                value={port}
                disabled={readOnly}
                onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))}
                error={!!portError}
                helperText={portError ?? (s.port && s.port !== s.configuredPort ? `En uso: ${s.port} (el ${s.configuredPort} estaba ocupado)` : "Por defecto 7780")}
                sx={{ width: 180 }}
              />
              <Button variant="outlined" color="inherit" startIcon={<SaveRounded />} disabled={readOnly || !!portError || portNum === s.configuredPort || update.isPending} onClick={() => update.mutate({ port: portNum })} sx={{ mt: 1, borderColor: alpha("#fff", 0.16) }}>
                Guardar
              </Button>
            </Stack>
            <FormControlLabel
              sx={{ mt: { md: 1 } }}
              control={<Switch checked={s.allowAdmin} disabled={readOnly || update.isPending} onChange={(e) => update.mutate({ allowAdmin: e.target.checked })} />}
              label={
                <span>
                  Permitir administradores desde la red
                  <Typography component="span" variant="caption" color="text.secondary" sx={{ display: "block" }}>
                    Si está apagado, los administradores solo entran desde esta PC.
                  </Typography>
                </span>
              }
            />
          </Stack>
          {s.running && s.addresses.length > 0 && (
            <Box>
              <Typography variant="overline" color="secondary">
                Direcciones
              </Typography>
              <Stack spacing={0.75} sx={{ mt: 0.5 }}>
                {s.addresses.map((a) => (
                  <Stack key={a} direction="row" spacing={1} alignItems="center">
                    <Typography sx={{ fontFamily: '"Oxanium", sans-serif', fontWeight: 700, fontSize: 20, color: a === address ? "text.primary" : "text.secondary" }}>{a}</Typography>
                    <Tooltip title="Copiar">
                      <IconButton
                        size="small"
                        onClick={() => {
                          void navigator.clipboard?.writeText(a).then(
                            () => toast({ message: "Dirección copiada" }),
                            () => undefined,
                          );
                        }}
                      >
                        <ContentCopyRounded fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Stack>
                ))}
              </Stack>
            </Box>
          )}
          {s.running && s.addresses.length === 0 && <Alert severity="warning">No se encontró una dirección de red local. Revisa que la PC esté conectada al Wi-Fi o al cable de la tienda.</Alert>}
        </Stack>
      </SectionCard>

      {s.running && base && (
        <SectionCard
          icon={<QrCode2Rounded />}
          title="Códigos QR"
          subtitle="Escanéalos con la cámara del celular. Imprime la hoja y pégala en el mostrador."
          action={
            <Stack direction="row" spacing={1} alignItems="center">
              {s.addresses.length > 1 && (
                <TextField select size="small" value={address ?? ""} onChange={(e) => setAddr(e.target.value)} sx={{ minWidth: 220 }}>
                  {s.addresses.map((a) => (
                    <MenuItem key={a} value={a}>
                      {a}
                    </MenuItem>
                  ))}
                </TextField>
              )}
              <Button variant="contained" startIcon={<PrintRounded />} onClick={() => setPrinting(true)} sx={{ whiteSpace: "nowrap", flexShrink: 0 }}>
                Imprimir hoja de QR
              </Button>
            </Stack>
          }
        >
          <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "repeat(3, 1fr)" }, gap: 2 }}>
            {LINKS.map((l) => (
              <QrCard key={l.key} url={`${base}${l.hash}`} title={l.title} hint={l.hint} icon={l.icon} color={l.color} />
            ))}
          </Box>
        </SectionCard>
      )}

      <SectionCard icon={<ShieldRounded />} title="Firewall de Windows" subtitle="La primera vez que abras la red, Windows preguntará si permite el acceso.">
        <Stack spacing={1}>
          <Typography>
            1. En la ventana de Windows marca <b>solo "Redes privadas"</b> y pulsa <b>Permitir acceso</b>. No marques "Redes públicas".
          </Typography>
          <Typography>
            2. La red Wi-Fi de la tienda debe estar configurada como <b>privada</b>: Configuración → Red e Internet → Wi-Fi → (tu red) → Tipo de perfil de red → <b>Privada</b>.
          </Typography>
          <Typography>3. Los demás dispositivos deben estar conectados a la misma red que esta PC.</Typography>
          <Typography variant="body2" color="text.secondary">
            Si los celulares no abren la dirección, revisa en "Firewall de Windows Defender → Permitir una aplicación" que TCG Store Manager tenga marcada la casilla "Privada".
          </Typography>
        </Stack>
      </SectionCard>

      <SessionsCard readOnly={readOnly} />

      {printing && base && <QrPrintSheet base={base} onDone={() => setPrinting(false)} />}
    </Stack>
  );
}

function useQrDataUrl(text: string, size: number): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(text, { width: size, margin: 1, errorCorrectionLevel: "M", color: { dark: "#0B0D12", light: "#FFFFFF" } })
      .then((u) => alive && setUrl(u))
      .catch(() => alive && setUrl(null));
    return () => {
      alive = false;
    };
  }, [text, size]);
  return url;
}

function QrCard({ url, title, hint, icon, color }: { url: string; title: string; hint: string; icon: React.ReactNode; color: string }) {
  const img = useQrDataUrl(url, 360);
  return (
    <Card sx={{ p: 2, textAlign: "center", borderTop: `3px solid ${color}` }}>
      <Stack direction="row" spacing={1} justifyContent="center" alignItems="center" sx={{ color, mb: 1, "& svg": { fontSize: 22 } }}>
        {icon}
        <Typography variant="h6" sx={{ color: "text.primary" }}>
          {title}
        </Typography>
      </Stack>
      <Box sx={{ mx: "auto", width: 200, height: 200, borderRadius: "14px", background: "#fff", p: 1, display: "grid", placeItems: "center" }}>
        {img ? <img src={img} alt={`Código QR: ${title}`} style={{ width: "100%", height: "100%" }} /> : <Skeleton variant="rectangular" width={184} height={184} />}
      </Box>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
        {hint}
      </Typography>
      <Typography variant="caption" sx={{ fontFamily: "monospace", wordBreak: "break-all", color: "text.secondary" }}>
        {url}
      </Typography>
    </Card>
  );
}

function PrintQr({ url, title, hint }: { url: string; title: string; hint: string }) {
  const img = useQrDataUrl(url, 600);
  return (
    <div className="gg-qr-item">
      <h2>{title}</h2>
      {img && <img src={img} alt={title} />}
      <p>{hint}</p>
      <code>{url}</code>
    </div>
  );
}

/** Hoja imprimible con los tres QR (CSS @media print de styles/global.css). */
function QrPrintSheet({ base, onDone }: { base: string; onDone: () => void }) {
  const { storeName } = useBrand();
  useEffect(() => {
    const after = () => onDone();
    window.addEventListener("afterprint", after);
    // Dar tiempo a que se generen las imágenes.
    const h = window.setTimeout(() => window.print(), 600);
    return () => {
      window.clearTimeout(h);
      window.removeEventListener("afterprint", after);
    };
  }, [onDone]);
  return createPortal(
    <div className="gg-print">
      <div className="gg-print-page gg-qr-sheet">
        <h1>{storeName} · Conéctate a la red de la tienda</h1>
        <div className="gg-qr-grid">
          {LINKS.map((l) => (
            <PrintQr key={l.key} url={`${base}${l.hash}`} title={l.title} hint={l.hint} />
          ))}
        </div>
        <p className="gg-qr-foot">Conéctate primero al Wi-Fi de la tienda y escanea el código con la cámara de tu celular.</p>
      </div>
    </div>,
    document.body,
  );
}

function SessionsCard({ readOnly }: { readOnly: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: nqk.sessions, queryFn: networkApi.sessions, refetchInterval: 10_000 });
  const [closing, setClosing] = useState<NetworkSession | null>(null);
  const close = useMutation({
    mutationFn: (id: number) => networkApi.closeSession(id),
    onSuccess: () => {
      toast({ message: "Sesión cerrada" });
      setClosing(null);
      void qc.invalidateQueries({ queryKey: nqk.all });
    },
    onError: (e) => toast({ severity: "error", message: errorMessage(e) }),
  });
  const rows = q.data ?? [];
  return (
    <SectionCard icon={<DevicesRounded />} title="Dispositivos conectados" subtitle="Sesiones abiertas de staff. Puedes cerrar cualquiera que no reconozcas.">
      {q.isLoading ? (
        <Skeleton variant="rounded" height={120} />
      ) : q.error ? (
        <Alert severity="error">{errorMessage(q.error)}</Alert>
      ) : rows.length === 0 ? (
        <Typography color="text.secondary">No hay sesiones abiertas.</Typography>
      ) : (
        <Box sx={{ overflowX: "auto" }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Usuario</TableCell>
                <TableCell>Origen</TableCell>
                <TableCell>Dispositivo</TableCell>
                <TableCell>Inicio</TableCell>
                <TableCell>Último uso</TableCell>
                <TableCell align="right" />
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id} hover>
                  <TableCell>
                    <Stack direction="row" spacing={1} alignItems="center">
                      <Tooltip title={r.live ? "Conectado en vivo" : "Sin conexión en vivo"}>
                        <Box component="span" sx={{ width: 9, height: 9, borderRadius: "50%", bgcolor: r.live ? "#3DD68C" : alpha("#fff", 0.2), flexShrink: 0 }} />
                      </Tooltip>
                      <Box>
                        <Typography component="div" fontWeight={600} sx={{ lineHeight: 1.2 }}>
                          {r.userName} {r.current && <Chip size="small" label="Tú" sx={{ ml: 0.5, height: 18, fontSize: 11 }} />}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          {ROLE_LABEL[r.role]}
                        </Typography>
                      </Box>
                    </Stack>
                  </TableCell>
                  <TableCell>
                    <Chip size="small" label={r.origin === "LAN" ? "Red local" : "Esta PC"} color={r.origin === "LAN" ? "secondary" : "default"} variant="outlined" />
                    {r.ip && (
                      <Typography variant="caption" color="text.secondary" sx={{ display: "block", fontFamily: "monospace" }}>
                        {r.ip}
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell sx={{ maxWidth: 240 }}>
                    <Typography variant="body2" noWrap title={r.device ?? undefined}>
                      {r.device ?? "—"}
                    </Typography>
                  </TableCell>
                  <TableCell>{formatDateTime(r.createdAt)}</TableCell>
                  <TableCell>{formatRelative(r.lastSeenAt ?? r.createdAt)}</TableCell>
                  <TableCell align="right">
                    {!r.current && (
                      <Button size="small" color="error" startIcon={<LinkOffRounded />} disabled={readOnly} onClick={() => setClosing(r)}>
                        Desconectar
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      )}
      <ConfirmDialog
        open={!!closing}
        danger
        title="Desconectar dispositivo"
        confirmLabel="Desconectar"
        loading={close.isPending}
        onClose={() => setClosing(null)}
        onConfirm={() => closing && close.mutate(closing.id)}
      >
        Se cerrará la sesión de <b>{closing?.userName}</b>
        {closing?.ip ? ` (${closing.ip})` : ""}. Tendrá que volver a entrar con su PIN.
      </ConfirmDialog>
    </SectionCard>
  );
}
