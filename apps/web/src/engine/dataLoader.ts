import type {
  CityConfig,
  CityId,
  LoadedCityData,
  ParkCenterMarker,
  ProjectedBasemap,
  ProjectedDistrict,
  ProjectedParkShape,
  ProjectedPoiData,
  RawBasemapData,
  RawPoisData,
  RawStreetTuple,
  RenderGraph,
  RouteError,
  RouteResult,
  StreetRecord,
  TravelMode,
} from '../types/geo';
import { foldPolish } from '../utils/format';
import { createProjectionForCity, type CityProjection } from './projection';
import type { RoutingWorkerRequest, RoutingWorkerResponse } from './routing.worker';

export interface RoutingClient {
  ensureMode(mode: TravelMode): Promise<RenderGraph>;
  compute(
    startLon: number,
    startLat: number,
    mode: TravelMode,
    maxSeconds?: number,
  ): Promise<RouteResult>;
  dispose(): void;
}

export interface CityBundle {
  city: CityConfig;
  projection: CityProjection;
  data: LoadedCityData;
  router: RoutingClient;
}

const DATA_HASHES: Partial<Record<CityId, string>> =
  typeof __APP_DATA_HASHES__ !== 'undefined' ? __APP_DATA_HASHES__ : {};

const EXTERNAL_DATA_ORIGIN = (
  (import.meta.env.VITE_DATA_BASE_URL as string | undefined) ?? ''
).replace(/\/+$/, '');

// Keep at most 2 city bundles hot in memory so switching between big cities never OOMs mobile Safari
const MAX_CACHED_CITIES = 2;
const bundleCache = new Map<CityId, Promise<CityBundle>>();

function resolveDataUrl(city: CityConfig, filename: string): string {
  const hash = DATA_HASHES[city.id] ?? '';
  let url: URL;
  if (EXTERNAL_DATA_ORIGIN) {
    url = new URL(`${EXTERNAL_DATA_ORIGIN}/${city.slug}/${filename}`);
  } else {
    const base = import.meta.env.BASE_URL.replace(/\/$/, '');
    const dir = city.dataBaseUrl.startsWith('/') ? city.dataBaseUrl : `/${city.dataBaseUrl}`;
    const path = `${base}${dir.replace(/\/$/, '')}/${filename}`;
    url = new URL(path, window.location.origin);
  }
  if (hash) {
    url.searchParams.set('v', hash);
  }
  return url.toString();
}

function projectFlatRing(ring: number[], proj: CityProjection): Float32Array {
  const out = new Float32Array(ring.length);
  for (let i = 0; i < ring.length; i += 2) {
    out[i] = proj.lonToX(ring[i]!);
    out[i + 1] = proj.latToY(ring[i + 1]!);
  }
  return out;
}

function projectBasemap(
  raw: RawBasemapData,
  proj: CityProjection,
  majorDistrictNames: readonly string[],
): ProjectedBasemap {
  const majorSet = new Set(majorDistrictNames);
  const [west, south, east, north] = raw.bbox;
  const districts: ProjectedDistrict[] = raw.districts.map((d) => ({
    ...d,
    x: proj.lonToX(d.lon),
    y: proj.latToY(d.lat),
    major: majorSet.has(d.name),
  }));
  // Place major districts first so label collision favors them cleanly
  districts.sort((a, b) => Number(b.major) - Number(a.major) || a.name.localeCompare(b.name, 'pl'));

  const parkShapes: ProjectedParkShape[] = [];
  const seenParkCenters = new Set<number>();
  const parkCenters: ParkCenterMarker[] = [];

  for (const rawShape of raw.parkShapes ?? []) {
    const [entityId, name, repLon, repLat, rawRings] = rawShape;
    const rings = rawRings.map((ring) => projectFlatRing(ring, proj));
    const outer = rings[0];
    if (!outer || outer.length < 6) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let k = 0; k < outer.length; k += 2) {
      const px = outer[k]!;
      const py = outer[k + 1]!;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    const repX = proj.lonToX(repLon);
    const repY = proj.latToY(repLat);
    parkShapes.push({
      entityId,
      name,
      repX,
      repY,
      rings,
      bbox: { minX, minY, maxX, maxY },
    });
    if (!seenParkCenters.has(entityId)) {
      seenParkCenters.add(entityId);
      parkCenters.push({ entityId, name, x: repX, y: repY });
    }
  }

  return {
    city: raw.city,
    bbox: raw.bbox,
    bboxMetric: {
      minX: proj.lonToX(west),
      minY: proj.latToY(south),
      maxX: proj.lonToX(east),
      maxY: proj.latToY(north),
    },
    water: raw.water.map((poly) => poly.map((ring) => projectFlatRing(ring, proj))),
    waterLines: raw.waterLines.map((line) => projectFlatRing(line, proj)),
    parks: raw.parks.map((poly) => poly.map((ring) => projectFlatRing(ring, proj))),
    parkShapes,
    parkCenters,
    districts,
  };
}

