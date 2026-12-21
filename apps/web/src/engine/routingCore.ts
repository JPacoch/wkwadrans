import type {
  CsrGraph,
  MetricBBox,
  RawGraphData,
  RawPoisData,
  RenderGraph,
  RouteResult,
  TravelMode,
} from '../types/geo';
import type { CityProjection } from './projection';

/**
 * Compact, GC-free binary min-heap keyed by float travel time (seconds).
 */
export class MinHeap {
  private nodes: Int32Array;
  private keys: Float32Array;
  private count = 0;

  constructor(initialCapacity = 4096) {
    this.nodes = new Int32Array(initialCapacity);
    this.keys = new Float32Array(initialCapacity);
  }

  get size(): number {
    return this.count;
  }

  clear(): void {
    this.count = 0;
  }

  push(node: number, key: number): void {
    let i = this.count;
    if (i >= this.nodes.length) {
      const nextCap = this.nodes.length * 2;
      const nextNodes = new Int32Array(nextCap);
      const nextKeys = new Float32Array(nextCap);
      nextNodes.set(this.nodes);
      nextKeys.set(this.keys);
      this.nodes = nextNodes;
      this.keys = nextKeys;
    }
    this.count = i + 1;
    const nodes = this.nodes;
    const keys = this.keys;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      const pKey = keys[parent]!;
      if (pKey <= key) break;
      nodes[i] = nodes[parent]!;
      keys[i] = pKey;
      i = parent;
    }
    nodes[i] = node;
    keys[i] = key;
  }

  popNode(): number {
    const nodes = this.nodes;
    const keys = this.keys;
    const top = nodes[0]!;
    const lastIdx = --this.count;
    if (lastIdx > 0) {
      const lastNode = nodes[lastIdx]!;
      const lastKey = keys[lastIdx]!;
      let i = 0;
      const half = lastIdx >> 1;
      while (i < half) {
        let child = (i << 1) + 1;
        let childKey = keys[child]!;
        const right = child + 1;
        if (right < lastIdx) {
          const rightKey = keys[right]!;
          if (rightKey < childKey) {
            child = right;
            childKey = rightKey;
          }
        }
        if (lastKey <= childKey) break;
        nodes[i] = nodes[child]!;
        keys[i] = childKey;
        i = child;
      }
      nodes[i] = lastNode;
      keys[i] = lastKey;
    }
    return top;
  }

  peekKey(): number {
    return this.keys[0]!;
  }
}

/**
 * Uniform spatial hash grid over pre-projected local metric graph nodes for < 1 ms snapping.
 */
export class SpatialGridIndex {
  private readonly cellSize: number;
  private readonly invCell: number;
  private readonly minX: number;
  private readonly minY: number;
  private readonly cols: number;
  private readonly rows: number;
  private readonly cellOffsets: Int32Array;
  private readonly cellNodes: Int32Array;
  private readonly nodesX: Float32Array;
  private readonly nodesY: Float32Array;

  constructor(nodesX: Float32Array, nodesY: Float32Array, cellSizeMeters = 100) {
    this.cellSize = cellSizeMeters;
    this.invCell = 1 / cellSizeMeters;
    this.nodesX = nodesX;
    this.nodesY = nodesY;
    const n = nodesX.length;

    if (n === 0) {
      this.minX = 0;
      this.minY = 0;
      this.cols = 1;
      this.rows = 1;
      this.cellOffsets = new Int32Array(2);
      this.cellNodes = new Int32Array(0);
      return;
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = nodesX[i]!;
      const y = nodesY[i]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }

    this.minX = minX;
    this.minY = minY;
    this.cols = Math.max(1, Math.floor((maxX - minX) * this.invCell) + 1);
    this.rows = Math.max(1, Math.floor((maxY - minY) * this.invCell) + 1);
    const totalCells = this.cols * this.rows;

    const counts = new Int32Array(totalCells);
    for (let i = 0; i < n; i++) {
      const cx = Math.floor((nodesX[i]! - minX) * this.invCell);
      const cy = Math.floor((nodesY[i]! - minY) * this.invCell);
      counts[cy * this.cols + cx]! += 1;
    }

    const offsets = new Int32Array(totalCells + 1);
    let sum = 0;
    for (let c = 0; c < totalCells; c++) {
      offsets[c] = sum;
      sum += counts[c]!;
    }
    offsets[totalCells] = sum;

    const cursor = offsets.slice();
    const cellNodes = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const cx = Math.floor((nodesX[i]! - minX) * this.invCell);
      const cy = Math.floor((nodesY[i]! - minY) * this.invCell);
      const cell = cy * this.cols + cx;
      const pos = cursor[cell]!;
      cellNodes[pos] = i;
      cursor[cell] = pos + 1;
    }

