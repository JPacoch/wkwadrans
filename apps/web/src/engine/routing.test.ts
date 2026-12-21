import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { BYDGOSZCZ_CITY, CITIES_LIST } from '../config/city';
import { BYDGOSZCZ_PRESETS } from '../config/presets';
import type { RawGraphData, RawPoisData } from '../types/geo';
import {
  computeViewport,
  createCityProjection,
  screenToWorld,
  worldToScreenX,
  worldToScreenY,
} from './projection';
import {
  buildCompactPoiIndex,
  buildCsrGraph,
  extractRenderGraph,
  MinHeap,
  parseBinaryCsrGraph,
  RoutingEngine,
  SpatialGridIndex,
} from './routingCore';

function readArrayBuffer(filePath: string): ArrayBuffer {
  const raw = readFileSync(filePath);
  const buf = filePath.endsWith('.gz') ? gunzipSync(raw) : raw;
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

const proj = createCityProjection(BYDGOSZCZ_CITY.centerLon, BYDGOSZCZ_CITY.centerLat);

function makeSyntheticEngine() {
  // 4 nodes in a diamond/chain around Stary Rynek
  // 0 (start) --30s--> 1 --100s--> 2
  // 0 --15s--> 3 --500s--> 2 (and 3 -> 4 takes 1000s, beyond cutoff)
  // Plus a one-way edge 1 -> 3 (10s)
  const nodes = [
    18.0, 53.122, // 0
    18.0005, 53.122, // 1 (~33m east)
    18.001, 53.122, // 2 (~67m east)
    18.0, 53.1223, // 3 (~33m north)
    18.0015, 53.1225, // 4
  ];

  const walkRaw: RawGraphData = {
    mode: 'walk',
    speedKmh: 4.8,
    nodes,
    edges: [
      [
        [1, 30, 1],
        [3, 15, 1],
      ],
      [
        [0, 30, 1],
        [2, 100, 1],
      ],
      [
        [1, 100, 1],
        [3, 500, 1],
      ],
      [
        [0, 15, 1],
        [2, 500, 1],
        [4, 1000, 2],
      ],
      [[3, 1000, 2]],
    ],
  };

  const bikeRaw: RawGraphData = {
    mode: 'bike',
    speedKmh: 15,
    nodes,
    edges: [
      [[1, 10, 0]], // one-way 0 -> 1
      [[2, 20, 0]], // one-way 1 -> 2
      [], // dead end
      [[0, 5, 0]], // one-way 3 -> 0 (unreachable from 0!)
      [],
    ],
  };

  const poisRaw: RawPoisData = {
    categories: ['coffee', 'bakery', 'restaurant', 'transit', 'parks', 'grocery', 'pharmacy', 'playground'],
    entityCount: 3,
    items: [
      // Entity 0: cafe at node 1 with 4s snap
      [0, 0, 18.0005, 53.122, 1, 4, 1, 2, 'Kawiarnia Test'],
      // Entity 1: single multi-entrance park with 4 access points!
      // Entrance A at node 2 -> 130 + 2 = 132s
      [4, 1, 18.001, 53.122, 2, 2, 2, 1, 'Park Testowy'],
      // Entrance B at node 3 -> 15 + 12 = 27s (WINNER: earliest!)
      [4, 1, 18.0, 53.1223, 3, 12, 3, 1, 'Park Testowy'],
      // Entrance C at node 1 -> 30 + 5 = 35s
      [4, 1, 18.0005, 53.122, 1, 5, 1, 1, 'Park Testowy'],
      // Entrance D at node 4 -> unreachable (1015s > 900s)
      [4, 1, 18.0015, 53.1225, 4, 1, 4, 1, 'Park Testowy'],
      // Entity 2: bakery at node 4 -> unreachable
      [1, 2, 18.0015, 53.1225, 4, 1, 4, 1, 'Piekarnia Daleko'],
    ],
  };

  const engine = new RoutingEngine(proj, 250);
  engine.setGraph(buildCsrGraph(walkRaw, proj));
  engine.setGraph(buildCsrGraph(bikeRaw, proj));
  engine.setPois(buildCompactPoiIndex(poisRaw));
  return { engine, poisRaw };
}

describe('MinHeap & SpatialGridIndex', () => {
  it('pops items in ascending key order across resize', () => {
    const heap = new MinHeap(4);
    const values = [42, 7, 19, 3, 100, 1, 88, 12, 7, 0.5];
    values.forEach((v, i) => heap.push(i, v));
    const popped: number[] = [];
    while (heap.size > 0) {
      popped.push(heap.peekKey());
      heap.popNode();
    }
    expect(popped).toEqual([...values].sort((a, b) => a - b));
  });

  it('finds nearest node and respects maxDistMeters', () => {
    const xs = new Float32Array([0, 100, 500]);
    const ys = new Float32Array([0, 0, 500]);
    const grid = new SpatialGridIndex(xs, ys, 80);
    expect(grid.nearest(10, 0, 50)?.node).toBe(0);
    expect(grid.nearest(92, 5, 50)?.node).toBe(1);
    expect(grid.nearest(2000, 2000, 250)).toBeNull();
  });
});

describe('Projection & viewport math', () => {
  it('round-trips lon/lat <-> local metric XY within 1 cm', () => {
    for (const preset of BYDGOSZCZ_PRESETS) {
      const [x, y] = proj.lonLatToXY(preset.lon, preset.lat);
      const [lon, lat] = proj.xyToLonLat(x, y);
      expect(Math.abs(lon - preset.lon)).toBeLessThan(1e-7);
      expect(Math.abs(lat - preset.lat)).toBeLessThan(1e-7);
    }
  });

  it('inverts screenToWorld and worldToScreen', () => {
    const vp = computeViewport(
      { x: 40, y: 120, width: 500, height: 600 },
      -1000,
      500,
      { minX: -2000, minY: -500, maxX: 0, maxY: 1500 },
      'walk',
      true,
    );
    const sx = worldToScreenX(vp, -432);
    const sy = worldToScreenY(vp, 912);
    const [wx, wy] = screenToWorld(vp, sx, sy);
    expect(wx).toBeCloseTo(-432, 4);
    expect(wy).toBeCloseTo(912, 4);
  });
});

describe('RoutingEngine (synthetic)', () => {
  it('deduplicates multi-entrance park by entityId at earliest timestamp', () => {
    const { engine } = makeSyntheticEngine();
    const res = engine.compute(18.0, 53.122, 'walk', 900);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const r = res.result;
    // Cafe (30+4=34s) and Park (earliest entrance B: 15+12=27s). Bakery at node 4 excluded.
    expect(r.poiHitCount).toBe(2);
    expect(r.poiCategory[0]).toBe(4); // parks first (27s)
    expect(r.poiIndex[0]).toBe(2); // entrance B
    expect(r.poiTHit[0]).toBeCloseTo(27, 3);

    expect(r.poiCategory[1]).toBe(0); // coffee second (34s)
    expect(r.poiTHit[1]).toBeCloseTo(34, 3);
  });

  it('emits shortest path edges without bidirectional duplicates and keeps partial cutoff edge', () => {
    const { engine } = makeSyntheticEngine();
    const res = engine.compute(18.0, 53.122, 'walk', 900);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const r = res.result;
    // Edge 3 -> 4 starts at 15s and ends at 1015s (partially traversed up to 900s)
    let foundPartial = false;
    const seenPairs = new Set<string>();
    for (let i = 0; i < r.edgeCount; i++) {
      const u = r.edgeFrom[i]!;
      const v = r.edgeTo[i]!;
      const key = `${Math.min(u, v)}-${Math.max(u, v)}`;
      expect(seenPairs.has(key)).toBe(false);
      seenPairs.add(key);
      if (u === 3 && v === 4) {
        foundPartial = true;
        expect(r.edgeTStart[i]).toBeCloseTo(15, 3);
        expect(r.edgeTEnd[i]).toBeCloseTo(1015, 3);
      }
    }
    expect(foundPartial).toBe(true);
  });

  it('respects directed one-way edges in bike mode', () => {
    const { engine } = makeSyntheticEngine();
    const res = engine.compute(18.0, 53.122, 'bike', 900);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const r = res.result;
    // Node 3 is unreachable (3->0 is one-way), so Park's winning entrance is C (node 1: 10+1=11s)
    const parkHits = [];
    for (let i = 0; i < r.poiHitCount; i++) {
      if (r.poiCategory[i] === 4) {
        parkHits.push({ idx: r.poiIndex[i], t: r.poiTHit[i] });
      }
    }
    expect(parkHits).toHaveLength(1);
    expect(parkHits[0]?.idx).toBe(3); // entrance C at node 1
    expect(parkHits[0]?.t).toBeCloseTo(11, 3);
  });

  it('rejects origins farther than maxSnapMeters with Polish message', () => {
    const { engine } = makeSyntheticEngine();
    const res = engine.compute(17.5, 53.0, 'walk', 900);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe('TOO_FAR');
    expect(res.message).toBe('Wybierz punkt bliżej sieci ulic w Bydgoszczy');
  });
});

describe('RoutingEngine (real Bydgoszcz binary OSM dataset)', () => {
  const dataDir = resolve(process.cwd(), 'public/data/bydgoszcz');
  const walkCsr = parseBinaryCsrGraph(readArrayBuffer(resolve(dataDir, 'graph-walk.bin.gz')), proj);
  const bikeCsr = parseBinaryCsrGraph(readArrayBuffer(resolve(dataDir, 'graph-bike.bin.gz')), proj);
  const poisRaw = JSON.parse(readFileSync(resolve(dataDir, 'pois.json'), 'utf-8')) as RawPoisData;

  const engine = new RoutingEngine(proj, 250, BYDGOSZCZ_CITY.locative);
  engine.setGraph(walkCsr);
  engine.setGraph(bikeCsr);
  engine.setPois(buildCompactPoiIndex(poisRaw));

  it('deduplicates and roadClass-buckets background render edges cleanly', () => {
    const rg = extractRenderGraph(walkCsr);
    expect(rg.nodeCount).toBe(walkCsr.nodeCount);
    expect(rg.bgCount).toBeGreaterThan(100_000);
    expect(rg.bgCount).toBeLessThan(walkCsr.edgeCount * 0.6);
    const [e0, e1, e2, e3] = rg.bgClassOffsets;
    expect(e0).toBeGreaterThan(0);
    expect(e1).toBeGreaterThan(e0);
    expect(e2).toBeGreaterThan(e1);
    expect(e3).toBe(rg.bgCount);
    expect(rg.bgClass[0]).toBe(0);
    expect(rg.bgClass[e0 - 1]).toBe(0);
    expect(rg.bgClass[e0]).toBe(1);
  });

  it('routes all 6 Bydgoszcz presets on walk & bike with unique entityIds and < 40 ms median', () => {
    // Warm up JIT
    engine.compute(BYDGOSZCZ_PRESETS[0]!.lon, BYDGOSZCZ_PRESETS[0]!.lat, 'walk', 900);
    engine.compute(BYDGOSZCZ_PRESETS[0]!.lon, BYDGOSZCZ_PRESETS[0]!.lat, 'bike', 900);

    const timingsWalk: number[] = [];
    const timingsBike: number[] = [];
    const cafeCounts: Record<string, number> = {};

    for (const preset of BYDGOSZCZ_PRESETS) {
      for (const mode of ['walk', 'bike'] as const) {
        const res = engine.compute(preset.lon, preset.lat, mode, 900);
        expect(res.ok, `${preset.name} (${mode}) failed`).toBe(true);
        if (!res.ok) continue;

        const r = res.result;
        expect(r.snapDistanceMeters, `${preset.name} (${mode}) snap too far`).toBeLessThan(50);
        expect(r.edgeCount).toBeGreaterThan(200);
        expect(r.poiHitCount).toBeGreaterThan(0);

        // Verify sorted non-decreasing tHit and strict entityId uniqueness
        const seenEntities = new Set<number>();
        let cafes = 0;
        for (let i = 0; i < r.poiHitCount; i++) {
          const t = r.poiTHit[i]!;
          expect(t).toBeLessThanOrEqual(900.001);
          if (i > 0) expect(t).toBeGreaterThanOrEqual(r.poiTHit[i - 1]! - 1e-5);
          const pidx = r.poiIndex[i]!;
          const eid = poisRaw.items[pidx]![1];
          expect(seenEntities.has(eid), `Duplicate entity ${eid} at ${preset.name}`).toBe(false);
          seenEntities.add(eid);
          if (r.poiCategory[i] === 0) cafes++;
        }

        if (mode === 'walk') {
          timingsWalk.push(r.computeMs);
          cafeCounts[preset.id] = cafes;
        } else {
          timingsBike.push(r.computeMs);
        }
      }
    }

    // Stary Rynek should have substantially more cafes in 15 min walk than Stary Fordon
    expect(cafeCounts['stary-rynek']!).toBeGreaterThan(cafeCounts['stary-fordon']!);

    const median = (arr: number[]) => {
      const s = [...arr].sort((a, b) => a - b);
      return s[Math.floor(s.length / 2)]!;
    };
    const medWalk = median(timingsWalk);
    const medBike = median(timingsBike);
    console.log(
      `[bench] walk median=${medWalk.toFixed(2)}ms (max=${Math.max(...timingsWalk).toFixed(2)}ms) | ` +
        `bike median=${medBike.toFixed(2)}ms (max=${Math.max(...timingsBike).toFixed(2)}ms)`,
    );
    expect(medWalk).toBeLessThan(40);
    expect(medBike).toBeLessThan(40);
  });

  it('connects ul. Żeglarska pedestrian walk graph under the Brda railway bridges to Unii Lubelskiej sidewalks', () => {
    const res = engine.compute(17.98469, 53.13323, 'walk', 900);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // Before fixing the OSM foot=no gap on Unii Lubelskiej (way 301667988), walking south under
    // the railway bridges dead-ended at lat ~53.13265 and never reached the southern sidewalks/Brda.
    expect(res.result.edgeCount).toBeGreaterThan(1500);
    expect(res.result.poiHitCount).toBeGreaterThan(20);
  });

  it('rejects a coordinate far outside Bydgoszcz', () => {
    const res = engine.compute(17.7, 53.0, 'walk', 900);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.message).toBe('Wybierz punkt bliżej sieci ulic w Bydgoszczy');
    }
  });
});

