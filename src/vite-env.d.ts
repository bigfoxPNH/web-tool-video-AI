/// <reference types="vite/client" />

/**
 * Only NON-SECRET values may live here. Vite inlines every `VITE_PUBLIC_*`
 * variable into the public JS bundle, so API keys must NEVER be defined as env
 * vars. Phase-2 remote adapters receive keys at runtime from the user
 * (kept in memory / sessionStorage only) — see docs/SECURITY.md.
 */
interface ImportMetaEnv {
  readonly VITE_PUBLIC_APP_TITLE?: string;
  readonly VITE_PUBLIC_TTS_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