    this.cellOffsets = offsets;
    this.cellNodes = cellNodes;
  }

  nearest(x: number, y: number, maxDistMeters: number): { node: number; dist: number } | null {
    const cx0 = Math.floor((x - this.minX) * this.invCell);
    const cy0 = Math.floor((y - this.minY) * this.invCell);
    const maxR = Math.ceil(maxDistMeters * this.invCell) + 1;

    // Quick bounding reject if far outside the entire indexed graph
    if (cx0 < -maxR || cx0 >= this.cols + maxR || cy0 < -maxR || cy0 >= this.rows + maxR) {
      return null;
    }

    let bestNode = -1;
    let bestD2 = maxDistMeters * maxDistMeters;
    const cols = this.cols;
    const rows = this.rows;
    const offsets = this.cellOffsets;
    const cellNodes = this.cellNodes;
    const nodesX = this.nodesX;
    const nodesY = this.nodesY;

    for (let r = 0; r <= maxR; r++) {
      if (bestNode !== -1 && r > 0) {
        const lower = (r - 1) * this.cellSize;
        if (lower * lower >= bestD2) break;
      }
      const cyMin = Math.max(0, cy0 - r);
      const cyMax = Math.min(rows - 1, cy0 + r);
      const cxMin = Math.max(0, cx0 - r);
      const cxMax = Math.min(cols - 1, cx0 + r);
      for (let cy = cyMin; cy <= cyMax; cy++) {
        const onYEdge = cy === cy0 - r || cy === cy0 + r;
        const rowBase = cy * cols;
        for (let cx = cxMin; cx <= cxMax; cx++) {
          if (r > 0 && !onYEdge && cx !== cx0 - r && cx !== cx0 + r) continue;
          const cell = rowBase + cx;
          const start = offsets[cell]!;
          const end = offsets[cell + 1]!;
          for (let k = start; k < end; k++) {
            const idx = cellNodes[k]!;
            const dx = nodesX[idx]! - x;
            const dy = nodesY[idx]! - y;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) {
              bestD2 = d2;
              bestNode = idx;
            }
          }
        }
      }
    }

    if (bestNode === -1) return null;
    return { node: bestNode, dist: Math.sqrt(bestD2) };
  }
}

export function buildCsrGraph(raw: RawGraphData, proj: CityProjection): CsrGraph {
  const nodeCount = raw.nodes.length >>> 1;
  const nodesX = new Float32Array(nodeCount);
  const nodesY = new Float32Array(nodeCount);
  for (let i = 0; i < nodeCount; i++) {
    nodesX[i] = proj.lonToX(raw.nodes[i * 2]!);
    nodesY[i] = proj.latToY(raw.nodes[i * 2 + 1]!);
  }

  const offsets = new Int32Array(nodeCount + 1);
  let totalEdges = 0;
  for (let u = 0; u < nodeCount; u++) {
    offsets[u] = totalEdges;
    totalEdges += raw.edges[u]?.length ?? 0;
  }
  offsets[nodeCount] = totalEdges;

  const targets = new Int32Array(totalEdges);
  const weights = new Float32Array(totalEdges);
  const classes = new Uint8Array(totalEdges);
  let pos = 0;
  for (let u = 0; u < nodeCount; u++) {
    const row = raw.edges[u];
    if (!row) continue;
    for (let j = 0; j < row.length; j++) {
      const tuple = row[j]!;
      targets[pos] = tuple[0];
      weights[pos] = tuple[1];
      classes[pos] = tuple[2];
      pos++;
    }
  }

  // Flag bidirectional edges (for clean wavefront emission without reverse duplicates)
  const hasReverse = new Uint8Array(totalEdges);
  for (let u = 0; u < nodeCount; u++) {
    const uStart = offsets[u]!;
    const uEnd = offsets[u + 1]!;
    for (let ei = uStart; ei < uEnd; ei++) {
      const v = targets[ei]!;
      const vStart = offsets[v]!;
      const vEnd = offsets[v + 1]!;
      for (let ej = vStart; ej < vEnd; ej++) {
        if (targets[ej] === u) {
          hasReverse[ei] = 1;
          break;
        }
      }
    }
  }

  return {
    mode: raw.mode,
    nodeCount,
    edgeCount: totalEdges,
    nodesX,
    nodesY,
    offsets,
    targets,
    weights,
    classes,
    hasReverse,
  };
}

