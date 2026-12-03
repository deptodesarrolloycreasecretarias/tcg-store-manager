// Fase 8: detección del lector de códigos de barras (teclado HID).
import { useEffect, useRef } from "react";

/** Milisegundos máximos entre teclas para considerar que vienen del lector. */
export const SCANNER_GAP_MS = 40;
/** Longitud mínima de un código leído por el lector. */
const MIN_LENGTH = 3;

/** ¿El elemento es un campo donde se escribe texto? */
export function isEditable(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.tagName !== "INPUT") return false;
  const type = (el as HTMLInputElement).type;
  return !["button", "checkbox", "radio", "range", "submit", "reset", "color", "file", "image"].includes(type);
}

type Options = {
  onScan: (code: string) => void;
  enabled?: boolean;
  /** Ignorar también cuando hay un diálogo abierto (por defecto true). */
  ignoreInDialogs?: boolean;
};

/**
 * Escucha global del lector: una ráfaga de teclas con menos de 40 ms entre sí terminada en Enter
 * se toma como un código, aunque el foco esté en otro lado. Se ignora cuando el foco está en un
 * campo de texto (ese campo recibe lo que escribe el lector) o, por defecto, dentro de un diálogo.
 * El Enter final se consume para que no active el botón que tenga el foco.
 */
export function useBarcodeScanner({ onScan, enabled = true, ignoreInDialogs = true }: Options) {
  const cb = useRef(onScan);
  cb.current = onScan;
  useEffect(() => {
    if (!enabled) return;
    let buffer = "";
    let last = 0;
    const handler = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const t = e.target as HTMLElement | null;
      if (isEditable(t) || (ignoreInDialogs && t?.closest?.("[role=dialog]"))) {
        buffer = "";
        return;
      }
      const now = performance.now();
      const gap = now - last;
      if (e.key === "Enter") {
        const code = buffer;
        buffer = "";
        if (code.length >= MIN_LENGTH && gap < SCANNER_GAP_MS * 2) {
          e.preventDefault();
          e.stopPropagation();
          cb.current(code);
        }
        return;
      }
      if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) {
        if (e.key !== "Shift") buffer = "";
        return;
      }
      buffer = gap < SCANNER_GAP_MS ? buffer + e.key : e.key;
      last = now;
      if (buffer.length > 64) buffer = buffer.slice(-64);
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [enabled, ignoreInDialogs]);
}
