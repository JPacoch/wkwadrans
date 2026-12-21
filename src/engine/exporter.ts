import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { ASPECT_RATIOS } from '../config/city';
import { buildExportFilename } from '../utils/format';
import type { GifWorkerRequest, GifWorkerResponse } from './gif.worker';
import {
  renderFrame,
  StaticLayerCache,
  type AnyCanvas2DContext,
  type ExportRenderState,
} from './renderer';

export type ExportFormat = 'mp4' | 'gif';

export interface ExportProgress {
  phase: 'preparing' | 'rendering' | 'encoding' | 'finalizing';
  frame: number;
  totalFrames: number;
  percent: number;
  label: string;
}

export interface ExportOptions {
  appSlug: string;
  citySlug: string;
  format: ExportFormat;
  state: ExportRenderState;
  signal: AbortSignal;
  onProgress: (progress: ExportProgress) => void;
}

export interface ExportResult {
  blob: Blob;
  filename: string;
  format: 'mp4' | 'webm' | 'gif';
  usedFallback?: boolean;
  notice?: string;
}

const HOLD_SECONDS = 1.5;
const MP4_FPS = 30;
const GIF_FPS = 24;

export class ExportAbortError extends Error {
  constructor() {
    super('Eksport został anulowany.');
    this.name = 'ExportAbortError';
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new ExportAbortError();
  }
}

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, 0);
  });
}

function createExportCanvas(
  width: number,
  height: number,
  willReadFrequently = false,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', {
    alpha: false,
    willReadFrequently,
  });
  if (!ctx) {
    throw new Error('Nie udało się utworzyć kontekstu Canvas 2D do eksportu. Spróbuj ponownie.');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx };
}

function cleanupCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 1;
  canvas.height = 1;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function ensureFontsLoaded(): Promise<void> {
  if (typeof document !== 'undefined' && 'fonts' in document) {
    try {
      await Promise.all([
        document.fonts.load('400 16px "Plus Jakarta Sans"'),
        document.fonts.load('500 20px "Plus Jakarta Sans"'),
        document.fonts.load('600 32px "Plus Jakarta Sans"'),
        document.fonts.load('700 56px "Plus Jakarta Sans"'),
      ]);
      await document.fonts.ready;
    } catch {
      // Proceed with fallback fonts if blocked
    }
  }
}

interface ResolvedVideoCodec {
  muxerCodec: 'avc' | 'vp9';
  encoderConfig: VideoEncoderConfig;
}

const SAFE_COLOR_PRIMARIES = new Set(['bt709', 'bt470bg', 'smpte170m']);
const SAFE_COLOR_TRANSFERS = new Set(['bt709', 'smpte170m', 'iec61966-2-1']);
const SAFE_COLOR_MATRICES = new Set(['rgb', 'bt709', 'bt470bg', 'smpte170m']);

const DEFAULT_COLOR_SPACE: VideoColorSpaceInit = {
  primaries: 'bt709',
  transfer: 'bt709',
  matrix: 'bt709',
  fullRange: false,
};

function sanitizeColorSpace(cs?: VideoColorSpaceInit | null): VideoColorSpaceInit {
  if (!cs) return DEFAULT_COLOR_SPACE;
  return {
    primaries: cs.primaries && SAFE_COLOR_PRIMARIES.has(cs.primaries) ? cs.primaries : 'bt709',
    transfer: cs.transfer && SAFE_COLOR_TRANSFERS.has(cs.transfer) ? cs.transfer : 'bt709',
    matrix: cs.matrix && SAFE_COLOR_MATRICES.has(cs.matrix) ? cs.matrix : 'bt709',
    fullRange: Boolean(cs.fullRange),
  };
}