describe('Multi-city Polish binary datasets', () => {
  it('loads and routes all built Polish cities and their quick-start presets under 40 ms', () => {
    let checkedCities = 0;
    for (const city of CITIES_LIST) {
      const dir = resolve(process.cwd(), 'public/data', city.slug);
      const walkPath = resolve(dir, 'graph-walk.bin.gz');
      const bikePath = resolve(dir, 'graph-bike.bin.gz');
      const poisPath = resolve(dir, 'pois.json');
      if (!existsSync(walkPath) || !existsSync(bikePath) || !existsSync(poisPath)) continue;

      const cProj = createCityProjection(city.centerLon, city.centerLat);
      const walkCsr = parseBinaryCsrGraph(readArrayBuffer(walkPath), cProj);
      const bikeCsr = parseBinaryCsrGraph(readArrayBuffer(bikePath), cProj);
      const poisRaw = JSON.parse(readFileSync(poisPath, 'utf-8')) as RawPoisData;

      const cEngine = new RoutingEngine(cProj, 250, city.locative);
      cEngine.setGraph(walkCsr);
      cEngine.setGraph(bikeCsr);
      cEngine.setPois(buildCompactPoiIndex(poisRaw));

      // Warm up & test every preset on walk + bike
      const cityTimings: number[] = [];
      for (const preset of city.presets) {
        for (const mode of ['walk', 'bike'] as const) {
          const res = cEngine.compute(preset.lon, preset.lat, mode, 900);
          expect(res.ok, `${city.name} / ${preset.name} (${mode}) failed`).toBe(true);
          if (!res.ok) continue;
          expect(
            res.result.snapDistanceMeters,
            `${city.name} / ${preset.name} (${mode}) snapped too far`,
          ).toBeLessThan(80);
          expect(res.result.edgeCount).toBeGreaterThan(150);
          expect(res.result.poiHitCount).toBeGreaterThan(0);
          cityTimings.push(res.result.computeMs);
        }
      }
      cityTimings.sort((a, b) => a - b);
      const cityMedian = cityTimings[Math.floor(cityTimings.length / 2)]!;
      expect(cityMedian, `${city.name} median routing too slow`).toBeLessThan(40);
      checkedCities++;
    }
    expect(checkedCities).toBe(CITIES_LIST.length);
  });
});
