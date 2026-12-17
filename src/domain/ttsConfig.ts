/**
 * TASK-024: Public / Local TTS Endpoint Configuration (Pure TypeScript, Zero Secrets).
 *
 * Security rule (AGENTS.md & docs/SECURITY.md):
 *  - NEVER store API keys or `.env` files in the repository.
 *  - Only non-secret public endpoint URLs (`VITE_PUBLIC_TTS_BASE_URL`) may be configured here.
 */

export const DEFAULT_LOCAL_TTS_BASE_URL = 'http://127.0.0.1:5050/v1';

/**
 * Optional permanent Cloud TTS Server URL (e.g. Render.com or Hugging Face Spaces).
 * Paste your deployed HTTPS endpoint here (e.g. `'https://your-tts.onrender.com/v1'`)
 * OR set GitHub Actions Repository Variable `VITE_PUBLIC_TTS_BASE_URL` for GitHub Pages.
 */
const HARDCODED_PUBLIC_TTS_BASE_URL = '';

function readEnvPublicTtsUrl(): string {
  try {
    const raw = (import.meta as { env?: Record<string, unknown> }).env?.VITE_PUBLIC_TTS_BASE_URL;
    return typeof raw === 'string' ? raw.trim() : '';
  } catch {
    return '';
  }
}

export const PUBLIC_CLOUD_TTS_BASE_URL: string =
  readEnvPublicTtsUrl() || HARDCODED_PUBLIC_TTS_BASE_URL.trim();

export interface DefaultTtsEndpointResolution {
  baseUrl: string;
  providerMode: 'local-free';
  isPublicCloud: boolean;
}

/**
 * Resolves the default zero-config TTS endpoint:
 *  - Uses `PUBLIC_CLOUD_TTS_BASE_URL` (keyless project server) when configured.
 *  - Otherwise defaults to `DEFAULT_LOCAL_TTS_BASE_URL` (`http://127.0.0.1:5050/v1`).
 */
export function resolveDefaultTtsEndpoint(
  publicUrlOverride?: string,
): DefaultTtsEndpointResolution {
  const candidate = (publicUrlOverride ?? PUBLIC_CLOUD_TTS_BASE_URL).trim();
  if (candidate) {
    return {
      baseUrl: candidate,
      providerMode: 'local-free',
      isPublicCloud: true,
    };
  }
  return {
    baseUrl: DEFAULT_LOCAL_TTS_BASE_URL,
    providerMode: 'local-free',
    isPublicCloud: false,
  };
}

/**
 * Returns `true` when `url` points to the project's own keyless public Cloud TTS server.
 */
export function isProjectPublicTtsUrl(url: string, publicUrlOverride?: string): boolean {
  const target = url.trim();
  const configured = (publicUrlOverride ?? PUBLIC_CLOUD_TTS_BASE_URL).trim();
  if (!target || !configured) return false;
  try {
    return new URL(target).origin.toLowerCase() === new URL(configured).origin.toLowerCase();
  } catch {
    return false;
  }
}
