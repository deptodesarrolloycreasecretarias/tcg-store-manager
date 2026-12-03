import type { ApiErrorBody } from "./types";

const TOKEN_KEY = "gg.token";
const USER_KEY = "gg.user";

/** Error normalizado de la API: `{ error: { code, message } }`. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;
  /** Objeto `error` completo (p. ej. `balance` y `required` en INSUFFICIENT_CREDITS). */
  readonly details: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    retryAfterSeconds?: number,
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.details = details;
  }
}

/** Datos de un error INSUFFICIENT_CREDITS, o null si el error es de otro tipo. */
export function insufficientCredits(err: unknown): { balance: number; required: number } | null {
  if (!(err instanceof ApiError) || err.code !== "INSUFFICIENT_CREDITS") return null;
  const balance = Number(err.details.balance ?? err.details.available);
  const required = Number(err.details.required);
  if (!Number.isFinite(balance) || !Number.isFinite(required)) return null;
  return { balance, required };
}

export const isForbidden = (err: unknown) => err instanceof ApiError && err.status === 403;
export const isConflict = (err: unknown) => err instanceof ApiError && err.code === "CONFLICT";

export function errorMessage(err: unknown, fallback = "Ocurrió un error inesperado"): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

// ---------------------------------------------------------------------------
// Sesión (sessionStorage)
// ---------------------------------------------------------------------------

/**
 * La ventana de TV de Tauri recibe el token en la URL (`#/ruta?s=TOKEN`)
 * porque cada ventana tiene su propio sessionStorage. Se guarda y se borra
 * de la dirección de inmediato.
 */
(function adoptTokenFromUrl() {
  try {
    const m = window.location.hash.match(/[?&]s=([A-Za-z0-9_-]+)/);
    if (!m) return;
    sessionStorage.setItem(TOKEN_KEY, m[1]);
    const clean = window.location.hash.replace(/[?&]s=[A-Za-z0-9_-]+/, "");
    history.replaceState(null, "", window.location.pathname + window.location.search + clean);
  } catch {
    /* ignorar */
  }
})();

