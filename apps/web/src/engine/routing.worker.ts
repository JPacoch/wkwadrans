import type {
  RawPoisData,
  RenderGraph,
  RouteError,
  RouteResult,
  TravelMode,
} from '../types/geo';
import { createCityProjection, type CityProjection } from './projection';
import {
  buildCompactPoiIndex,
  extractRenderGraph,
  parseBinaryCsrGraph,
  RoutingEngine,
} from './routingCore';

export type RoutingWorkerRequest =
  | {
      type: 'init';
      centerLon: number;
      centerLat: number;
      cityLocative: string;
      maxSnapMeters: number;
      initialMode: TravelMode;
      graphUrl: string;
      poisUrl: string;
    }
  | {
      type: 'loadMode';
      requestId: number;
      mode: TravelMode;
      graphUrl: string;
    }
  | {
      type: 'route';
      requestId: number;
      startLon: number;
      startLat: number;
      mode: TravelMode;
      maxSeconds: number;
    };

export type RoutingWorkerResponse =
  | {
      type: 'ready';
      mode: TravelMode;
      renderGraph: RenderGraph;
    }
  | {
      type: 'modeReady';
      requestId: number;
      mode: TravelMode;
      renderGraph: RenderGraph;
    }
  | { type: 'result'; requestId: number; result: RouteResult }
  | { type: 'error'; requestId?: number; error: RouteError };

interface WorkerScope {
  onmessage: ((ev: MessageEvent<RoutingWorkerRequest>) => void) | null;
  postMessage(message: RoutingWorkerResponse, transfer?: Transferable[]): void;
}

const workerSelf = globalThis as unknown as WorkerScope;

let engine: RoutingEngine | null = null;
let projection: CityProjection | null = null;

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Nie udało się pobrać pliku ${url} (HTTP ${res.status}).`);
  }
  return (await res.json()) as T;
}

async function fetchBinary(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Nie udało się pobrać pliku ${url} (HTTP ${res.status}).`);
  }
  const raw = await res.arrayBuffer();
  if (raw.byteLength >= 2) {
    const head = new Uint8Array(raw, 0, 2);
    // Transparently decompress gzip-packed WKWG graphs (0x1f 0x8b magic)
    if (head[0] === 0x1f && head[1] === 0x8b) {
      if (typeof DecompressionStream === 'undefined') {
        throw new Error(
          'Twoja przeglądarka nie obsługuje natywnej dekompresji mapy (DecompressionStream).',
        );
      }
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'));
      return new Response(stream).arrayBuffer();
    }
  }
  return raw;
}

function renderGraphTransfers(rg: RenderGraph): Transferable[] {
  return [
    rg.nodesX.buffer,
    rg.nodesY.buffer,
    rg.bgFrom.buffer,
    rg.bgTo.buffer,
    rg.bgClass.buffer,
  ];
}

workerSelf.onmessage = async (ev: MessageEvent<RoutingWorkerRequest>) => {
  const msg = ev.data;
  try {
    if (msg.type === 'init') {
      const proj = createCityProjection(msg.centerLon, msg.centerLat);
      projection = proj;
      const [graphBuf, poisRaw] = await Promise.all([
        fetchBinary(msg.graphUrl),
        fetchJson<RawPoisData>(msg.poisUrl),
      ]);

      const csr = parseBinaryCsrGraph(graphBuf, proj);
      const renderGraph = extractRenderGraph(csr);

      const nextEngine = new RoutingEngine(proj, msg.maxSnapMeters, msg.cityLocative);
      nextEngine.setGraph(csr);
      nextEngine.setPois(buildCompactPoiIndex(poisRaw));
      engine = nextEngine;

      workerSelf.postMessage(
        { type: 'ready', mode: msg.initialMode, renderGraph },
        renderGraphTransfers(renderGraph),
      );
      return;
    }

    if (msg.type === 'loadMode') {
      if (!engine || !projection) {
        workerSelf.postMessage({
          type: 'error',
          requestId: msg.requestId,
          error: {
            code: 'NOT_READY',
            message: 'Silnik trasowania jest jeszcze inicjalizowany.',
          },
        });
        return;
      }

      const graphBuf = await fetchBinary(msg.graphUrl);
      const csr = parseBinaryCsrGraph(graphBuf, projection);
      const renderGraph = extractRenderGraph(csr);
      engine.setGraph(csr);

      workerSelf.postMessage(
        { type: 'modeReady', requestId: msg.requestId, mode: msg.mode, renderGraph },
        renderGraphTransfers(renderGraph),
      );
      return;
    }

    if (msg.type === 'route') {
      if (!engine) {
        workerSelf.postMessage({
          type: 'error',
          requestId: msg.requestId,
          error: {
            code: 'NOT_READY',
            message: 'Silnik trasowania jest jeszcze inicjalizowany.',
          },
        });
        return;
      }

      const outcome = engine.compute(msg.startLon, msg.startLat, msg.mode, msg.maxSeconds);
      if (!outcome.ok) {
        workerSelf.postMessage({
          type: 'error',
          requestId: msg.requestId,
          error: {
            code: outcome.code,
            message: outcome.message,
          },
        });
        return;
      }

      const r = outcome.result;
      const transfers: Transferable[] = [
        r.edgeFrom.buffer,
        r.edgeTo.buffer,
        r.edgeTStart.buffer,
        r.edgeTEnd.buffer,
        r.edgeClass.buffer,
        r.poiIndex.buffer,
        r.poiCategory.buffer,
        r.poiTHit.buffer,
      ];
      workerSelf.postMessage({ type: 'result', requestId: msg.requestId, result: r }, transfers);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Nieoczekiwany błąd wyznaczania trasy.';
    workerSelf.postMessage({
      type: 'error',
      requestId: msg.type === 'init' ? undefined : msg.requestId,
      error: { code: 'INTERNAL', message },
    });
  }
};
