/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** URL base de la API cuando se corre sin Tauri (p. ej. http://127.0.0.1:7777). */
  readonly VITE_API_BASE?: string;
  /** "1" activa el mock en memoria de la API (solo desarrollo). */
  readonly VITE_MOCK_API?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare const __APP_VERSION__: string;