export const session = {
  getToken(): string | null {
    try {
      return sessionStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  getUserRaw(): string | null {
    try {
      return sessionStorage.getItem(USER_KEY);
    } catch {
      return null;
    }
  },
  set(token: string, userJson: string) {
    try {
      sessionStorage.setItem(TOKEN_KEY, token);
      sessionStorage.setItem(USER_KEY, userJson);
    } catch {
      /* sin almacenamiento: la sesión vive solo en memoria */
    }
  },
  setUser(userJson: string) {
    try {
      sessionStorage.setItem(USER_KEY, userJson);
    } catch {
      /* ignorar */
    }
  },
  clear() {
    try {
      sessionStorage.removeItem(TOKEN_KEY);
      sessionStorage.removeItem(USER_KEY);
    } catch {
      /* ignorar */
    }
  },
};

// ---------------------------------------------------------------------------
// URL base
// ---------------------------------------------------------------------------

const DEFAULT_BASE = "http://127.0.0.1:7777";
let basePromise: Promise<string> | null = null;

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** ¿Corre dentro de la app de escritorio (Tauri) y no en un navegador? */
export const isTauriApp = isTauri;

let resolvedBase: string | null = null;

/** URL base ya resuelta (null mientras no se conoce). */
export function getBaseUrlSync(): string | null {
  return resolvedBase;
}

async function resolveBaseUrl(): Promise<string> {
  if (isTauri()) {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const url = await invoke<string>("api_base_url");
      if (url) return url.replace(/\/+$/, "");
    } catch (err) {
      console.warn("No se pudo obtener api_base_url desde Tauri", err);
    }
  }
  const envBase = import.meta.env.VITE_API_BASE;
  if (envBase) return envBase.replace(/\/+$/, "");
  // Compilado y servido por la propia API (clientes en red, fase 6).
  if (import.meta.env.PROD && /^https?:$/.test(window.location.protocol)) {
    return window.location.origin;
  }
  return DEFAULT_BASE;
}

export function getBaseUrl(): Promise<string> {
  if (!basePromise)
    basePromise = resolveBaseUrl().then((b) => {
      resolvedBase = b;
      return b;
    });
  return basePromise;
}

// ---------------------------------------------------------------------------
// Transporte (reemplazable por el mock de desarrollo)
// ---------------------------------------------------------------------------

export type Transport = (url: string, init: RequestInit) => Promise<Response>;
let transport: Transport = (url, init) => fetch(url, init);

export function setTransport(t: Transport) {
  transport = t;
}

let unauthorizedHandler: (() => void) | null = null;

/** Se llama cuando una petición autenticada responde 401. */
export function onUnauthorized(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

type RequestOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  /** Si es false no se envía el token ni se dispara el manejo de 401. */
  auth?: boolean;
  signal?: AbortSignal;
};

type RawOptions = {
  method?: RequestOptions["method"];
  /** Cuerpo binario (Blob) o JSON ya serializado. */
  body?: BodyInit;
  contentType?: string;
  accept?: string;
  auth?: boolean;
  signal?: AbortSignal;
};

/** Envía la petición y convierte las respuestas no exitosas en ApiError. */
async function send(path: string, opts: RawOptions): Promise<Response> {
  const { method = "GET", body, contentType, accept = "application/json", auth = true, signal } = opts;
  const base = await getBaseUrl();
  const headers: Record<string, string> = { Accept: accept };
  if (contentType) headers["Content-Type"] = contentType;
  const token = auth ? session.getToken() : null;
  if (token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await transport(`${base}${path}`, { method, headers, body, signal });
  } catch (err) {
    if ((err as Error)?.name === "AbortError") throw err;
    throw new ApiError(0, "NETWORK", "No se pudo conectar con el servidor de TCG Store Manager");
  }
  if (res.ok) return res;

  let data: ApiErrorBody | undefined;
  try {
    const text = await res.text();
    data = text ? (JSON.parse(text) as ApiErrorBody) : undefined;
  } catch {
    data = undefined;
  }
  const e = data?.error;
  const apiErr = new ApiError(
    res.status,
    e?.code ?? (res.status === 401 ? "UNAUTHORIZED" : "INTERNAL"),
    e?.message ?? `Error del servidor (${res.status})`,
    e?.retryAfterSeconds,
    (e ?? {}) as Record<string, unknown>,
  );
  if (res.status === 401 && token) {
    session.clear();
    unauthorizedHandler?.();
  }
  throw apiErr;
}

async function parseJson<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined as T;
  }
}

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const { body, ...rest } = opts;
  const res = await send(path, {
    ...rest,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    contentType: body !== undefined ? "application/json" : undefined,
  });
  return parseJson<T>(res);
}

/**
 * Como `request`, pero devuelve también el aviso del encabezado `X-GG-Warning`
 * (p. ej. al corregir un resultado de una ronda ya emparejada). El servidor debe
 * exponerlo por CORS (`Access-Control-Expose-Headers`).
 */
export async function requestWithWarning<T>(path: string, opts: RequestOptions = {}): Promise<{ data: T; warning: string | null }> {
  const { body, ...rest } = opts;
  const res = await send(path, {
    ...rest,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    contentType: body !== undefined ? "application/json" : undefined,
  });
  let warning = res.headers.get("X-GG-Warning");
  if (warning && /%[0-9A-F]{2}/i.test(warning)) {
    try {
      warning = decodeURIComponent(warning);
    } catch {
      /* dejarlo tal cual */
    }
  }
  return { data: await parseJson<T>(res), warning: warning || null };
}

/** Sube un cuerpo binario (p. ej. una foto) y devuelve el JSON de la respuesta. */
export async function requestBinary<T>(
  path: string,
  blob: Blob,
  method: "PUT" | "POST" = "PUT",
): Promise<T> {
  const res = await send(path, { method, body: blob, contentType: blob.type || "application/octet-stream" });
  return parseJson<T>(res);
}

/** Descarga un recurso autenticado como Blob (fotos, CSV). */
export async function requestBlob(
  path: string,
  opts: { signal?: AbortSignal; accept?: string } = {},
): Promise<{ blob: Blob; fileName: string | null }> {
  const res = await send(path, { accept: opts.accept ?? "*/*", signal: opts.signal });
  const blob = await res.blob();
  return { blob, fileName: fileNameFromDisposition(res.headers.get("Content-Disposition")) };
}

function fileNameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (star) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch {
      /* ignorar */
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header);
  return plain ? plain[1].trim() : null;
}