async function resolveSupportedMp4Codecs(
  width: number,
  height: number,
  fps: number,
): Promise<ResolvedVideoCodec[]> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    return [];
  }

  const pixels = width * height;
  const bitrate = pixels > 1_500_000 ? 16_000_000 : pixels > 1_000_000 ? 12_000_000 : 9_000_000;

  const candidates: Array<{ muxerCodec: 'avc' | 'vp9'; codec: string }> = [
    { muxerCodec: 'avc', codec: 'avc1.64002a' },
    { muxerCodec: 'avc', codec: 'avc1.640028' },
    { muxerCodec: 'avc', codec: 'avc1.4d002a' },
    { muxerCodec: 'avc', codec: 'avc1.4d0028' },
    { muxerCodec: 'avc', codec: 'avc1.42002a' },
    { muxerCodec: 'avc', codec: 'avc1.420028' },
    { muxerCodec: 'avc', codec: 'avc1.42E01F' },
    { muxerCodec: 'vp9', codec: 'vp09.00.41.08' },
  ];

  const resolved: ResolvedVideoCodec[] = [];
  const seenFamily = new Set<'avc' | 'vp9'>();
  const accelModes: HardwareAcceleration[] = ['no-preference', 'prefer-software'];
  for (const cand of candidates) {
    if (seenFamily.has(cand.muxerCodec)) continue;
    for (const hardwareAcceleration of accelModes) {
      const config: VideoEncoderConfig = {
        codec: cand.codec,
        width,
        height,
        bitrate,
        framerate: fps,
        latencyMode: 'quality',
        hardwareAcceleration,
        ...(cand.muxerCodec === 'avc' ? { avc: { format: 'avc' as const } } : {}),
      };
      try {
        const support = await VideoEncoder.isConfigSupported(config);
        if (support.supported) {
          resolved.push({
            muxerCodec: cand.muxerCodec,
            encoderConfig: {
              ...(support.config ?? config),
              ...(cand.muxerCodec === 'avc' ? { avc: { format: 'avc' as const } } : {}),
            },
          });
          seenFamily.add(cand.muxerCodec);
          break;
        }
      } catch {
        // Try next codec
      }
    }
  }
  return resolved;
}