export function parseBinaryCsrGraph(buffer: ArrayBuffer, proj: CityProjection): CsrGraph {
  if (buffer.byteLength < 24) {
    throw new Error('Nieprawidłowy plik grafu binarnego (zbyt krótki nagłówek).');
  }
  const view = new DataView(buffer);
  const magic =
    String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== 'WKWG') {
    throw new Error(`Nieobsługiwany format grafu binarnego (${magic}).`);
  }
  const version = view.getUint32(4, true);
  if (version !== 1) {
    throw new Error(`Nieobsługiwana wersja grafu binarnego (${version}).`);
  }
  const nodeCount = view.getUint32(8, true);
  const edgeCount = view.getUint32(12, true);
  const flags = view.getUint32(16, true);
  const mode: TravelMode = (flags & 1) === 1 ? 'bike' : 'walk';

  const pad4 = (n: number) => (n + 3) & ~3;
  let off = 24;
  const lonE5 = new Int32Array(buffer, off, nodeCount);
  off += nodeCount * 4;
  const latE5 = new Int32Array(buffer, off, nodeCount);
  off += nodeCount * 4;
  const offsets = new Int32Array(buffer, off, nodeCount + 1);
  off += (nodeCount + 1) * 4;
  const targets = new Int32Array(buffer, off, edgeCount);
  off += edgeCount * 4;
  const timeDeci = new Uint16Array(buffer, off, edgeCount);
  off += pad4(edgeCount * 2);
  const classes = new Uint8Array(buffer, off, edgeCount);
  off += pad4(edgeCount);
  const hasReverse = new Uint8Array(buffer, off, edgeCount);

  const nodesX = new Float32Array(nodeCount);
  const nodesY = new Float32Array(nodeCount);
  for (let i = 0; i < nodeCount; i++) {
    nodesX[i] = proj.lonToX(lonE5[i]! * 1e-5);
    nodesY[i] = proj.latToY(latE5[i]! * 1e-5);
  }

  const weights = new Float32Array(edgeCount);
  for (let i = 0; i < edgeCount; i++) {
    weights[i] = timeDeci[i]! * 0.1;
  }

  return {
    mode,
    nodeCount,
    edgeCount,
    nodesX,
    nodesY,
    offsets: offsets.slice(),
    targets: targets.slice(),
    weights,
    classes: classes.slice(),
    hasReverse: hasReverse.slice(),
  };
}

export function extractRenderGraph(graph: CsrGraph): RenderGraph {
  const { nodeCount, offsets, targets, classes, hasReverse } = graph;
  const classCounts = [0, 0, 0, 0];
  for (let u = 0; u < nodeCount; u++) {
    const start = offsets[u]!;
    const end = offsets[u + 1]!;
    for (let ei = start; ei < end; ei++) {
      if (hasReverse[ei] === 0 || u < targets[ei]!) {
        const c = Math.min(3, classes[ei]!);
        classCounts[c]! += 1;
      }
    }
  }

  const end0 = classCounts[0]!;
  const end1 = end0 + classCounts[1]!;
  const end2 = end1 + classCounts[2]!;
  const bgCount = end2 + classCounts[3]!;

  const bgFrom = new Int32Array(bgCount);
  const bgTo = new Int32Array(bgCount);
  const bgClass = new Uint8Array(bgCount);
  const cursors = [0, end0, end1, end2];

  for (let u = 0; u < nodeCount; u++) {
    const start = offsets[u]!;
    const end = offsets[u + 1]!;
    for (let ei = start; ei < end; ei++) {
      const v = targets[ei]!;
      if (hasReverse[ei] === 0 || u < v) {
        const c = Math.min(3, classes[ei]!);
        const pos = cursors[c]!;
        bgFrom[pos] = u;
        bgTo[pos] = v;
        bgClass[pos] = c;
        cursors[c] = pos + 1;
      }
    }
  }
  return {
    mode: graph.mode,
    nodeCount,
    nodesX: graph.nodesX.slice(),
    nodesY: graph.nodesY.slice(),
    bgCount,
    bgFrom,
    bgTo,
    bgClass,
    bgClassOffsets: [end0, end1, end2, bgCount],
  };
}

