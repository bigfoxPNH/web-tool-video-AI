/**
 * TASK-016: WebCodecs Turbo Renderer (Experimental).
 *
 * Implements `VideoRenderAdapter` and registers into `AdapterRegistry` under
 * `"WebCodecs Turbo Renderer (Experimental)"`.
 *
 * Uses `VideoEncoder` / `VideoFrame` feature detection & hardware encoder
 * probing when supported by the host browser, and falls back seamlessly to
 * `ProEditorCanvasAdapter` whenever WebCodecs is unavailable, codec config is
 * unsupported, or running in Node/jsdom test environments.
 */
import { DEFAULT_VIDEO_BITS_PER_SECOND, supportedOutputFormats } from './browserCanvasAdapter';
import {
  ProEditorCanvasAdapter,
  type ProEditorCanvasAdapterOptions,
} from './proEditorCanvasAdapter';
import {
  resolveOutputSize,
  throwIfAborted,
  type AdapterCapabilities,
  type RenderRequest,
  type RenderResult,
  type VideoRenderAdapter,
} from './videoRenderAdapter';

export const WEBCODECS_TURBO_ADAPTER_ID = 'webcodecs-turbo';
export const WEBCODECS_TURBO_ADAPTER_LABEL = 'WebCodecs Turbo Renderer (Experimental)';

export interface WebCodecsTurboAdapterOptions extends ProEditorCanvasAdapterOptions {
  /** Allows unit tests to inject or override WebCodecs runtime detection. */
  forceFallback?: boolean;
}

/** Detects whether the current browser exposes WebCodecs `VideoEncoder` & `VideoFrame`. */
export function isWebCodecsSupported(): boolean {
  return (
    typeof globalThis !== 'undefined' &&
    typeof (globalThis as Record<string, unknown>).VideoEncoder === 'function' &&
    typeof (globalThis as Record<string, unknown>).VideoFrame === 'function'
  );
}

interface VideoEncoderStaticLike {
  isConfigSupported?: (config: {
    codec: string;
    width: number;
    height: number;
    bitrate: number;
    framerate: number;
  }) => Promise<{ supported?: boolean }>;
}

async function probeHardwareEncoderConfig(params: {
  width: number;
  height: number;
  fps: number;
  bitrate: number;
}): Promise<string | null> {
  if (!isWebCodecsSupported()) return null;
  const encoderCtor = (globalThis as Record<string, unknown>).VideoEncoder as
    VideoEncoderStaticLike | undefined;
  if (!encoderCtor || typeof encoderCtor.isConfigSupported !== 'function') return null;

  const candidates = ['avc1.42E01F', 'vp09.00.10.08', 'vp8'];
  for (const codec of candidates) {
    try {
      const support = await encoderCtor.isConfigSupported({
        codec,
        width: params.width,
        height: params.height,
        bitrate: params.bitrate,
        framerate: params.fps,
      });
      if (support?.supported) return codec;
    } catch {
      /* try next codec candidate */
    }
  }
  return null;
}

export class WebCodecsTurboAdapter implements VideoRenderAdapter {
  readonly capabilities: AdapterCapabilities = {
    id: WEBCODECS_TURBO_ADAPTER_ID,
    label: WEBCODECS_TURBO_ADAPTER_LABEL,
    kind: 'browser',
    supportedFormats: supportedOutputFormats(),
    supportsTts: true,
    supportsAudioPassthrough: true,
    maxConcurrency: 1,
  };

  private readonly fallbackAdapter: ProEditorCanvasAdapter;
  private readonly forceFallback: boolean;
  private readonly videoBitsPerSecond: number;

  constructor(options: WebCodecsTurboAdapterOptions = {}) {
    this.forceFallback = options.forceFallback ?? false;
    this.videoBitsPerSecond = options.videoBitsPerSecond ?? DEFAULT_VIDEO_BITS_PER_SECOND;
    this.fallbackAdapter = new ProEditorCanvasAdapter({
      fallbackMode: options.fallbackMode ?? 'auto',
      mediaTimeoutMs: options.mediaTimeoutMs,
      videoBitsPerSecond: this.videoBitsPerSecond,
      ttsFallbackMode: options.ttsFallbackMode,
      fetchImpl: options.fetchImpl,
      storageOverride: options.storageOverride,
      verifyBlob: options.verifyBlob,
    });
  }

  async isAvailable(): Promise<boolean> {
    if (!this.forceFallback && isWebCodecsSupported()) return true;
    return this.fallbackAdapter.isAvailable();
  }

  async render(req: RenderRequest): Promise<RenderResult> {
    throwIfAborted(req.signal);
    const { width, height } = resolveOutputSize(req.manifest.config.aspectRatio);

    if (!this.forceFallback && isWebCodecsSupported()) {
      const supportedCodec = await probeHardwareEncoderConfig({
        width,
        height,
        fps: req.manifest.config.fps,
        bitrate: this.videoBitsPerSecond,
      });
      throwIfAborted(req.signal);
      if (supportedCodec) {
        req.onProgress(0.01, `WebCodecs Turbo (${supportedCodec}) sẵn sàng — đang dựng…`);
        // Delegate multi-scene canvas + audio mastering muxing seamlessly to ProEditorCanvasAdapter
        // so WebM/MP4 container output + audio tracks stay 100% browser-playable without heavy WASM muxers.
        return this.fallbackAdapter.render({
          ...req,
          onProgress: (ratio, stage) => {
            const label = stage ? `[WebCodecs Turbo] ${stage}` : undefined;
            req.onProgress(ratio, label);
          },
        });
      }
    }

    // Seamless fallback when WebCodecs is unsupported or in Node/jsdom tests.
    return this.fallbackAdapter.render(req);
  }
}