async function exportMp4WebCodecs(
  options: ExportOptions,
  resolved: ResolvedVideoCodec,
  width: number,
  height: number,
): Promise<ExportResult> {
  const { state, signal, onProgress, appSlug, citySlug } = options;
  const animFrames = Math.round(state.durationSeconds * MP4_FPS);
  const holdFrames = Math.round(HOLD_SECONDS * MP4_FPS);
  const totalFrames = animFrames + holdFrames;
  const frameDurationUs = Math.round(1_000_000 / MP4_FPS);

  const { canvas, ctx } = createExportCanvas(width, height, false);
  const cache = new StaticLayerCache();

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: resolved.muxerCodec,
      width,
      height,
      frameRate: MP4_FPS,
    },
    fastStart: 'in-memory',
  });

  let encoderError: Error | null = null;
  let chunkCount = 0;
  let hasDecoderConfig = false;
  let hasAvcDescription = false;

  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      try {
        let nextMeta: EncodedVideoChunkMetadata | undefined = meta;
        if (meta?.decoderConfig) {
          const dc = meta.decoderConfig;
          if (dc.description && dc.description.byteLength > 0) {
            hasAvcDescription = true;
          }
          nextMeta = {
            ...meta,
            decoderConfig: {
              ...dc,
              codec: dc.codec || resolved.encoderConfig.codec,
              codedWidth: dc.codedWidth ?? width,
              codedHeight: dc.codedHeight ?? height,
              colorSpace: sanitizeColorSpace(dc.colorSpace),
            },
          };
          hasDecoderConfig = true;
        } else if (!hasDecoderConfig && resolved.muxerCodec === 'vp9') {
          // Firefox WebCodecs VP9 often omits meta.decoderConfig; mp4-muxer requires codec + colorSpace for vpcC/colr
          nextMeta = {
            ...(meta ?? {}),
            decoderConfig: {
              codec: resolved.encoderConfig.codec,
              codedWidth: width,
              codedHeight: height,
              colorSpace: DEFAULT_COLOR_SPACE,
            },
          };
          hasDecoderConfig = true;
        } else if (!hasDecoderConfig && resolved.muxerCodec === 'avc') {
          throw new Error('Koder H.264 nie zwrócił metadanych decoderConfig.');
        }
        muxer.addVideoChunk(chunk, nextMeta);
        chunkCount++;
        if (resolved.muxerCodec === 'avc' && !hasAvcDescription) {
          throw new Error('Koder H.264 nie zwrócił rekordu avcC.');
        }
      } catch (err) {
        encoderError = err instanceof Error ? err : new Error(String(err));
      }
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });

  try {
    encoder.configure(resolved.encoderConfig);

    for (let i = 0; i < totalFrames; i++) {
      throwIfAborted(signal);
      if (encoderError) throw encoderError;

      const isHold = i >= animFrames;
      const animProgress = i / Math.max(1, animFrames - 1);
      const simTime = isHold
        ? state.route.maxSeconds
        : Math.min(state.route.maxSeconds, animProgress * state.route.maxSeconds);

      renderFrame(ctx as AnyCanvas2DContext, state, simTime, animProgress, cache);

      const timestamp = i * frameDurationUs;
      const frame = new VideoFrame(canvas, { timestamp, duration: frameDurationUs });
      try {
        const keyFrame = i === 0 || i % (MP4_FPS * 2) === 0;
        encoder.encode(frame, { keyFrame });
      } finally {
        frame.close();
      }

      while (encoder.encodeQueueSize > 8) {
        throwIfAborted(signal);
        if (encoderError) throw encoderError;
        await yieldToMain();
      }

      const shown = i + 1;
      onProgress({
        phase: 'rendering',
        frame: shown,
        totalFrames,
        percent: Math.round((shown / totalFrames) * 95),
        label: `Renderowanie klatki ${shown} z ${totalFrames}…`,
      });

      if (i % 2 === 1) {
        await yieldToMain();
      }
    }

    throwIfAborted(signal);
    onProgress({
      phase: 'finalizing',
      frame: totalFrames,
      totalFrames,
      percent: 97,
      label: 'Zapisywanie pliku MP4…',
    });

    await encoder.flush();
    if (encoderError) throw encoderError;
    if (chunkCount === 0 || !hasDecoderConfig || (resolved.muxerCodec === 'avc' && !hasAvcDescription)) {
      throw new Error('Koder wideo nie wygenerował poprawnej konfiguracji strumienia MP4.');
    }
    muxer.finalize();

    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    const filename = buildExportFilename(
      appSlug,
      citySlug,
      state.mode,
      state.viewMode,
      state.catA,
      state.catB,
      'mp4',
    );
    return { blob, filename, format: 'mp4' };
  } finally {
    if (encoder.state !== 'closed') {
      try {
        encoder.close();
      } catch {
        // Ignore close errors after abort
      }
    }
    cache.clear();
    cleanupCanvas(canvas);
  }
}