export interface CompactPoiIndex {
  count: number;
  entityCount: number;
  catIdx: Uint8Array;
  entityId: Int32Array;
  nodeByMode: Record<TravelMode, Int32Array>;
  snapByMode: Record<TravelMode, Float32Array>;
}

export function buildCompactPoiIndex(raw: RawPoisData): CompactPoiIndex {
  const count = raw.items.length;
  const catIdx = new Uint8Array(count);
  const entityId = new Int32Array(count);
  const walkNode = new Int32Array(count);
  const walkSnap = new Float32Array(count);
  const bikeNode = new Int32Array(count);
  const bikeSnap = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const it = raw.items[i]!;
    catIdx[i] = it[0];
    entityId[i] = it[1];
    walkNode[i] = it[4];
    walkSnap[i] = it[5];
    bikeNode[i] = it[6];
    bikeSnap[i] = it[7];
  }

  return {
    count,
    entityCount: raw.entityCount,
    catIdx,
    entityId,
    nodeByMode: { walk: walkNode, bike: bikeNode },
    snapByMode: { walk: walkSnap, bike: bikeSnap },
  };
}

interface ModeWorkspace {
  graph: CsrGraph;
  grid: SpatialGridIndex;
  dist: Float32Array;
  stamp: Uint32Array;
  epoch: number;
  visitedNodes: Int32Array;
}

/**
 * Reusable single-source Dijkstra engine with epoch-stamped arrays (zero O(V) clearing between clicks)
 * and O(1) entityId deduplication for multi-entrance parks.
 */
export class RoutingEngine {
  private readonly proj: CityProjection;
  private readonly maxSnapMeters: number;
  private readonly cityLocative: string;
  private readonly workspaces: Partial<Record<TravelMode, ModeWorkspace>> = {};
  private pois: CompactPoiIndex | null = null;
  private entityBestTime = new Float32Array(0);
  private entityBestPoi = new Int32Array(0);
  private entityStamp = new Uint32Array(0);
  private entityEpoch = 0;
  private hitEntities = new Int32Array(0);
  private readonly heap = new MinHeap(8192);
  private routeSeq = 0;

  // Scratch buffers for edge emission (grown lazily, sliced into exact TypedArrays on return)
  private scratchFrom = new Int32Array(16384);
  private scratchTo = new Int32Array(16384);
  private scratchT0 = new Float32Array(16384);
  private scratchT1 = new Float32Array(16384);
  private scratchCls = new Uint8Array(16384);

  constructor(proj: CityProjection, maxSnapMeters = 250, cityLocative = 'w Bydgoszczy') {
    this.proj = proj;
    this.maxSnapMeters = maxSnapMeters;
    this.cityLocative = cityLocative;
  }

  setGraph(graph: CsrGraph): void {
    const grid = new SpatialGridIndex(graph.nodesX, graph.nodesY, 100);
    this.workspaces[graph.mode] = {
      graph,
      grid,
      dist: new Float32Array(graph.nodeCount),
      stamp: new Uint32Array(graph.nodeCount),
      epoch: 0,
      visitedNodes: new Int32Array(graph.nodeCount),
    };
  }

  setPois(pois: CompactPoiIndex): void {
    this.pois = pois;
    this.entityBestTime = new Float32Array(pois.entityCount);
    this.entityBestPoi = new Int32Array(pois.entityCount);
    this.entityStamp = new Uint32Array(pois.entityCount);
    this.entityEpoch = 0;
    this.hitEntities = new Int32Array(pois.entityCount);
  }

  isReady(mode: TravelMode): boolean {
    return this.workspaces[mode] !== undefined && this.pois !== null;
  }

  private ensureEdgeCapacity(needed: number): void {
    if (needed <= this.scratchFrom.length) return;
    let cap = this.scratchFrom.length;
    while (cap < needed) cap *= 2;
    const f = new Int32Array(cap);
    const t = new Int32Array(cap);
    const t0 = new Float32Array(cap);
    const t1 = new Float32Array(cap);
    const c = new Uint8Array(cap);
    f.set(this.scratchFrom);
    t.set(this.scratchTo);
    t0.set(this.scratchT0);
    t1.set(this.scratchT1);
    c.set(this.scratchCls);
    this.scratchFrom = f;
    this.scratchTo = t;
    this.scratchT0 = t0;
    this.scratchT1 = t1;
    this.scratchCls = c;
  }

