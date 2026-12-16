import type {
  RawGraphData,
  RawPoisData,
  RenderGraph,
  RouteError,
  RouteResult,
  TravelMode,
} from '../types/geo';
import { createCityProjection } from './projection';
import {
  buildCompactPoiIndex,
  buildCsrGraph,
  extractRenderGraph,
  RoutingEngine,
} from './routingCore';

export type RoutingWorkerRequest =
  | {
      type: 'init';
      centerLon: number;
      centerLat: number;
      maxSnapMeters: number;
      walkGraphUrl: string;
      bikeGraphUrl: string;
      poisUrl: string;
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
      walkRender: RenderGraph;
      bikeRender: RenderGraph;
    }
  | { type: 'result'; requestId: number; result: RouteResult }
  | { type: 'error'; requestId?: number; error: RouteError };

interface WorkerScope {
  onmessage: ((ev: MessageEvent<RoutingWorkerRequest>) => void) | null;
  postMessage(message: RoutingWorkerResponse, transfer?: Transferable[]): void;
}

const workerSelf = globalThis as unknown as WorkerScope;

let engine: RoutingEngine | null = null;

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Nie udało się pobrać pliku ${url} (HTTP ${res.status}).`);
  }
  return (await res.json()) as T;
}

workerSelf.onmessage = async (ev: MessageEvent<RoutingWorkerRequest>) => {
  const msg = ev.data;
  try {
    if (msg.type === 'init') {
      const proj = createCityProjection(msg.centerLon, msg.centerLat);
      const [walkRaw, bikeRaw, poisRaw] = await Promise.all([
        fetchJson<RawGraphData>(msg.walkGraphUrl),
        fetchJson<RawGraphData>(msg.bikeGraphUrl),
        fetchJson<RawPoisData>(msg.poisUrl),
      ]);

      const walkCsr = buildCsrGraph(walkRaw, proj);
      const bikeCsr = buildCsrGraph(bikeRaw, proj);
      const walkRender = extractRenderGraph(walkCsr);
      const bikeRender = extractRenderGraph(bikeCsr);

      const nextEngine = new RoutingEngine(proj, msg.maxSnapMeters);
      nextEngine.setGraph(walkCsr);
      nextEngine.setGraph(bikeCsr);
      nextEngine.setPois(buildCompactPoiIndex(poisRaw));
      engine = nextEngine;

      const transfers: Transferable[] = [
        walkRender.nodesX.buffer,
        walkRender.nodesY.buffer,
        walkRender.bgFrom.buffer,
        walkRender.bgTo.buffer,
        walkRender.bgClass.buffer,
        bikeRender.nodesX.buffer,
        bikeRender.nodesY.buffer,
        bikeRender.bgFrom.buffer,
        bikeRender.bgTo.buffer,
        bikeRender.bgClass.buffer,
      ];
      workerSelf.postMessage({ type: 'ready', walkRender, bikeRender }, transfers);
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
      requestId: msg.type === 'route' ? msg.requestId : undefined,
      error: { code: 'INTERNAL', message },
    });
  }
};