async function exportWebmFallback(
  options: ExportOptions,
  width: number,
  height: number,
): Promise<ExportResult> {
  const { state, signal, onProgress, appSlug, citySlug } = options;
  if (typeof MediaRecorder === 'undefined') {
    throw new Error(
      'Ta przeglądarka nie obsługuje eksportu MP4 ani WebM. Otwórz aplikację w Chrome lub Edge albo pobierz GIF.',
    );
  }

  const mimeTypes = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  const mimeType = mimeTypes.find((m) => MediaRecorder.isTypeSupported(m));
  if (!mimeType) {
    throw new Error('Ta przeglądarka nie obsługuje kodowania MP4 ani WebM. Wybierz eksport GIF.');
  }

  const fps = 30;
  const animFrames = Math.round(state.durationSeconds * fps);
  const holdFrames = Math.round(HOLD_SECONDS * fps);
  const totalFrames = animFrames + holdFrames;

  const { canvas, ctx } = createExportCanvas(width, height, false);
  const cache = new StaticLayerCache();
  const stream = canvas.captureStream(fps);
  const chunks: BlobPart[] = [];
  const recorder = new MediaRecorder(stream, {
    mimeType,
    videoBitsPerSecond: 12_000_000,
  });

  recorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) chunks.push(ev.data);
  };

  const stopped = new Promise<void>((resolve, reject) => {
    recorder.onstop = () => resolve();
    recorder.onerror = () => reject(new Error('Nie udało się zapisać pliku WebM. Spróbuj ponownie.'));
  });

  try {
    recorder.start(250);
    const frameMs = 1000 / fps;

    for (let i = 0; i < totalFrames; i++) {
      throwIfAborted(signal);
      const t0 = performance.now();
      const isHold = i >= animFrames;
      const animProgress = i / Math.max(1, animFrames - 1);
      const simTime = isHold
        ? state.route.maxSeconds
        : Math.min(state.route.maxSeconds, animProgress * state.route.maxSeconds);

      renderFrame(ctx as AnyCanvas2DContext, state, simTime, animProgress, cache);

      const shown = i + 1;
      onProgress({
        phase: 'rendering',
        frame: shown,
        totalFrames,
        percent: Math.round((shown / totalFrames) * 95),
        label: `Renderowanie klatki ${shown} z ${totalFrames}…`,
      });

      const elapsed = performance.now() - t0;
      await new Promise((r) => window.setTimeout(r, Math.max(0, frameMs - elapsed)));
    }

    throwIfAborted(signal);
    onProgress({
      phase: 'finalizing',
      frame: totalFrames,
      totalFrames,
      percent: 98,
      label: 'Zapisywanie pliku WebM…',
    });

    recorder.stop();
    await stopped;

    const blob = new Blob(chunks, { type: mimeType });
    const filename = buildExportFilename(
      appSlug,
      citySlug,
      state.mode,
      state.viewMode,
      state.catA,
      state.catB,
      'webm',
    );
    return {
      blob,
      filename,
      format: 'webm',
      usedFallback: true,
      notice: 'Przeglądarka nie obsługuje kodowania MP4 (WebCodecs) - zapisano plik WebM.',
    };
  } finally {
    if (recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // Ignore
      }
    }
    for (const track of stream.getTracks()) track.stop();
    cache.clear();
    cleanupCanvas(canvas);
  }
}