  compute(
    startLon: number,
    startLat: number,
    mode: TravelMode,
    maxSeconds = 900,
  ): { ok: true; result: RouteResult } | { ok: false; code: 'TOO_FAR' | 'NOT_READY'; message: string } {
    const ws = this.workspaces[mode];
    const pois = this.pois;
    if (!ws || !pois) {
      return {
        ok: false,
        code: 'NOT_READY',
        message: 'Dane sieci ulic są jeszcze ładowane. Spróbuj za chwilę.',
      };
    }

    const tStartPerf = performance.now();
    const originX = this.proj.lonToX(startLon);
    const originY = this.proj.latToY(startLat);

    const snapped = ws.grid.nearest(originX, originY, this.maxSnapMeters);
    if (!snapped) {
      return {
        ok: false,
        code: 'TOO_FAR',
        message: `Wybierz punkt bliżej sieci ulic ${this.cityLocative}`,
      };
    }

    const { graph, dist, stamp, visitedNodes } = ws;
    ws.epoch = (ws.epoch + 1) >>> 0;
    if (ws.epoch === 0) {
      stamp.fill(0);
      ws.epoch = 1;
    }
    const epoch = ws.epoch;

    const heap = this.heap;
    heap.clear();
    const startNode = snapped.node;
    stamp[startNode] = epoch;
    dist[startNode] = 0;
    heap.push(startNode, 0);

    const offsets = graph.offsets;
    const targets = graph.targets;
    const weights = graph.weights;
    const classes = graph.classes;
    const hasReverse = graph.hasReverse;
    const nodesX = graph.nodesX;
    const nodesY = graph.nodesY;

    let visitedCount = 0;
    let minX = nodesX[startNode]!;
    let maxX = minX;
    let minY = nodesY[startNode]!;
    let maxY = minY;

    while (heap.size > 0) {
      const d = heap.peekKey();
      if (d > maxSeconds) break;
      const u = heap.popNode();
      if (d > dist[u]!) continue;

      visitedNodes[visitedCount++] = u;
      const ux = nodesX[u]!;
      const uy = nodesY[u]!;
      if (ux < minX) minX = ux;
      if (ux > maxX) maxX = ux;
      if (uy < minY) minY = uy;
      if (uy > maxY) maxY = uy;

      const eStart = offsets[u]!;
      const eEnd = offsets[u + 1]!;
      for (let ei = eStart; ei < eEnd; ei++) {
        const v = targets[ei]!;
        const nd = d + weights[ei]!;
        if (nd > maxSeconds) continue;
        if (stamp[v] !== epoch || nd < dist[v]!) {
          stamp[v] = epoch;
          dist[v] = nd;
          heap.push(v, nd);
        }
      }
    }

    // Collect reached edges (including partial edges crossing maxSeconds)
    let edgeCount = 0;
    for (let i = 0; i < visitedCount; i++) {
      const u = visitedNodes[i]!;
      const du = dist[u]!;
      if (du >= maxSeconds) continue;
      const eStart = offsets[u]!;
      const eEnd = offsets[u + 1]!;
      for (let ei = eStart; ei < eEnd; ei++) {
        const v = targets[ei]!;
        const w = weights[ei]!;
        const vReached = stamp[v] === epoch;
        const dv = vReached ? dist[v]! : Infinity;

        // Avoid emitting bidirectional edge twice; keep the forward wavefront direction
        if (hasReverse[ei] === 1 && vReached) {
          if (du > dv || (du === dv && u > v)) continue;
        }

        const tEnd = du + w;
        if (edgeCount >= this.scratchFrom.length) {
          this.ensureEdgeCapacity(edgeCount + 1);
        }
        this.scratchFrom[edgeCount] = u;
        this.scratchTo[edgeCount] = v;
        this.scratchT0[edgeCount] = du;
        this.scratchT1[edgeCount] = tEnd;
        this.scratchCls[edgeCount] = classes[ei]!;
        edgeCount++;

        // Expand bbox for partially traversed terminal edges
        if (!vReached && w > 0) {
          const frac = (maxSeconds - du) / w;
          const px = nodesX[u]! + (nodesX[v]! - nodesX[u]!) * frac;
          const py = nodesY[u]! + (nodesY[v]! - nodesY[u]!) * frac;
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
        }
      }
    }

    // Bucket-sort emitted edges by integer second of tStart (O(E + 900)) so renderer can early-exit
    const bucketCount = Math.max(1, Math.ceil(maxSeconds) + 1);
    const bCounts = new Int32Array(bucketCount);
    const sT0 = this.scratchT0;
    for (let i = 0; i < edgeCount; i++) {
      let b = sT0[i]! | 0;
      if (b < 0) b = 0;
      else if (b >= bucketCount) b = bucketCount - 1;
      bCounts[b]! += 1;
    }
    const bOffsets = new Int32Array(bucketCount);
    let acc = 0;
    for (let b = 0; b < bucketCount; b++) {
      bOffsets[b] = acc;
      acc += bCounts[b]!;
    }

    const edgeFrom = new Int32Array(edgeCount);
    const edgeTo = new Int32Array(edgeCount);
    const edgeTStart = new Float32Array(edgeCount);
    const edgeTEnd = new Float32Array(edgeCount);
    const edgeClass = new Uint8Array(edgeCount);
    const sFrom = this.scratchFrom;
    const sTo = this.scratchTo;
    const sT1 = this.scratchT1;
    const sCls = this.scratchCls;

    for (let i = 0; i < edgeCount; i++) {
      let b = sT0[i]! | 0;
      if (b < 0) b = 0;
      else if (b >= bucketCount) b = bucketCount - 1;
      const dst = bOffsets[b]!;
      bOffsets[b] = dst + 1;
      edgeFrom[dst] = sFrom[i]!;
      edgeTo[dst] = sTo[i]!;
      edgeTStart[dst] = sT0[i]!;
      edgeTEnd[dst] = sT1[i]!;
      edgeClass[dst] = sCls[i]!;
    }

    // Evaluate reached POIs, deduplicating shared entityId (e.g. multi-entrance parks) by earliest tHit
    this.entityEpoch = (this.entityEpoch + 1) >>> 0;
    if (this.entityEpoch === 0) {
      this.entityStamp.fill(0);
      this.entityEpoch = 1;
    }
    const eEpoch = this.entityEpoch;
    const pNodes = pois.nodeByMode[mode];
    const pSnaps = pois.snapByMode[mode];
    const pEnt = pois.entityId;
    const pCat = pois.catIdx;
    const eStamp = this.entityStamp;
    const eBestT = this.entityBestTime;
    const eBestP = this.entityBestPoi;
    const hitEntities = this.hitEntities;
    let hitCount = 0;

    for (let i = 0; i < pois.count; i++) {
      const node = pNodes[i]!;
      if (node < 0 || stamp[node] !== epoch) continue;
      const tHit = dist[node]! + pSnaps[i]!;
      if (tHit > maxSeconds) continue;
      const eid = pEnt[i]!;
      if (eStamp[eid] !== eEpoch) {
        eStamp[eid] = eEpoch;
        eBestT[eid] = tHit;
        eBestP[eid] = i;
        hitEntities[hitCount++] = eid;
      } else if (tHit < eBestT[eid]!) {
        eBestT[eid] = tHit;
        eBestP[eid] = i;
      }
    }

    // Sort reached POI entities by earliest tHit ascending
    const sortedEids = Array.from(hitEntities.subarray(0, hitCount));
    sortedEids.sort((a, b) => eBestT[a]! - eBestT[b]!);

    const poiIndex = new Int32Array(hitCount);
    const poiCategory = new Uint8Array(hitCount);
    const poiTHit = new Float32Array(hitCount);
    for (let i = 0; i < hitCount; i++) {
      const eid = sortedEids[i]!;
      const pidx = eBestP[eid]!;
      poiIndex[i] = pidx;
      poiCategory[i] = pCat[pidx]!;
      poiTHit[i] = eBestT[eid]!;
    }

    const bbox: MetricBBox = { minX, minY, maxX, maxY };
    const computeMs = performance.now() - tStartPerf;
    this.routeSeq += 1;

    return {
      ok: true,
      result: {
        routeId: this.routeSeq,
        mode,
        originLon: startLon,
        originLat: startLat,
        originX,
        originY,
        snappedNode: startNode,
        snappedX: nodesX[startNode]!,
        snappedY: nodesY[startNode]!,
        snapDistanceMeters: snapped.dist,
        maxSeconds,
        edgeCount,
        edgeFrom,
        edgeTo,
        edgeTStart,
        edgeTEnd,
        edgeClass,
        poiHitCount: hitCount,
        poiIndex,
        poiCategory,
        poiTHit,
        bbox,
        computeMs,
      },
    };
  }
}
