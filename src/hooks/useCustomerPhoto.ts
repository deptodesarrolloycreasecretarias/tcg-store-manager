import { useEffect, useState } from "react";
import { api } from "../api/endpoints";

/**
 * Fotos de clientes: se piden con fetch + Bearer y se muestran como object URL.
 * Caché por `id:photoVersion` con conteo de referencias; la URL se revoca cuando
 * ningún componente la usa (con un margen para no volver a descargarla al navegar)
 * o en cuanto aparece una versión más nueva de la foto del mismo cliente.
 */
type Entry = { promise: Promise<string | null>; url: string | null; refs: number; timer?: ReturnType<typeof setTimeout> };

const cache = new Map<string, Entry>();
const RELEASE_DELAY = 120_000;

const keyOf = (id: number, version: string) => `${id}:${version}`;

function revoke(key: string) {
  const e = cache.get(key);
  if (!e) return;
  if (e.timer) clearTimeout(e.timer);
  if (e.url) URL.revokeObjectURL(e.url);
  cache.delete(key);
}

function acquire(id: number, version: string): Entry {
  const key = keyOf(id, version);
  let e = cache.get(key);
  if (!e) {
    // Una versión nueva invalida las anteriores del mismo cliente que ya no se usan.
    for (const [k, old] of cache) if (k.startsWith(`${id}:`) && k !== key && old.refs === 0) revoke(k);
    const entry: Entry = { refs: 0, url: null, promise: Promise.resolve(null) };
    entry.promise = api
      .customerPhoto(id)
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        if (cache.get(key) === entry) entry.url = url;
        else URL.revokeObjectURL(url);
        return entry.url;
      })
      .catch(() => {
        if (cache.get(key) === entry) cache.delete(key); // reintentar la próxima vez
        return null;
      });
    cache.set(key, entry);
    e = entry;
  }
  if (e.timer) {
    clearTimeout(e.timer);
    e.timer = undefined;
  }
  e.refs++;
  return e;
}

function release(id: number, version: string) {
  const key = keyOf(id, version);
  const e = cache.get(key);
  if (!e) return;
  e.refs = Math.max(0, e.refs - 1);
  if (e.refs === 0) e.timer = setTimeout(() => revoke(key), RELEASE_DELAY);
}

/** Libera todas las fotos (p. ej. al cerrar sesión). */
export function clearPhotoCache() {
  for (const k of [...cache.keys()]) revoke(k);
}

export function useCustomerPhoto(id: number | null | undefined, hasPhoto: boolean, version: string | null): string | null {
  const enabled = !!id && hasPhoto && !!version;
  const [url, setUrl] = useState<string | null>(() => {
    if (!enabled) return null;
    return cache.get(keyOf(id!, version!))?.url ?? null;
  });

  useEffect(() => {
    if (!enabled) {
      setUrl(null);
      return;
    }
    let alive = true;
    const entry = acquire(id!, version!);
    if (entry.url) setUrl(entry.url);
    else entry.promise.then((u) => alive && setUrl(u));
    return () => {
      alive = false;
      release(id!, version!);
    };
  }, [enabled, id, version]);

  return enabled ? url : null;
}