function projectPois(raw: RawPoisData, proj: CityProjection): ProjectedPoiData {
  const count = raw.items.length;
  const catCount = raw.categories.length;
  const catIdx = new Uint8Array(count);
  const entityId = new Int32Array(count);
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const walkNode = new Int32Array(count);
  const walkSnapSec = new Float32Array(count);
  const bikeNode = new Int32Array(count);
  const bikeSnapSec = new Float32Array(count);
  const names = new Array<string>(count);
  const perCatCounts = new Int32Array(catCount);

  for (let i = 0; i < count; i++) {
    const it = raw.items[i]!;
    const c = it[0];
    catIdx[i] = c;
    entityId[i] = it[1];
    x[i] = proj.lonToX(it[2]);
    y[i] = proj.latToY(it[3]);
    walkNode[i] = it[4];
    walkSnapSec[i] = it[5];
    bikeNode[i] = it[6];
    bikeSnapSec[i] = it[7];
    names[i] = it[8];
    if (c < catCount) perCatCounts[c]! += 1;
  }

  const byCategory: Int32Array[] = [];
  const cursors = new Int32Array(catCount);
  for (let c = 0; c < catCount; c++) {
    byCategory.push(new Int32Array(perCatCounts[c]!));
  }
  for (let i = 0; i < count; i++) {
    const c = catIdx[i]!;
    const arr = byCategory[c];
    if (arr) {
      arr[cursors[c]!] = i;
      cursors[c]! += 1;
    }
  }

  return {
    count,
    entityCount: raw.entityCount,
    categories: raw.categories,
    catIdx,
    entityId,
    x,
    y,
    walkNode,
    walkSnapSec,
    bikeNode,
    bikeSnapSec,
    names,
    byCategory,
  };
}

