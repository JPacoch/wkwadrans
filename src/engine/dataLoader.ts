import type {
  CityConfig,
  LoadedCityData,
  ParkCenterMarker,
  ProjectedBasemap,
  ProjectedDistrict,
  ProjectedParkShape,
  ProjectedPoiData,
  RawBasemapData,
  RawPoisData,
  RawStreetTuple,
  RouteError,
  RouteResult,
  StreetRecord,
  TravelMode,
} from '../types/geo';
import { foldPolish } from '../utils/format';
import { createProjectionForCity, type CityProjection } from './projection';
import type { RoutingWorkerRequest, RoutingWorkerResponse } from './routing.worker';

export interface RoutingClient {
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

const MAJOR_DISTRICTS = new Set([
  'Stare Miasto',
  'Śródmieście',
  'Szwederowo',
  'Bartodzieje',
  'Błonie',
  'Okole',
  'Bielawy',
  'Leśne',
  'Myślęcinek',
  'Wyżyny',
  'Kapuściska',
  'Wzgórze Wolności',
  'Osowa Góra',
  'Miedzyń',
  'Czyżkówko',
  'Fordon',
  'Stary Fordon',
  'Nowy Fordon',
  'Brdyujście',
  'Łęgnowo',
  'Glinki',
  'Jachcice',
  'Górzyskowo',
  'Piaski',
  'Smukała',
]);

const bundleCache = new Map<string, Promise<CityBundle>>();

const DATA_HASH = typeof __APP_DATA_HASH__ !== 'undefined' ? __APP_DATA_HASH__ : '';

function resolveDataUrl(city: CityConfig, filename: string): string {
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  const dir = city.dataBaseUrl.startsWith('/') ? city.dataBaseUrl : `/${city.dataBaseUrl}`;
  const path = `${base}${dir.replace(/\/$/, '')}/${filename}`;
  const url = new URL(path, window.location.origin);
  if (DATA_HASH) {
    url.searchParams.set('v', DATA_HASH);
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

function projectBasemap(raw: RawBasemapData, proj: CityProjection): ProjectedBasemap {
  const [west, south, east, north] = raw.bbox;
  const districts: ProjectedDistrict[] = raw.districts.map((d) => ({
    ...d,
    x: proj.lonToX(d.lon),
    y: proj.latToY(d.lat),
    major: MAJOR_DISTRICTS.has(d.name),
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

export function loadCityBundle(city: CityConfig): Promise<CityBundle> {
  const existing = bundleCache.get(city.id);
  if (existing) return existing;

  const promise = (async (): Promise<CityBundle> => {
    const projection = createProjectionForCity(city);
    const worker = new Worker(new URL('./routing.worker.ts', import.meta.url), {
      type: 'module',
    });

    const walkGraphUrl = resolveDataUrl(city, 'graph-walk.json');
    const bikeGraphUrl = resolveDataUrl(city, 'graph-bike.json');
    const poisUrl = resolveDataUrl(city, 'pois.json');
    const basemapUrl = resolveDataUrl(city, 'basemap.json');
    const streetsUrl = resolveDataUrl(city, 'streets.json');

    let nextReqId = 1;
    const pending = new Map<
      number,
      { resolve: (r: RouteResult) => void; reject: (e: Error) => void }
    >();

    const workerReady = new Promise<{
      walkRender: LoadedCityData['renderGraphs']['walk'];
      bikeRender: LoadedCityData['renderGraphs']['bike'];
    }>((resolve, reject) => {
      let settled = false;
      worker.onerror = (ev) => {
        const err = new Error(ev.message || 'Błąd silnika trasowania. Odśwież stronę i spróbuj ponownie.');
        if (!settled) {
          settled = true;
          reject(err);
        }
        for (const entry of pending.values()) {
          entry.reject(err);
        }
        pending.clear();
      };

      worker.onmessage = (ev: MessageEvent<RoutingWorkerResponse>) => {
        const msg = ev.data;
        if (msg.type === 'ready') {
          settled = true;
          resolve({ walkRender: msg.walkRender, bikeRender: msg.bikeRender });
          return;
        }
        if (msg.type === 'result') {
          const entry = pending.get(msg.requestId);
          if (entry) {
            pending.delete(msg.requestId);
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
            const entry = pending.get(msg.requestId);
            if (entry) {
              pending.delete(msg.requestId);
              entry.reject(err);
            }
          }
        }
      };

      const initMsg: RoutingWorkerRequest = {
        type: 'init',
        centerLon: city.centerLon,
        centerLat: city.centerLat,
        maxSnapMeters: city.maxSnapDistanceMeters,
        walkGraphUrl,
        bikeGraphUrl,
        poisUrl,
      };
      worker.postMessage(initMsg);
    });

    try {
      const [rawBasemap, rawPois, rawStreets, readyGraphs] = await Promise.all([
        fetchJson<RawBasemapData>(basemapUrl),
        fetchJson<RawPoisData>(poisUrl),
        fetchJson<RawStreetTuple[]>(streetsUrl).catch((): RawStreetTuple[] => []),
        workerReady,
      ]);

      const data: LoadedCityData = {
        basemap: projectBasemap(rawBasemap, projection),
        pois: projectPois(rawPois, projection),
        streets: parseStreets(rawStreets),
        renderGraphs: {
          walk: readyGraphs.walkRender,
          bike: readyGraphs.bikeRender,
        },
      };

      const router: RoutingClient = {
        compute(startLon, startLat, mode, maxSeconds = city.maxSeconds) {
          const requestId = nextReqId++;
          return new Promise<RouteResult>((resolve, reject) => {
            pending.set(requestId, { resolve, reject });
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
          pending.clear();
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
