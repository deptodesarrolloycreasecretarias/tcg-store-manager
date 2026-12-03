// Actualizador automático (fase 7). Solo funciona en la ventana principal de la
// app de escritorio y cuando el build trae configurado `plugins.updater`
// (instaladores publicados por el workflow de Windows con claves). En el
// navegador de la red local, en el mock o en builds sin claves, todo devuelve
// "no disponible" sin romper nada. Los paquetes de Tauri se importan de forma
// dinámica para no cargarlos en el navegador.
import type { Update } from "@tauri-apps/plugin-updater";
import { isTauriApp } from "./client";
import { api } from "./endpoints";

export type { Update };

export const UPDATER_NOT_CONFIGURED = "Las actualizaciones automáticas no están configuradas en esta versión";

let availability: Promise<boolean> | null = null;
let cached: Update | null = null;

async function isMainWindow(): Promise<boolean> {
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    return getCurrentWindow().label === "main";
  } catch {
    return false;
  }
}

/** ¿Se pueden buscar e instalar actualizaciones desde esta ventana? */
export function updaterAvailable(): Promise<boolean> {
  if (!availability) {
    availability = (async () => {
      if (!isTauriApp()) return false;
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        if (!(await invoke<boolean>("updater_available"))) return false;
        return await isMainWindow();
      } catch {
        return false;
      }
    })();
  }
  return availability;
}

/** Busca una versión nueva. Devuelve null si ya está al día. */
export async function checkForUpdate(): Promise<Update | null> {
  if (!(await updaterAvailable())) throw new Error(UPDATER_NOT_CONFIGURED);
  const { check } = await import("@tauri-apps/plugin-updater");
  const update = await check({ timeout: 30_000 });
  cached = update;
  return update;
}

/** Última actualización encontrada en esta sesión (p. ej. por la búsqueda al iniciar). */
export function cachedUpdate(): Update | null {
  return cached;
}

export type InstallStep =
  | { step: "backup" }
  | { step: "download"; downloaded: number; total: number | null }
  | { step: "install" }
  | { step: "restart" };

/**
 * Crea un respaldo de la base de datos, descarga e instala la actualización y
 * reinicia la app. Si el respaldo falla, no se instala nada.
 */
export async function installUpdate(update: Update, onStep: (s: InstallStep) => void): Promise<void> {
  onStep({ step: "backup" });
  await api.createBackup();

  let downloaded = 0;
  let total: number | null = null;
  await update.downloadAndInstall((event) => {
    if (event.event === "Started") {
      total = event.data.contentLength ?? null;
      onStep({ step: "download", downloaded, total });
    } else if (event.event === "Progress") {
      downloaded += event.data.chunkLength;
      onStep({ step: "download", downloaded, total });
    } else {
      onStep({ step: "install" });
    }
  });

  // En Windows el instalador suele cerrar la app por su cuenta; si no, se reinicia aquí.
  onStep({ step: "restart" });
  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
}