function parseStreets(raw: RawStreetTuple[]): StreetRecord[] {
  return raw.map(([name, lon, lat, district]) => ({
    name,
    folded: foldPolish(name),
    lon,
    lat,
    district,
  }));
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Nie udało się pobrać danych mapy (kod ${res.status}). Odśwież stronę i spróbuj ponownie.`);
  }
  return (await res.json()) as T;
}

export class RoutingRequestError extends Error {
  readonly code: RouteError['code'];
  constructor(error: RouteError) {
    super(error.message);
    this.name = 'RoutingRequestError';
    this.code = error.code;
  }
}

function evictOldestIfNeeded(keepCityId: CityId): void {
  while (bundleCache.size >= MAX_CACHED_CITIES) {
    let oldestKey: CityId | null = null;
    for (const k of bundleCache.keys()) {
      if (k !== keepCityId) {
        oldestKey = k;
        break;
      }
    }
    if (!oldestKey) break;
    const victim = bundleCache.get(oldestKey);
    bundleCache.delete(oldestKey);
    if (victim) {
      void victim
        .then((b) => b.router.dispose())
        .catch(() => {
          // Ignore failed bundles during eviction
        });
    }
  }
}

export function loadCityBundle(
  city: CityConfig,
  initialMode: TravelMode = 'walk',
): Promise<CityBundle> {
  const existing = bundleCache.get(city.id);
  if (existing) {
    // Refresh LRU order
    bundleCache.delete(city.id);
    bundleCache.set(city.id, existing);
    return existing.then(async (bundle) => {
      await bundle.router.ensureMode(initialMode);
      return bundle;
    });
  }

  evictOldestIfNeeded(city.id);

  const promise = (async (): Promise<CityBundle> => {
    const projection = createProjectionForCity(city);
    const worker = new Worker(new URL('./routing.worker.ts', import.meta.url), {
      type: 'module',
    });

    const graphUrlFor = (m: TravelMode) => resolveDataUrl(city, `graph-${m}.bin.gz`);
    const poisUrl = resolveDataUrl(city, 'pois.json');
    const basemapUrl = resolveDataUrl(city, 'basemap.json');
    const streetsUrl = resolveDataUrl(city, 'streets.json');

    let nextReqId = 1;
    const pendingRoutes = new Map<
      number,
      { resolve: (r: RouteResult) => void; reject: (e: Error) => void }
    >();
    const pendingModes = new Map<
      number,
      { resolve: (rg: RenderGraph) => void; reject: (e: Error) => void }
    >();
    const modePromises: Partial<Record<TravelMode, Promise<RenderGraph>>> = {};

    const workerReady = new Promise<{ mode: TravelMode; renderGraph: RenderGraph }>(
      (resolve, reject) => {
        let settled = false;
        worker.onerror = (ev) => {
          const err = new Error(
            ev.message || 'Błąd silnika trasowania. Odśwież stronę i spróbuj ponownie.',
          );
          if (!settled) {
            settled = true;
            reject(err);
          }
          for (const entry of pendingRoutes.values()) entry.reject(err);
          pendingRoutes.clear();
          for (const entry of pendingModes.values()) entry.reject(err);
          pendingModes.clear();
        };

        worker.onmessage = (ev: MessageEvent<RoutingWorkerResponse>) => {
          const msg = ev.data;
          if (msg.type === 'ready') {
            settled = true;
            resolve({ mode: msg.mode, renderGraph: msg.renderGraph });
            return;
          }
          if (msg.type === 'modeReady') {
            const entry = pendingModes.get(msg.requestId);
            if (entry) {
              pendingModes.delete(msg.requestId);
              entry.resolve(msg.renderGraph);
            }
            return;
          }
          if (msg.type === 'result') {
            const entry = pendingRoutes.get(msg.requestId);
            if (entry) {
              pendingRoutes.delete(msg.requestId);
              entry.resolve(msg.result);
            }
            return;
          }
          if (msg.type === 'error') {
            const err = new RoutingRequestError(msg.error);
            if (!settled && msg.requestId === undefined) {
              settled = true;
              reject(err);
              return;
            }
            if (msg.requestId !== undefined) {
              const rEntry = pendingRoutes.get(msg.requestId);
              if (rEntry) {
                pendingRoutes.delete(msg.requestId);
                rEntry.reject(err);
                return;
              }
              const mEntry = pendingModes.get(msg.requestId);
              if (mEntry) {
                pendingModes.delete(msg.requestId);
                mEntry.reject(err);
              }
            }
          }
        };

        const initMsg: RoutingWorkerRequest = {
          type: 'init',
          centerLon: city.centerLon,
          centerLat: city.centerLat,
          cityLocative: city.locative,
          maxSnapMeters: city.maxSnapDistanceMeters,
          initialMode,
          graphUrl: graphUrlFor(initialMode),
          poisUrl,
        };
        worker.postMessage(initMsg);
      },
    );

    try {
      const [rawBasemap, rawPois, rawStreets, initialReady] = await Promise.all([
        fetchJson<RawBasemapData>(basemapUrl),
        fetchJson<RawPoisData>(poisUrl),
        fetchJson<RawStreetTuple[]>(streetsUrl).catch((): RawStreetTuple[] => []),
        workerReady,
      ]);

      const data: LoadedCityData = {
        basemap: projectBasemap(rawBasemap, projection, city.majorDistricts),
        pois: projectPois(rawPois, projection),
        streets: parseStreets(rawStreets),
        renderGraphs: {
          [initialReady.mode]: initialReady.renderGraph,
        },
      };
      modePromises[initialReady.mode] = Promise.resolve(initialReady.renderGraph);

      const ensureMode = (mode: TravelMode): Promise<RenderGraph> => {
        const existingGraph = data.renderGraphs[mode];
        if (existingGraph) return Promise.resolve(existingGraph);
        const inflight = modePromises[mode];
        if (inflight) return inflight;

        const requestId = nextReqId++;
        const loadPromise = new Promise<RenderGraph>((resolve, reject) => {
          pendingModes.set(requestId, { resolve, reject });
          const req: RoutingWorkerRequest = {
            type: 'loadMode',
            requestId,
            mode,
            graphUrl: graphUrlFor(mode),
          };
          worker.postMessage(req);
        })
          .then((rg) => {
            data.renderGraphs[mode] = rg;
            return rg;
          })
          .catch((err) => {
            delete modePromises[mode];
            throw err;
          });

        modePromises[mode] = loadPromise;
        return loadPromise;
      };

      const router: RoutingClient = {
        ensureMode,
        async compute(startLon, startLat, mode, maxSeconds = city.maxSeconds) {
          await ensureMode(mode);
          const requestId = nextReqId++;
          return new Promise<RouteResult>((resolve, reject) => {
            pendingRoutes.set(requestId, { resolve, reject });
            const req: RoutingWorkerRequest = {
              type: 'route',
              requestId,
              startLon,
              startLat,
              mode,
              maxSeconds,
            };
            worker.postMessage(req);
          });
        },
        dispose() {
          bundleCache.delete(city.id);
          worker.terminate();
          pendingRoutes.clear();
          pendingModes.clear();
        },
      };

      return { city, projection, data, router };
    } catch (err) {
      worker.terminate();
      bundleCache.delete(city.id);
      throw err;
    }
  })();

  bundleCache.set(city.id, promise);
  return promise;
}
