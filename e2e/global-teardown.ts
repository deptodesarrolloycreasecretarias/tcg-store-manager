import { execSync } from "node:child_process";

// El servidor de la API puede correr dentro de un distrobox y no recibir la señal de
// Playwright al terminar; se detiene aquí explícitamente.
export default function globalTeardown() {
  try {
    execSync(`pkill -f "[e]xamples.api_server"`);
  } catch {
    // no estaba corriendo
  }
}