async function exportGif(options: ExportOptions): Promise<ExportResult> {
  const { state, signal, onProgress, appSlug, citySlug } = options;
  const spec = ASPECT_RATIOS[state.ratio];
  const width = spec.gifWidth;
  const height = spec.gifHeight;
  const delayMs = Math.round(1000 / GIF_FPS);
  const animFrames = Math.round(state.durationSeconds * GIF_FPS);
  const settleFrames = Math.round(0.5 * GIF_FPS);
  const totalFrames = animFrames + settleFrames + 1;

  const { canvas, ctx } = createExportCanvas(width, height, true);
  const cache = new StaticLayerCache();
  const worker = new Worker(new URL('./gif.worker.ts', import.meta.url), { type: 'module' });

  const waitMessage = <T extends GifWorkerResponse['type']>(
    expectedType: T,
  ): Promise<Extract<GifWorkerResponse, { type: T }>> =>
    new Promise((resolve, reject) => {
      const onAbort = () => reject(new ExportAbortError());
      signal.addEventListener('abort', onAbort, { once: true });

      const cleanup = () => {
        signal.removeEventListener('abort', onAbort);
        worker.onmessage = null;
        worker.onerror = null;
      };

      worker.onerror = (ev) => {
        cleanup();
        reject(new Error(ev.message || 'Błąd kodowania GIF. Spróbuj ponownie.'));
      };
      worker.onmessage = (ev: MessageEvent<GifWorkerResponse>) => {
        const msg = ev.data;
        if (msg.type === 'error') {
          cleanup();
          reject(new Error(msg.message));
          return;
        }
        if (msg.type === expectedType) {
          cleanup();
          resolve(msg as Extract<GifWorkerResponse, { type: T }>);
        }
      };
    });

  try {
    throwIfAborted(signal);
    onProgress({
      phase: 'preparing',
      frame: 0,
      totalFrames,
      percent: 1,
      label: 'Budowanie palety kolorów GIF…',
    });

    const sampleFractions = [0.35, 0.7, 1.0];
    const sampleStride = 3;
    const pixelCount = width * height;
    const samplePerFrame = Math.ceil(pixelCount / sampleStride);
    const sampleBuf = new Uint8Array(samplePerFrame * sampleFractions.length * 4);
    let sPos = 0;

    for (const frac of sampleFractions) {
      renderFrame(ctx as AnyCanvas2DContext, state, state.route.maxSeconds * frac, frac, cache);
      const img = ctx.getImageData(0, 0, width, height).data;
      for (let p = 0; p < pixelCount; p += sampleStride) {
        const off = p * 4;
        sampleBuf[sPos++] = img[off]!;
        sampleBuf[sPos++] = img[off + 1]!;
        sampleBuf[sPos++] = img[off + 2]!;
        sampleBuf[sPos++] = 255;
      }
    }

    const readyPromise = waitMessage('ready');
    const initMsg: GifWorkerRequest = {
      type: 'init',
      width,
      height,
      paletteSample: sampleBuf.buffer,
    };
    worker.postMessage(initMsg, [sampleBuf.buffer]);
    await readyPromise;

    for (let i = 0; i < totalFrames; i++) {
      throwIfAborted(signal);
      const isLast = i === totalFrames - 1;
      const isHold = i >= animFrames;
      const animProgress = i / Math.max(1, animFrames - 1);
      const simTime = isHold
        ? state.route.maxSeconds
        : Math.min(state.route.maxSeconds, animProgress * state.route.maxSeconds);

      renderFrame(ctx as AnyCanvas2DContext, state, simTime, animProgress, cache);
      const imageData = ctx.getImageData(0, 0, width, height);
      const rgba = imageData.data.buffer;

      const frameDelay = isLast ? Math.round((HOLD_SECONDS - 0.5) * 1000) : delayMs;
      const ackPromise = waitMessage('ack');
      const frameMsg: GifWorkerRequest = {
        type: 'frame',
        frameIndex: i,
        rgba,
        delayMs: frameDelay,
      };
      worker.postMessage(frameMsg, [rgba]);
      await ackPromise;

      const shown = i + 1;
      onProgress({
        phase: 'encoding',
        frame: shown,
        totalFrames,
        percent: Math.round(4 + (shown / totalFrames) * 92),
        label: `Renderowanie klatki ${shown} z ${totalFrames}…`,
      });
    }

    throwIfAborted(signal);
    onProgress({
      phase: 'finalizing',
      frame: totalFrames,
      totalFrames,
      percent: 98,
      label: 'Zapisywanie pliku GIF…',
    });

    const donePromise = waitMessage('done');
    worker.postMessage({ type: 'finish' } satisfies GifWorkerRequest);
    const done = await donePromise;

    const blob = new Blob([done.bytes], { type: 'image/gif' });
    const filename = buildExportFilename(
      appSlug,
      citySlug,
      state.mode,
      state.viewMode,
      state.catA,
      state.catB,
      'gif',
    );
    return { blob, filename, format: 'gif' };
  } finally {
    worker.terminate();
    cache.clear();
    cleanupCanvas(canvas);
  }
}

export async function exportAnimation(options: ExportOptions): Promise<ExportResult> {
  const { format, state, signal, onProgress } = options;
  throwIfAborted(signal);

  const spec = ASPECT_RATIOS[state.ratio];
  const approxFrames =
    format === 'mp4'
      ? Math.round((state.durationSeconds + HOLD_SECONDS) * MP4_FPS)
      : Math.round((state.durationSeconds + 0.5) * GIF_FPS) + 1;

  onProgress({
    phase: 'preparing',
    frame: 0,
    totalFrames: approxFrames,
    percent: 0,
    label: 'Przygotowywanie eksportu…',
  });

  await ensureFontsLoaded();
  throwIfAborted(signal);

  if (format === 'gif') {
    return exportGif(options);
  }

  const candidates = await resolveSupportedMp4Codecs(spec.mp4Width, spec.mp4Height, MP4_FPS);
  throwIfAborted(signal);

  for (const resolved of candidates) {
    try {
      return await exportMp4WebCodecs(options, resolved, spec.mp4Width, spec.mp4Height);
    } catch (err) {
      if (err instanceof ExportAbortError || signal.aborted) {
        throw err;
      }
      // Try next WebCodecs codec or fall back to MediaRecorder/WebM
    }
  }
  return exportWebmFallback(options, spec.mp4Width, spec.mp4Height);
}
