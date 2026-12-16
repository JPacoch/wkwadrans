import { applyPalette, GIFEncoder, quantize, type GifEncoderInstance, type Palette } from 'gifenc';

export type GifWorkerRequest =
  | {
      type: 'init';
      width: number;
      height: number;
      /** Reference RGBA buffer (e.g. final + mid frame mix) used to compute one flicker-free 256-color palette */
      paletteSample: ArrayBuffer;
    }
  | {
      type: 'frame';
      frameIndex: number;
      rgba: ArrayBuffer;
      delayMs: number;
    }
  | { type: 'finish' };

export type GifWorkerResponse =
  | { type: 'ready' }
  | { type: 'ack'; frameIndex: number }
  | { type: 'done'; bytes: ArrayBuffer }
  | { type: 'error'; message: string };

interface WorkerScope {
  onmessage: ((ev: MessageEvent<GifWorkerRequest>) => void) | null;
  postMessage(message: GifWorkerResponse, transfer?: Transferable[]): void;
}

const workerSelf = globalThis as unknown as WorkerScope;

let encoder: GifEncoderInstance | null = null;
let palette: Palette | null = null;
let width = 0;
let height = 0;
let isFirst = true;

workerSelf.onmessage = (ev: MessageEvent<GifWorkerRequest>) => {
  const msg = ev.data;
  try {
    if (msg.type === 'init') {
      width = msg.width;
      height = msg.height;
      const sample = new Uint8Array(msg.paletteSample);
      palette = quantize(sample, 256, { format: 'rgb565' });
      encoder = GIFEncoder({ initialCapacity: 1024 * 1024 });
      isFirst = true;
      workerSelf.postMessage({ type: 'ready' });
      return;
    }

    if (msg.type === 'frame') {
      if (!encoder || !palette) {
        throw new Error('Koder GIF nie został zainicjalizowany.');
      }
      const rgba = new Uint8Array(msg.rgba);
      const indexed = applyPalette(rgba, palette, 'rgb565');
      encoder.writeFrame(indexed, width, height, {
        palette: isFirst ? palette : undefined,
        delay: msg.delayMs,
        repeat: 0,
      });
      isFirst = false;
      workerSelf.postMessage({ type: 'ack', frameIndex: msg.frameIndex });
      return;
    }

    if (msg.type === 'finish') {
      if (!encoder) {
        throw new Error('Koder GIF nie został zainicjalizowany.');
      }
      encoder.finish();
      const bytes = encoder.bytes();
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      encoder = null;
      palette = null;
      workerSelf.postMessage({ type: 'done', bytes: copy.buffer }, [copy.buffer]);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Błąd kodowania pliku GIF.';
    workerSelf.postMessage({ type: 'error', message });
  }
};
