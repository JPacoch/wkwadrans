import { CATEGORY_MAP, darkenRgb, lightenRgb, rgba, type CategoryMeta } from '../config/categories';
import { ASPECT_RATIOS } from '../config/city';
import { MAP_THEMES, type MapThemePalette } from '../config/theme';
import type {
  AspectRatioId,
  CategoryId,
  DurationSeconds,
  LoadedCityData,
  MapCamera,
  MapStyleId,
  MetricBBox,
  RouteResult,
  TravelMode,
  ViewMode,
} from '../types/geo';
import { formatHudTime } from '../utils/format';
import {
  cameraToViewport,
  computeViewport,
  screenToWorld,
  worldToScreenX,
  worldToScreenY,
  type PanelRect,
  type ViewportTransform,
} from './projection';

export type AnyCanvas2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type OffscreenLikeCanvas = OffscreenCanvas | HTMLCanvasElement;

const FONT_STACK = '"Plus Jakarta Sans", ui-sans-serif, system-ui, -apple-system, sans-serif';

export interface ExportRenderState {
  appTitle: string;
  cityName: string;
  data: LoadedCityData;
  route: RouteResult;
  mode: TravelMode;
  viewMode: ViewMode;
  catA: CategoryId;
  catB: CategoryId;
  ratio: AspectRatioId;
  mapStyle: MapStyleId;
  autoFit: boolean;
  durationSeconds: DurationSeconds;
  originLabel: string;
}

export interface InteractiveRenderState {
  data: LoadedCityData;
  route: RouteResult | null;
  mode: TravelMode;
  viewMode: ViewMode;
  catA: CategoryId;
  catB: CategoryId;
  mapStyle: MapStyleId;
  camera: MapCamera;
  dpr: number;
  durationSeconds: DurationSeconds;
  isInteracting: boolean;
  /** Animated 0..1 split fraction (0 = single full-bleed, 1 = 50/50 compare split) */
  splitProgress?: number;
  hoverWorld?: { x: number; y: number } | null;
}

export interface ComputedPanel {
  rect: PanelRect;
  viewport: ViewportTransform;
  category: CategoryMeta;
}

export interface RenderLayout {
  width: number;
  height: number;
  scaleFactor: number;
  panels: ComputedPanel[];
}

interface CachedSnapshot {
  canvas: OffscreenLikeCanvas;
  city: string;
  mode: TravelMode;
  hasModeGraph: boolean;
  mapStyle: MapStyleId;
  dpr: number;
  centerX: number;
  centerY: number;
  scale: number;
  width: number;
  height: number;
}

/**
 * Offscreen basemap cache supporting instant reprojected blitting during active pan/zoom
 * and crisp overscanned vector rasterization when settled.
 */
export class StaticLayerCache {
  private snap: CachedSnapshot | null = null;

  drawBasemap(
    ctx: AnyCanvas2DContext,
    rect: PanelRect,
    vp: ViewportTransform,
    data: LoadedCityData,
    mode: TravelMode,
    theme: MapThemePalette,
    dpr: number,
    allowStale: boolean,
    overscan = 1.0,
  ): void {
    const pw = Math.max(1, Math.round(rect.width));
    const ph = Math.max(1, Math.round(rect.height));
    const s = this.snap;
    const hasModeGraph = Boolean(data.renderGraphs[mode]);
    const sameKey =
      s !== null &&
      s.city === data.basemap.city &&
      s.mode === mode &&
      s.hasModeGraph === hasModeGraph &&
      s.mapStyle === theme.id;

    const exactMatch =
      sameKey &&
      Math.abs(s.dpr - dpr) < 0.01 &&
      Math.abs(s.scale - vp.scale) / Math.max(1e-6, vp.scale) < 0.002 &&
      Math.abs(s.centerX - vp.centerX) * vp.scale < 0.5 &&
      Math.abs(s.centerY - vp.centerY) * vp.scale < 0.5 &&
      s.width >= pw &&
      s.height >= ph;

    let overscanCovers = false;
    if (sameKey && !exactMatch && Math.abs(s.dpr - dpr) < 0.01) {
      if (Math.abs(s.scale - vp.scale) / Math.max(1e-6, vp.scale) < 0.002) {
        const sHalfW = (s.width * 0.5) / s.scale;
        const sHalfH = (s.height * 0.5) / s.scale;
        overscanCovers =
          vp.visMinX >= s.centerX - sHalfW &&
          vp.visMaxX <= s.centerX + sHalfW &&
          vp.visMinY >= s.centerY - sHalfH &&
          vp.visMaxY <= s.centerY + sHalfH;
      }
    }

    const canBlitStale =
      allowStale && sameKey && vp.scale / s.scale > 0.15 && vp.scale / s.scale < 6.5;

    if (exactMatch || overscanCovers || canBlitStale) {
      const snap = this.snap!;
      if (canBlitStale) {
        ctx.fillStyle = theme.land;
        ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
      }
      const tlWx = snap.centerX - (snap.width * 0.5) / snap.scale;
      const tlWy = snap.centerY + (snap.height * 0.5) / snap.scale;
      const dx = rect.x + rect.width * 0.5 + (tlWx - vp.centerX) * vp.scale;
      const dy = rect.y + rect.height * 0.5 - (tlWy - vp.centerY) * vp.scale;
      const ratio = vp.scale / snap.scale;
      ctx.drawImage(snap.canvas, dx, dy, snap.width * ratio, snap.height * ratio);
      return;
    }

    const cw = Math.max(2, Math.round(pw * overscan));
    const ch = Math.max(2, Math.round(ph * overscan));
    let canvas = s?.canvas ?? null;
    if (!canvas) {
      if (typeof OffscreenCanvas !== 'undefined') {
        canvas = new OffscreenCanvas(cw, ch);
      } else {
        const el = document.createElement('canvas');
        el.width = cw;
        el.height = ch;
        canvas = el;
      }
    } else if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }

    const lctx = canvas.getContext('2d', { alpha: false }) as AnyCanvas2DContext | null;
    if (lctx) {
      const snapVp = cameraToViewport(
        { x: 0, y: 0, width: cw, height: ch },
        { centerX: vp.centerX, centerY: vp.centerY, scale: vp.scale },
      );
      paintStaticBasemap(lctx, cw, ch, snapVp, data, mode, theme, dpr);
    }

    this.snap = {
      canvas,
      city: data.basemap.city,
      mode,
      hasModeGraph,
      mapStyle: theme.id,
      dpr,
      centerX: vp.centerX,
      centerY: vp.centerY,
      scale: vp.scale,
      width: cw,
      height: ch,
    };

    const offX = (rect.width - cw) * 0.5;
    const offY = (rect.height - ch) * 0.5;
    ctx.drawImage(canvas, rect.x + offX, rect.y + offY, cw, ch);
  }

  clear(): void {
    if (this.snap) {
      this.snap.canvas.width = 1;
      this.snap.canvas.height = 1;
      this.snap = null;
    }
  }
}

export function computeInteractiveLayout(
  width: number,
  height: number,
  viewMode: ViewMode,
  catA: CategoryId,
  catB: CategoryId,
  camera: MapCamera,
  splitProgress?: number,
): RenderLayout {
  const sp =
    splitProgress !== undefined
      ? Math.max(0, Math.min(1, splitProgress))
      : viewMode === 'compare'
        ? 1
        : 0;
  const rects: PanelRect[] = [];
  if (sp <= 0.001) {
    rects.push({ x: 0, y: 0, width, height });
  } else if (width >= height * 0.85) {
    const secondW = Math.max(1, Math.round((width * 0.5) * sp));
    const firstW = Math.max(1, width - secondW);
    rects.push({ x: 0, y: 0, width: firstW, height });
    rects.push({ x: firstW, y: 0, width: secondW, height });
  } else {
    const secondH = Math.max(1, Math.round((height * 0.5) * sp));
    const firstH = Math.max(1, height - secondH);
    rects.push({ x: 0, y: 0, width, height: firstH });
    rects.push({ x: 0, y: firstH, width, height: secondH });
  }

  const cats = rects.length === 1 ? [CATEGORY_MAP[catA]] : [CATEGORY_MAP[catA], CATEGORY_MAP[catB]];
  return {
    width,
    height,
    scaleFactor: 1,
    panels: rects.map((rect, idx) => ({
      rect,
      viewport: cameraToViewport(rect, camera),
      category: cats[idx]!,
    })),
  };
}

export function computeRenderLayout(
  width: number,
  height: number,
  ratio: AspectRatioId,
  viewMode: ViewMode,
  catA: CategoryId,
  catB: CategoryId,
  route: RouteResult,
  autoFit: boolean,
): RenderLayout {
  const s = Math.min(width, height) / 1080;
  const spec = ASPECT_RATIOS[ratio];

  const padX = Math.round(44 * s);
  const padTop = Math.round(38 * s);
  const headerH = Math.round(ratio === '9:16' ? 120 * s : 112 * s);
  const footerH = Math.round(48 * s);
  const gap = Math.round(18 * s);

  const areaX = padX;
  const areaY = padTop + headerH;
  const areaW = Math.max(1, width - padX * 2);
  const areaH = Math.max(1, height - areaY - footerH);

  const rects: PanelRect[] = [];
  if (viewMode === 'single') {
    rects.push({ x: areaX, y: areaY, width: areaW, height: areaH });
  } else if (spec.layout === 'stacked') {
    const eachH = Math.max(1, Math.floor((areaH - gap) / 2));
    const actualGap = areaH - eachH * 2;
    rects.push({ x: areaX, y: areaY, width: areaW, height: eachH });
    rects.push({ x: areaX, y: areaY + eachH + actualGap, width: areaW, height: eachH });
  } else {
    const eachW = Math.max(1, Math.floor((areaW - gap) / 2));
    const actualGap = areaW - eachW * 2;
    rects.push({ x: areaX, y: areaY, width: eachW, height: areaH });
    rects.push({ x: areaX + eachW + actualGap, y: areaY, width: eachW, height: areaH });
  }

  const cats = viewMode === 'single' ? [CATEGORY_MAP[catA]] : [CATEGORY_MAP[catA], CATEGORY_MAP[catB]];
  return {
    width,
    height,
    scaleFactor: s,
    panels: rects.map((rect, idx) => ({
      rect,
      viewport: computeViewport(rect, route.snappedX, route.snappedY, route.bbox, route.mode, autoFit),
      category: cats[idx]!,
    })),
  };
}

export function hitTestLayout(
  layout: RenderLayout,
  canvasX: number,
  canvasY: number,
): { panelIndex: number; worldX: number; worldY: number } | null {
  for (let i = 0; i < layout.panels.length; i++) {
    const p = layout.panels[i]!;
    const r = p.rect;
    if (canvasX >= r.x && canvasX <= r.x + r.width && canvasY >= r.y && canvasY <= r.y + r.height) {
      const [worldX, worldY] = screenToWorld(p.viewport, canvasX, canvasY);
      return { panelIndex: i, worldX, worldY };
    }
  }
  return null;
}

function traceRoundedRect(
  ctx: AnyCanvas2DContext,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.min(radius, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function setTabularNums(ctx: AnyCanvas2DContext): void {
  const ext = ctx as AnyCanvas2DContext & { fontVariantNumeric?: string };
  if ('fontVariantNumeric' in ext) {
    try {
      ext.fontVariantNumeric = 'tabular-nums';
    } catch {
    }
  }
}

function setLetterSpacing(ctx: AnyCanvas2DContext, value: string): void {
  const ext = ctx as AnyCanvas2DContext & { letterSpacing?: string };
  if ('letterSpacing' in ext) {
    try {
      ext.letterSpacing = value;
    } catch {
    }
  }
}

function ringOverlaps(ring: Float32Array, minX: number, maxX: number, minY: number, maxY: number): boolean {
  let bMinX = Infinity;
  let bMaxX = -Infinity;
  let bMinY = Infinity;
  let bMaxY = -Infinity;
  for (let k = 0; k < ring.length; k += 2) {
    const px = ring[k]!;
    const py = ring[k + 1]!;
    if (px < bMinX) bMinX = px;
    if (px > bMaxX) bMaxX = px;
    if (py < bMinY) bMinY = py;
    if (py > bMaxY) bMaxY = py;
  }
  return !(bMaxX < minX || bMinX > maxX || bMaxY < minY || bMinY > maxY);
}

function addRingsToPath(
  path: Path2D,
  rings: Float32Array[],
  vp: ViewportTransform,
): void {
  const sc = vp.scale;
  const cx = vp.centerX;
  const cy = vp.centerY;
  const pcx = vp.pxCenterX;
  const pcy = vp.pxCenterY;
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r]!;
    if (ring.length < 6) continue;
    path.moveTo(pcx + (ring[0]! - cx) * sc, pcy - (ring[1]! - cy) * sc);
    for (let k = 2; k < ring.length; k += 2) {
      path.lineTo(pcx + (ring[k]! - cx) * sc, pcy - (ring[k + 1]! - cy) * sc);
    }
    path.closePath();
  }
}

function paintStaticBasemap(
  ctx: AnyCanvas2DContext,
  pw: number,
  ph: number,
  vp: ViewportTransform,
  data: LoadedCityData,
  mode: TravelMode,
  theme: MapThemePalette,
  dpr: number,
): void {
  const { basemap } = data;
  const sc = vp.scale;
  const cssScale = sc / Math.max(0.5, dpr);
  const cx = vp.centerX;
  const cy = vp.centerY;
  const localCx = pw * 0.5;
  const localCy = ph * 0.5;
  const minX = vp.visMinX;
  const maxX = vp.visMaxX;
  const minY = vp.visMinY;
  const maxY = vp.visMaxY;

  ctx.fillStyle = theme.landOuter;
  ctx.fillRect(0, 0, pw, ph);

  const bb: MetricBBox = basemap.bboxMetric;
  const bx0 = localCx + (bb.minX - cx) * sc;
  const by0 = localCy - (bb.maxY - cy) * sc;
  const bw = (bb.maxX - bb.minX) * sc;
  const bh = (bb.maxY - bb.minY) * sc;
  ctx.fillStyle = theme.land;
  ctx.fillRect(bx0, by0, bw, bh);

  // 1. Passive park & green polygons (even-odd preserves holes)
  const parkPath = new Path2D();
  for (let i = 0; i < basemap.parks.length; i++) {
    const rings = basemap.parks[i]!;
    if (!ringOverlaps(rings[0]!, minX, maxX, minY, maxY)) continue;
    addRingsToPath(parkPath, rings, vp);
  }
  ctx.fillStyle = theme.parkFill;
  ctx.fill(parkPath, 'evenodd');
  if (cssScale >= 0.14) {
    ctx.lineWidth = Math.max(0.6, 0.9 * dpr);
    ctx.strokeStyle = theme.parkStroke;
    ctx.stroke(parkPath);
  }

  // 2. Water bodies (Brda, Kanał Bydgoski, Wisła, Balaton) - even-odd preserves islands like Wyspa Młyńska
  const waterPath = new Path2D();
  for (let i = 0; i < basemap.water.length; i++) {
    const rings = basemap.water[i]!;
    if (!ringOverlaps(rings[0]!, minX, maxX, minY, maxY)) continue;
    addRingsToPath(waterPath, rings, vp);
  }
  ctx.fillStyle = theme.waterFill;
  ctx.fill(waterPath, 'evenodd');
  ctx.lineWidth = Math.max(0.7, 1.0 * dpr);
  ctx.strokeStyle = theme.waterStroke;
  ctx.stroke(waterPath);

  if (basemap.waterLines.length > 0) {
    const linePath = new Path2D();
    for (let i = 0; i < basemap.waterLines.length; i++) {
      const line = basemap.waterLines[i]!;
      if (line.length < 4 || !ringOverlaps(line, minX, maxX, minY, maxY)) continue;
      linePath.moveTo(localCx + (line[0]! - cx) * sc, localCy - (line[1]! - cy) * sc);
      for (let k = 2; k < line.length; k += 2) {
        linePath.lineTo(localCx + (line[k]! - cx) * sc, localCy - (line[k + 1]! - cy) * sc);
      }
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const canalW = Math.max(1.4 * dpr, 5.0 * sc);
    ctx.lineWidth = canalW + 1.4 * dpr;
    ctx.strokeStyle = theme.waterStroke;
    ctx.stroke(linePath);
    ctx.lineWidth = canalW;
    ctx.strokeStyle = theme.waterFill;
    ctx.stroke(linePath);
  }

  const rg = data.renderGraphs[mode] ?? data.renderGraphs.walk ?? data.renderGraphs.bike;
  if (!rg) return;
  const { nodesX, nodesY, bgFrom, bgTo, bgClass, bgCount, bgClassOffsets } = rg;

  const showPaths = cssScale >= 0.12;
  const showUrban = cssScale >= 0.032;
  const pathLayer = showPaths ? new Path2D() : null;
  const urbanLayer = showUrban ? new Path2D() : null;
  const majorLayer = new Path2D();

  // bgFrom/bgTo are sorted by roadClass (0..3), so zoomed-out views skip footpaths in O(1)
  const loopEnd = showPaths ? bgCount : showUrban ? bgClassOffsets[1] : bgClassOffsets[0];

  for (let i = 0; i < loopEnd; i++) {
    const cls = bgClass[i]!;
    const u = bgFrom[i]!;
    const v = bgTo[i]!;
    const ux = nodesX[u]!;
    const uy = nodesY[u]!;
    const vx = nodesX[v]!;
    const vy = nodesY[v]!;
    if ((ux < minX && vx < minX) || (ux > maxX && vx > maxX)) continue;
    if ((uy < minY && vy < minY) || (uy > maxY && vy > maxY)) continue;

    const sx0 = localCx + (ux - cx) * sc;
    const sy0 = localCy - (uy - cy) * sc;
    const sx1 = localCx + (vx - cx) * sc;
    const sy1 = localCy - (vy - cy) * sc;
    if (cls === 0) {
      majorLayer.moveTo(sx0, sy0);
      majorLayer.lineTo(sx1, sy1);
    } else if (cls === 1 && urbanLayer) {
      urbanLayer.moveTo(sx0, sy0);
      urbanLayer.lineTo(sx1, sy1);
    } else if (pathLayer) {
      pathLayer.moveTo(sx0, sy0);
      pathLayer.lineTo(sx1, sy1);
    }
  }

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (pathLayer) {
    ctx.lineWidth = Math.max(0.55, Math.min(1.6, cssScale * 3.0) * dpr);
    ctx.strokeStyle = theme.roadPath;
    ctx.stroke(pathLayer);
  }

  if (urbanLayer) {
    const urbanW = Math.max(0.55, Math.min(4.2, 0.55 + cssScale * 4.5)) * dpr;
    if (cssScale >= 0.28 && !theme.isDark) {
      ctx.lineWidth = urbanW + 1.1 * dpr;
      ctx.strokeStyle = theme.panelBorder;
      ctx.stroke(urbanLayer);
      ctx.lineWidth = urbanW;
      ctx.strokeStyle = theme.roadUrbanClose;
      ctx.stroke(urbanLayer);
    } else {
      ctx.lineWidth = urbanW;
      ctx.strokeStyle = cssScale >= 0.14 ? theme.roadUrbanClose : theme.roadUrbanFar;
      ctx.stroke(urbanLayer);
    }
  }

  const majorW = Math.max(1.2, Math.min(6.4, 1.0 + cssScale * 7.2)) * dpr;
  if (!theme.isDark) {
    ctx.lineWidth = majorW + 1.5 * dpr;
    ctx.strokeStyle = theme.roadMajorCasing;
    ctx.stroke(majorLayer);
  }
  ctx.lineWidth = majorW;
  ctx.strokeStyle = theme.roadMajorFill;
  ctx.stroke(majorLayer);

  ctx.save();
  ctx.setLineDash([6 * dpr, 5 * dpr]);
  ctx.lineWidth = Math.max(0.9, 1.1 * dpr);
  ctx.strokeStyle = theme.roadMajorCasing;
  ctx.strokeRect(bx0, by0, bw, bh);
  ctx.restore();
}

function drawDistrictLabels(
  ctx: AnyCanvas2DContext,
  panel: ComputedPanel,
  data: LoadedCityData,
  theme: MapThemePalette,
  dpr: number,
  isExport: boolean,
): void {
  const { viewport: vp, rect } = panel;
  const cssScale = vp.scale / Math.max(0.5, dpr);
  const showMinor = cssScale >= 0.16 && !isExport;
  const fontSize = Math.round(10.5 * dpr);
  const margin = 12 * dpr;
  const placed: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];

  ctx.save();
  ctx.font = `600 ${fontSize}px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  setLetterSpacing(ctx, '0.07em');

  const districts = data.basemap.districts;
  const maxLabels = isExport ? 10 : showMinor ? 42 : 20;
  let count = 0;

  for (let i = 0; i < districts.length && count < maxLabels; i++) {
    const d = districts[i]!;
    if (!d.major && !showMinor) continue;
    if (d.x < vp.visMinX || d.x > vp.visMaxX || d.y < vp.visMinY || d.y > vp.visMaxY) continue;
    const sx = worldToScreenX(vp, d.x);
    const sy = worldToScreenY(vp, d.y);
    if (
      sx < rect.x + margin * 2 ||
      sx > rect.x + rect.width - margin * 2 ||
      sy < rect.y + margin * 2 ||
      sy > rect.y + rect.height - margin * 2
    ) {
      continue;
    }

    const label = d.name.toUpperCase();
    const w = ctx.measureText(label).width;
    const padX = 16 * dpr;
    const padY = 12 * dpr;
    const x0 = sx - w * 0.5 - padX;
    const x1 = sx + w * 0.5 + padX;
    const y0 = sy - fontSize * 0.5 - padY;
    const y1 = sy + fontSize * 0.5 + padY;

    let collides = false;
    for (let j = 0; j < placed.length; j++) {
      const b = placed[j]!;
      if (x0 < b.x1 && x1 > b.x0 && y0 < b.y1 && y1 > b.y0) {
        collides = true;
        break;
      }
    }
    if (collides) continue;
    placed.push({ x0, y0, x1, y1 });
    count++;

    ctx.lineJoin = 'round';
    ctx.lineWidth = 3.6 * dpr;
    ctx.strokeStyle = theme.districtHalo;
    ctx.strokeText(label, sx, sy);
    ctx.fillStyle = d.major ? theme.districtText : theme.districtMinorText;
    ctx.fillText(label, sx, sy);
  }

  setLetterSpacing(ctx, '0px');
  ctx.restore();
}

function drawScaleBar(
  ctx: AnyCanvas2DContext,
  vp: ViewportTransform,
  theme: MapThemePalette,
  x: number,
  y: number,
  dpr: number,
): void {
  const candidates = [50, 100, 200, 250, 500, 1000, 2000, 5000];
  const raw = (84 * dpr) / Math.max(1e-5, vp.scale);
  let best = candidates[0]!;
  let bestDiff = Infinity;
  for (const c of candidates) {
    const diff = Math.abs(Math.log(c / raw));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = c;
    }
  }
  const label = best >= 1000 ? `${best / 1000}\u00A0km` : `${best}\u00A0m`;
  const barPx = best * vp.scale;
  const tickH = 4 * dpr;

  ctx.save();
  ctx.lineWidth = Math.max(1.2, 1.4 * dpr);
  ctx.strokeStyle = theme.scaleBarStroke;
  ctx.beginPath();
  ctx.moveTo(x, y - tickH);
  ctx.lineTo(x, y);
  ctx.lineTo(x + barPx, y);
  ctx.lineTo(x + barPx, y - tickH);
  ctx.stroke();

  const fontSize = Math.round(11 * dpr);
  ctx.font = `600 ${fontSize}px ${FONT_STACK}`;
  setTabularNums(ctx);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.lineWidth = 3 * dpr;
  ctx.strokeStyle = theme.districtHalo;
  ctx.strokeText(label, x, y - 4 * dpr);
  ctx.fillStyle = theme.scaleBarText;
  ctx.fillText(label, x, y - 4 * dpr);
  ctx.restore();
}

function truncateText(ctx: AnyCanvas2DContext, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = '…';
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid) + ellipsis).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return text.slice(0, Math.max(1, lo)) + ellipsis;
}

interface HoveredPoiInfo {
  sx: number;
  sy: number;
  name: string;
  tHit: number | null;
}

function drawPanelOverlay(
  ctx: AnyCanvas2DContext,
  panel: ComputedPanel,
  data: LoadedCityData,
  route: RouteResult | null,
  mode: TravelMode,
  theme: MapThemePalette,
  simTime: number,
  animTime: number,
  durationSeconds: number,
  dpr: number,
  isExport: boolean,
  hoverWorld: { x: number; y: number } | null,
): { activeCount: number; lastHitSim: number } {
  const { viewport: vp, rect, category } = panel;
  const isReachOnly = category.index < 0;
  const isParks = category.id === 'parks';
  const rgb = theme.isDark ? category.darkRgb : category.rgb;
  const accentHex = theme.isDark ? category.darkColor : category.color;
  const crestRgb = theme.isDark ? lightenRgb(rgb, 0.72) : darkenRgb(rgb, 0.42);
  const lightRgb = lightenRgb(rgb, 0.36);
  const cssScale = vp.scale / Math.max(0.5, dpr);
  const { pois, basemap } = data;
  const targetCat = category.index;
  const catIndices = targetCat >= 0 ? pois.byCategory[targetCat] : undefined;

  let activeCount = 0;
  let lastHitSim = -Infinity;
  const reachedParkByEid = isParks
    ? new Map<number, { tHit: number; entX: number; entY: number }>()
    : null;
  const hitTimeByPoi = !isReachOnly && !isParks && hoverWorld ? new Map<number, number>() : null;

  if (route && !isReachOnly) {
    const { poiHitCount, poiIndex, poiCategory, poiTHit } = route;
    for (let i = 0; i < poiHitCount; i++) {
      const tHit = poiTHit[i]!;
      if (tHit > simTime) break;
      if (poiCategory[i] !== targetCat) continue;
      activeCount++;
      lastHitSim = tHit;
      const pidx = poiIndex[i]!;
      if (reachedParkByEid) {
        reachedParkByEid.set(pois.entityId[pidx]!, {
          tHit,
          entX: pois.x[pidx]!,
          entY: pois.y[pidx]!,
        });
      } else if (hitTimeByPoi) {
        hitTimeByPoi.set(pidx, tHit);
      }
    }
  }

  // 1A. For "Parki i zieleń": highlight actual park POLYGONS (never scatter entrance dots!)
  if (isParks) {
    const unreachedPath = new Path2D();
    const reachedPath = new Path2D();
    const shapes = basemap.parkShapes;
    const minX = vp.visMinX;
    const maxX = vp.visMaxX;
    const minY = vp.visMinY;
    const maxY = vp.visMaxY;

    for (let i = 0; i < shapes.length; i++) {
      const sh = shapes[i]!;
      const b = sh.bbox;
      if (b.maxX < minX || b.minX > maxX || b.maxY < minY || b.minY > maxY) continue;
      if (reachedParkByEid && reachedParkByEid.has(sh.entityId)) {
        addRingsToPath(reachedPath, sh.rings, vp);
      } else {
        addRingsToPath(unreachedPath, sh.rings, vp);
      }
    }

    ctx.fillStyle = theme.parkActiveFill;
    ctx.fill(unreachedPath, 'evenodd');
    ctx.lineWidth = Math.max(0.75, 1.0 * dpr);
    ctx.strokeStyle = theme.parkActiveStroke;
    ctx.stroke(unreachedPath);

    if (reachedParkByEid && reachedParkByEid.size > 0) {
      ctx.fillStyle = theme.parkReachedFill;
      ctx.fill(reachedPath, 'evenodd');
      ctx.lineWidth = Math.max(1.2, 1.75 * dpr);
      ctx.strokeStyle = theme.parkReachedStroke;
      ctx.stroke(reachedPath);
    }
  } else if (catIndices && catIndices.length > 0) {
    const px = pois.x;
    const py = pois.y;
    const hasRoute = route !== null;
    const dotR = Math.max(
      1.3,
      (hasRoute ? 2.15 : 2.75) *
        Math.min(1.45, Math.max(0.85, cssScale * 3.8 + 0.65)) *
        dpr,
    );

    const ctxPath = new Path2D();
    for (let i = 0; i < catIndices.length; i++) {
      const idx = catIndices[i]!;
      const wx = px[idx]!;
      const wy = py[idx]!;
      if (wx < vp.visMinX || wx > vp.visMaxX || wy < vp.visMinY || wy > vp.visMaxY) continue;
      const sx = worldToScreenX(vp, wx);
      const sy = worldToScreenY(vp, wy);
      ctxPath.moveTo(sx + dotR, sy);
      ctxPath.arc(sx, sy, dotR, 0, Math.PI * 2);
    }

    if (!hasRoute) {
      ctx.fillStyle = rgba(rgb, theme.isDark ? 0.72 : 0.62);
      ctx.fill(ctxPath);
      if (cssScale >= 0.08) {
        ctx.lineWidth = Math.max(0.7, 0.9 * dpr);
        ctx.strokeStyle = theme.isDark ? 'rgba(12, 15, 22, 0.85)' : 'rgba(255, 255, 255, 0.85)';
        ctx.stroke(ctxPath);
      }
    } else {
      ctx.fillStyle = rgba(rgb, theme.isDark ? 0.2 : 0.24);
      ctx.fill(ctxPath);
    }
  }

  const routeRg = route ? data.renderGraphs[route.mode] : undefined;
  if (route && routeRg && simTime > 0 && route.edgeCount > 0) {
    const nodesX = routeRg.nodesX;
    const nodesY = routeRg.nodesY;
    const { edgeCount, edgeFrom, edgeTo, edgeTStart, edgeTEnd, edgeClass } = route;

    const settledMajor = new Path2D();
    const settledMinor = new Path2D();
    const coolingPath = new Path2D();
    const warmPath = new Path2D();
    const hotPath = new Path2D();

    const stopThreshold = simTime + 1.05;
    const sc = vp.scale;
    const cx = vp.centerX;
    const cy = vp.centerY;
    const pcx = vp.pxCenterX;
    const pcy = vp.pxCenterY;
    const minX = vp.visMinX;
    const maxX = vp.visMaxX;
    const minY = vp.visMinY;
    const maxY = vp.visMaxY;

    for (let i = 0; i < edgeCount; i++) {
      const t0 = edgeTStart[i]!;
      if (t0 > simTime) {
        if (t0 > stopThreshold) break;
        continue;
      }
      const u = edgeFrom[i]!;
      const v = edgeTo[i]!;
      const ux = nodesX[u]!;
      const uy = nodesY[u]!;
      const vx = nodesX[v]!;
      const vy = nodesY[v]!;
      if ((ux < minX && vx < minX) || (ux > maxX && vx > maxX)) continue;
      if ((uy < minY && vy < minY) || (uy > maxY && vy > maxY)) continue;

      const t1 = edgeTEnd[i]!;
      let ex = vx;
      let ey = vy;
      let partial = false;
      if (simTime < t1) {
        const dt = t1 - t0;
        const frac = dt > 1e-4 ? (simTime - t0) / dt : 1;
        ex = ux + (vx - ux) * frac;
        ey = uy + (vy - uy) * frac;
        partial = true;
      }

      const sx0 = pcx + (ux - cx) * sc;
      const sy0 = pcy - (uy - cy) * sc;
      const sx1 = pcx + (ex - cx) * sc;
      const sy1 = pcy - (ey - cy) * sc;

      if (partial) {
        warmPath.moveTo(sx0, sy0);
        warmPath.lineTo(sx1, sy1);
        hotPath.moveTo(sx0, sy0);
        hotPath.lineTo(sx1, sy1);
      } else {
        const age = simTime - t1;
        if (age <= 14) {
          warmPath.moveTo(sx0, sy0);
          warmPath.lineTo(sx1, sy1);
          hotPath.moveTo(sx0, sy0);
          hotPath.lineTo(sx1, sy1);
        } else if (age <= 40) {
          warmPath.moveTo(sx0, sy0);
          warmPath.lineTo(sx1, sy1);
        } else if (age <= 78) {
          coolingPath.moveTo(sx0, sy0);
          coolingPath.lineTo(sx1, sy1);
        } else if (edgeClass[i] === 0) {
          settledMajor.moveTo(sx0, sy0);
          settledMajor.lineTo(sx1, sy1);
        } else {
          settledMinor.moveTo(sx0, sy0);
          settledMinor.lineTo(sx1, sy1);
        }
      }
    }

    const zoomBoost = Math.min(1.65, Math.max(0.72, 0.65 + cssScale * 2.2));
    const w = dpr * zoomBoost * (mode === 'walk' ? 1.12 : 0.88);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (theme.isDark) {
      ctx.lineWidth = Math.max(0.7, 1.05 * w);
      ctx.strokeStyle = rgba(rgb, mode === 'walk' ? 0.28 : 0.22);
      ctx.stroke(settledMinor);

      ctx.lineWidth = Math.max(1.05, 1.55 * w);
      ctx.strokeStyle = rgba(rgb, mode === 'walk' ? 0.48 : 0.38);
      ctx.stroke(settledMajor);

      ctx.lineWidth = Math.max(0.95, 1.4 * w);
      ctx.strokeStyle = rgba(rgb, 0.56);
      ctx.stroke(coolingPath);

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineWidth = Math.max(2.6, 5.2 * w);
      ctx.strokeStyle = rgba(rgb, 0.16);
      ctx.stroke(warmPath);
      ctx.lineWidth = Math.max(1.3, 2.1 * w);
      ctx.strokeStyle = rgba(lightRgb, 0.52);
      ctx.stroke(warmPath);
      ctx.lineWidth = Math.max(1.0, 1.35 * w);
      ctx.strokeStyle = rgba(crestRgb, 0.85);
      ctx.stroke(hotPath);
      ctx.restore();
    } else {
      ctx.lineWidth = Math.max(0.75, 1.15 * w);
      ctx.strokeStyle = rgba(rgb, mode === 'walk' ? 0.30 : 0.24);
      ctx.stroke(settledMinor);

      ctx.lineWidth = Math.max(1.2, 1.85 * w);
      ctx.strokeStyle = rgba(rgb, mode === 'walk' ? 0.58 : 0.48);
      ctx.stroke(settledMajor);

      ctx.lineWidth = Math.max(1.05, 1.65 * w);
      ctx.strokeStyle = rgba(rgb, 0.68);
      ctx.stroke(coolingPath);

      ctx.lineWidth = Math.max(3.2, 5.4 * w);
      ctx.strokeStyle = rgba(rgb, 0.20);
      ctx.stroke(warmPath);

      ctx.lineWidth = Math.max(1.5, 2.35 * w);
      ctx.strokeStyle = rgba(rgb, 0.90);
      ctx.stroke(warmPath);

      ctx.lineWidth = Math.max(1.1, 1.55 * w);
      ctx.strokeStyle = rgba(crestRgb, 0.98);
      ctx.stroke(hotPath);
    }
  }

  // 3A. Parks: ONE single representative pin per unique park + ripple at winning entrance
  const rippleDuration = 0.55;
  const pinScale = Math.min(1.38, Math.max(0.88, 0.78 + cssScale * 1.4));
  const haloColor = theme.isDark ? '#0C0F16' : '#FFFFFF';

  if (isParks) {
    const centers = basemap.parkCenters;
    const reachedHalo = new Path2D();
    const reachedDot = new Path2D();
    const idleHalo = new Path2D();
    const idleDot = new Path2D();
    const rActive = Math.max(2.6, 3.6 * pinScale * dpr);
    const rIdle = Math.max(1.6, 2.1 * pinScale * dpr);

    for (let i = 0; i < centers.length; i++) {
      const c = centers[i]!;
      if (c.x < vp.visMinX || c.x > vp.visMaxX || c.y < vp.visMinY || c.y > vp.visMaxY) continue;
      const sx = worldToScreenX(vp, c.x);
      const sy = worldToScreenY(vp, c.y);
      const hit = reachedParkByEid?.get(c.entityId);
      if (hit) {
        reachedHalo.moveTo(sx + rActive + 1.5 * dpr, sy);
        reachedHalo.arc(sx, sy, rActive + 1.5 * dpr, 0, Math.PI * 2);
        reachedDot.moveTo(sx + rActive, sy);
        reachedDot.arc(sx, sy, rActive, 0, Math.PI * 2);
      } else if (c.name && (route === null || cssScale >= 0.14)) {
        idleHalo.moveTo(sx + rIdle + 1.0 * dpr, sy);
        idleHalo.arc(sx, sy, rIdle + 1.0 * dpr, 0, Math.PI * 2);
        idleDot.moveTo(sx + rIdle, sy);
        idleDot.arc(sx, sy, rIdle, 0, Math.PI * 2);
      }
    }

    ctx.fillStyle = haloColor;
    ctx.fill(idleHalo);
    ctx.fillStyle = rgba(rgb, route ? 0.45 : 0.72);
    ctx.fill(idleDot);

    if (reachedParkByEid && reachedParkByEid.size > 0) {
      ctx.fillStyle = haloColor;
      ctx.fill(reachedHalo);
      ctx.fillStyle = accentHex;
      ctx.fill(reachedDot);

      // Single ripple emanating from the exact reached entrance of each newly reached park
      if (route) {
        for (const info of reachedParkByEid.values()) {
          const hitAnim = (info.tHit / route.maxSeconds) * durationSeconds;
          const ageAnim = animTime - hitAnim;
          if (ageAnim >= 0 && ageAnim <= rippleDuration) {
            const sx = worldToScreenX(vp, info.entX);
            const sy = worldToScreenY(vp, info.entY);
            const u = ageAnim / rippleDuration;
            const eased = 1 - Math.pow(1 - u, 3);
            ctx.beginPath();
            ctx.arc(sx, sy, rActive + eased * 20 * dpr, 0, Math.PI * 2);
            ctx.fillStyle = rgba(rgb, (1 - u) * 0.16);
            ctx.fill();
            ctx.lineWidth = Math.max(1, (2.2 - 1.2 * u) * dpr);
            ctx.strokeStyle = rgba(rgb, (1 - u) * (1 - u) * 0.85);
            ctx.stroke();
          }
        }
      }
    }
  } else if (route && activeCount > 0) {
    const { poiHitCount, poiIndex, poiCategory, poiTHit, maxSeconds } = route;
    const baseR = Math.max(2.6, 3.7 * pinScale * dpr);
    const haloR = baseR + Math.max(1.2, 1.65 * dpr);
    const haloPath = new Path2D();
    const dotPath = new Path2D();

    for (let i = 0; i < poiHitCount; i++) {
      const tHit = poiTHit[i]!;
      if (tHit > simTime) break;
      if (poiCategory[i] !== targetCat) continue;

      const pidx = poiIndex[i]!;
      const wx = pois.x[pidx]!;
      const wy = pois.y[pidx]!;
      if (wx < vp.visMinX || wx > vp.visMaxX || wy < vp.visMinY || wy > vp.visMaxY) continue;
      const sx = worldToScreenX(vp, wx);
      const sy = worldToScreenY(vp, wy);

      haloPath.moveTo(sx + haloR, sy);
      haloPath.arc(sx, sy, haloR, 0, Math.PI * 2);
      dotPath.moveTo(sx + baseR, sy);
      dotPath.arc(sx, sy, baseR, 0, Math.PI * 2);

      const hitAnim = (tHit / maxSeconds) * durationSeconds;
      const ageAnim = animTime - hitAnim;
      if (ageAnim >= 0 && ageAnim <= rippleDuration) {
        const u = ageAnim / rippleDuration;
        const eased = 1 - Math.pow(1 - u, 3);
        ctx.beginPath();
        ctx.arc(sx, sy, baseR + eased * 18 * dpr, 0, Math.PI * 2);
        ctx.fillStyle = rgba(rgb, (1 - u) * 0.14);
        ctx.fill();
        ctx.lineWidth = Math.max(1, (2.2 - 1.2 * u) * dpr);
        ctx.strokeStyle = rgba(rgb, (1 - u) * (1 - u) * 0.78);
        ctx.stroke();
      }
    }

    ctx.fillStyle = haloColor;
    ctx.fill(haloPath);
    ctx.fillStyle = accentHex;
    ctx.fill(dotPath);
  }

  // 3.8 District labels (above park polygons & street trails, below origin pin & hover tooltip)
  drawDistrictLabels(ctx, panel, data, theme, dpr, isExport);

  if (route) {
    const ox = worldToScreenX(vp, route.snappedX);
    const oy = worldToScreenY(vp, route.snappedY);
    if (route.snapDistanceMeters > 8) {
      const rawX = worldToScreenX(vp, route.originX);
      const rawY = worldToScreenY(vp, route.originY);
      ctx.save();
      ctx.setLineDash([3 * dpr, 3 * dpr]);
      ctx.lineWidth = Math.max(1, 1.2 * dpr);
      ctx.strokeStyle = theme.originTether;
      ctx.beginPath();
      ctx.moveTo(rawX, rawY);
      ctx.lineTo(ox, oy);
      ctx.stroke();
      ctx.restore();
    }

    const pulseU = (((animTime % 2.2) + 2.2) % 2.2) / 2.2;
    ctx.beginPath();
    ctx.arc(ox, oy, (7 + pulseU * 14) * dpr, 0, Math.PI * 2);
    ctx.lineWidth = Math.max(1, 1.6 * dpr);
    ctx.strokeStyle = rgba(rgb, (1 - pulseU) * 0.48);
    ctx.stroke();

    const originR = Math.max(4.5, 6 * dpr);
    ctx.save();
    ctx.beginPath();
    ctx.arc(ox, oy, originR + 2.8 * dpr, 0, Math.PI * 2);
    ctx.fillStyle = theme.originHalo;
    ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
    ctx.shadowBlur = 8 * dpr;
    ctx.shadowOffsetY = 2 * dpr;
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(ox, oy, originR, 0, Math.PI * 2);
    ctx.fillStyle = theme.originCore;
    ctx.fill();
  }

  // 5. Hovered POI tooltip (for parks: hit-test single park centers; for others: category POIs)
  if (hoverWorld && !isReachOnly) {
    const hx = worldToScreenX(vp, hoverWorld.x);
    const hy = worldToScreenY(vp, hoverWorld.y);
    if (hx >= rect.x && hx <= rect.x + rect.width && hy >= rect.y && hy <= rect.y + rect.height) {
      let closest: HoveredPoiInfo | null = null;
      if (isParks) {
        let bestD2 = 22 * dpr * (22 * dpr);
        for (let i = 0; i < basemap.parkCenters.length; i++) {
          const c = basemap.parkCenters[i]!;
          if (!c.name) continue;
          const sx = worldToScreenX(vp, c.x);
          const sy = worldToScreenY(vp, c.y);
          const d2 = (sx - hx) * (sx - hx) + (sy - hy) * (sy - hy);
          if (d2 < bestD2) {
            bestD2 = d2;
            const hit = reachedParkByEid?.get(c.entityId);
            closest = { sx, sy, name: c.name, tHit: hit ? hit.tHit : null };
          }
        }
      } else if (catIndices) {
        let bestD2 = 14 * dpr * (14 * dpr);
        const px = pois.x;
        const py = pois.y;
        const names = pois.names;
        for (let i = 0; i < catIndices.length; i++) {
          const idx = catIndices[i]!;
          const name = names[idx];
          if (!name) continue;
          const sx = worldToScreenX(vp, px[idx]!);
          const sy = worldToScreenY(vp, py[idx]!);
          const d2 = (sx - hx) * (sx - hx) + (sy - hy) * (sy - hy);
          if (d2 < bestD2) {
            bestD2 = d2;
            closest = { sx, sy, name, tHit: hitTimeByPoi?.get(idx) ?? null };
          }
        }
      }

      if (closest) {
        const suffix = closest.tHit !== null ? ` · ${Math.max(1, Math.round(closest.tHit / 60))}\u00A0min` : '';
        const text = `${closest.name}${suffix}`;
        const fz = Math.round(12 * dpr);
        ctx.save();
        ctx.font = `500 ${fz}px ${FONT_STACK}`;
        const tw = ctx.measureText(text).width;
        const padX = 10 * dpr;
        const padY = 6 * dpr;
        const bw = tw + padX * 2;
        const bh = fz + padY * 2;
        const tx = Math.max(rect.x + 8 * dpr, Math.min(rect.x + rect.width - bw - 8 * dpr, closest.sx - bw * 0.5));
        const ty = Math.max(rect.y + 8 * dpr, closest.sy - bh - 10 * dpr);

        ctx.shadowColor = 'rgba(0, 0, 0, 0.2)';
        ctx.shadowBlur = 10 * dpr;
        ctx.shadowOffsetY = 3 * dpr;
        traceRoundedRect(ctx, tx, ty, bw, bh, 8 * dpr);
        ctx.fillStyle = theme.tooltipBg;
        ctx.fill();
        ctx.shadowColor = 'transparent';

        ctx.fillStyle = theme.tooltipText;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, tx + padX, ty + bh * 0.5 + 0.5 * dpr);
        ctx.restore();
      }
    }
  }

  return { activeCount, lastHitSim };
}

/**
 * Full-bleed interactive map renderer supporting free pan/zoom, initial whole-city overview,
 * 3 switchable map styles, polygon-based park highlighting, and synchronized split view.
 */
export function renderInteractiveFrame(
  ctx: AnyCanvas2DContext,
  state: InteractiveRenderState,
  simTimeSeconds: number,
  animProgress: number,
  cache: StaticLayerCache,
): { layout: RenderLayout; counts: number[] } {
  const width = ctx.canvas.width;
  const height = ctx.canvas.height;
  const {
    data,
    route,
    mode,
    viewMode,
    catA,
    catB,
    mapStyle,
    camera,
    dpr,
    durationSeconds,
    isInteracting,
  } = state;
  const theme = MAP_THEMES[mapStyle];
  const maxSec = route?.maxSeconds ?? 900;
  const simTime = Math.max(0, Math.min(maxSec, simTimeSeconds));
  const animTime = animProgress * durationSeconds;

  const layout = computeInteractiveLayout(
    width,
    height,
    viewMode,
    catA,
    catB,
    camera,
    state.splitProgress,
  );
  const counts: number[] = [];

  ctx.fillStyle = theme.landOuter;
  ctx.fillRect(0, 0, width, height);

  for (let i = 0; i < layout.panels.length; i++) {
    const panel = layout.panels[i]!;
    ctx.save();
    ctx.beginPath();
    ctx.rect(panel.rect.x, panel.rect.y, panel.rect.width, panel.rect.height);
    ctx.clip();

    const overscan = width / Math.max(1, dpr) < 768 ? 1.12 : 1.25;
    cache.drawBasemap(ctx, panel.rect, panel.viewport, data, mode, theme, dpr, isInteracting, overscan);
    const { activeCount } = drawPanelOverlay(
      ctx,
      panel,
      data,
      route,
      mode,
      theme,
      simTime,
      animTime,
      durationSeconds,
      dpr,
      false,
      state.hoverWorld ?? null,
    );
    counts.push(activeCount);
    ctx.restore();
  }

  if (layout.panels.length === 2) {
    const a = layout.panels[0]!;
    const b = layout.panels[1]!;
    ctx.fillStyle = theme.panelBorder;
    if (b.rect.x > a.rect.x) {
      ctx.fillRect(a.rect.width, 0, Math.max(1, Math.round(dpr)), height);
    } else {
      ctx.fillRect(0, a.rect.height, width, Math.max(1, Math.round(dpr)));
    }
  }

  return { layout, counts };
}

/**
 * Pure, deterministic export-card renderer (100% geometric sans-serif, matching chosen map style)
 * shared identically by MP4, GIF, and the export preview dialog.
 */
export function renderFrame(
  ctx: AnyCanvas2DContext,
  state: ExportRenderState,
  simTimeSeconds: number,
  animProgress: number,
  cache?: StaticLayerCache,
): RenderLayout {
  const width = ctx.canvas.width;
  const height = ctx.canvas.height;
  const theme = MAP_THEMES[state.mapStyle];
  const simTime = Math.max(0, Math.min(state.route.maxSeconds, simTimeSeconds));
  const animTime = animProgress * state.durationSeconds;

  const layout = computeRenderLayout(
    width,
    height,
    state.ratio,
    state.viewMode,
    state.catA,
    state.catB,
    state.route,
    state.autoFit,
  );
  const s = layout.scaleFactor;

  ctx.fillStyle = theme.exportFrameBg;
  ctx.fillRect(0, 0, width, height);

  const padX = Math.round(44 * s);
  const padTop = Math.round(36 * s);
  const titleSize = Math.round((state.ratio === '9:16' ? 44 : 40) * s);
  const subSize = Math.round(18.5 * s);
  const originSize = Math.round(14.5 * s);
  const timerSize = Math.round((state.ratio === '9:16' ? 30 : 32) * s);

  const timeText = formatHudTime(simTime);
  ctx.save();
  setTabularNums(ctx);
  ctx.font = `600 ${timerSize}px ${FONT_STACK}`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  ctx.fillStyle = theme.inkStrong;
  const timerY = padTop + Math.round(6 * s);
  ctx.fillText(timeText, width - padX, timerY);
  const maxTimerW = ctx.measureText('15\u00A0min 00\u00A0s').width;

  const barY = timerY + timerSize + Math.round(10 * s);
  const barH = Math.max(2, Math.round(3 * s));
  const barX = width - padX - maxTimerW;
  ctx.fillStyle = theme.panelBorder;
  traceRoundedRect(ctx, barX, barY, maxTimerW, barH, barH * 0.5);
  ctx.fill();

  const frac = simTime / Math.max(1, state.route.maxSeconds);
  const fillW = maxTimerW * frac;
  const colA = theme.isDark ? CATEGORY_MAP[state.catA].darkColor : CATEGORY_MAP[state.catA].color;
  const colB = theme.isDark ? CATEGORY_MAP[state.catB].darkColor : CATEGORY_MAP[state.catB].color;
  if (fillW > 1) {
    if (state.viewMode === 'compare') {
      const g = ctx.createLinearGradient(barX, 0, barX + maxTimerW, 0);
      g.addColorStop(0, colA);
      g.addColorStop(1, colB);
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = colA;
    }
    traceRoundedRect(ctx, barX, barY, fillW, barH, barH * 0.5);
    ctx.fill();
  }
  ctx.restore();

  const leftMaxW = Math.max(120 * s, width - padX * 2 - maxTimerW - 32 * s);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.save();
  setLetterSpacing(ctx, '-0.025em');
  ctx.font = `700 ${titleSize}px ${FONT_STACK}`;
  ctx.fillStyle = theme.inkStrong;
  ctx.fillText(truncateText(ctx, state.cityName, leftMaxW), padX, padTop);
  ctx.restore();

  const subtitle =
    state.mode === 'walk' ? 'w zasięgu 15\u00A0min pieszo' : 'w zasięgu 15\u00A0min rowerem';
  const subY = padTop + titleSize + Math.round(4 * s);
  ctx.font = `500 ${subSize}px ${FONT_STACK}`;
  ctx.fillStyle = theme.inkBody;
  ctx.fillText(truncateText(ctx, subtitle, leftMaxW), padX, subY);

  const originText = `od: ${state.originLabel || state.cityName}`;
  const originY = subY + subSize + Math.round(6 * s);
  ctx.font = `500 ${originSize}px ${FONT_STACK}`;
  ctx.fillStyle = theme.inkSecondary;
  ctx.fillText(truncateText(ctx, originText, leftMaxW), padX, originY);

  const cornerRadius = Math.round(18 * s);
  for (let i = 0; i < layout.panels.length; i++) {
    const panel = layout.panels[i]!;
    const { rect, viewport: vp, category } = panel;
    const catAccent = theme.isDark ? category.darkColor : category.color;
    const catInk = theme.isDark ? category.darkColor : category.ink;

    ctx.save();
    traceRoundedRect(ctx, rect.x, rect.y, rect.width, rect.height, cornerRadius);
    ctx.clip();

    if (cache) {
      cache.drawBasemap(ctx, rect, vp, state.data, state.mode, theme, s, false, 1.0);
    } else {
      ctx.save();
      ctx.translate(rect.x, rect.y);
      paintStaticBasemap(ctx, rect.width, rect.height, vp, state.data, state.mode, theme, s);
      ctx.restore();
    }

    const { activeCount, lastHitSim } = drawPanelOverlay(
      ctx,
      panel,
      state.data,
      state.route,
      state.mode,
      theme,
      simTime,
      animTime,
      state.durationSeconds,
      s,
      true,
      null,
    );

    const scrimW = Math.min(rect.width * 0.68, 340 * s);
    const scrimH = 152 * s;
    const scrim = ctx.createRadialGradient(
      rect.x + rect.width,
      rect.y,
      12 * s,
      rect.x + rect.width,
      rect.y,
      Math.max(scrimW, scrimH),
    );
    scrim.addColorStop(0, theme.scrimTop);
    scrim.addColorStop(0.55, theme.scrimMid);
    scrim.addColorStop(1, theme.scrimEnd);
    ctx.fillStyle = scrim;
    ctx.fillRect(rect.x + rect.width - scrimW, rect.y, scrimW, scrimH);

    const insetX = Math.round(24 * s);
    const insetY = Math.round(20 * s);
    const anchorX = rect.x + rect.width - insetX;
    const anchorY = rect.y + insetY;
    const compact = rect.width < 560 * s ? 0.84 : 1;
    const numSize = Math.round(56 * s * compact);
    const labelSize = Math.round(16 * s * compact);
    const isReachOnly = category.index < 0;

    if (!isReachOnly) {
      let popScale = 1;
      if (lastHitSim > -Infinity) {
        const since = animTime - (lastHitSim / state.route.maxSeconds) * state.durationSeconds;
        if (since >= 0 && since <= 0.24) {
          const k = 1 - since / 0.24;
          popScale = 1 + 0.1 * k * k;
        }
      }

      ctx.save();
      ctx.translate(anchorX, anchorY);
      ctx.scale(popScale, popScale);
      setTabularNums(ctx);
      setLetterSpacing(ctx, '-0.03em');
      ctx.font = `700 ${numSize}px ${FONT_STACK}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillStyle = catInk;
      ctx.fillText(String(activeCount), 0, 0);
      ctx.restore();
    }

    const labelY = isReachOnly ? anchorY + Math.round(6 * s) : anchorY + numSize + Math.round(4 * s);
    ctx.font = `600 ${labelSize}px ${FONT_STACK}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    const maxLabelW = rect.width - insetX * 2 - 18 * s;
    const displayLabel = truncateText(ctx, category.label, maxLabelW);
    const labelW = ctx.measureText(displayLabel).width;
    ctx.fillStyle = theme.inkStrong;
    ctx.fillText(displayLabel, anchorX, labelY);

    ctx.beginPath();
    ctx.arc(anchorX - labelW - 10 * s, labelY + labelSize * 0.56, Math.max(2.5, 4 * s * compact), 0, Math.PI * 2);
    ctx.fillStyle = catAccent;
    ctx.fill();

    drawScaleBar(ctx, vp, theme, rect.x + 20 * s, rect.y + rect.height - 18 * s, s);
    ctx.restore();

    traceRoundedRect(ctx, rect.x + 0.5, rect.y + 0.5, rect.width - 1, rect.height - 1, cornerRadius);
    ctx.lineWidth = Math.max(0.8, 1 * s);
    ctx.strokeStyle = theme.panelBorder;
    ctx.stroke();
  }

  const footerSize = Math.round(12.5 * s);
  const footerY = height - Math.round(24 * s);
  const footerText = `${state.appTitle} · ${state.cityName} · © OpenStreetMap contributors`;
  ctx.font = `500 ${footerSize}px ${FONT_STACK}`;
  const ftW = ctx.measureText(footerText).width;
  const markR = 5.5 * s;
  const markGap = 8 * s;
  const totalW = markR * 2 + markGap + ftW;
  const startX = (width - totalW) * 0.5;
  const mcx = startX + markR;

  ctx.save();
  ctx.beginPath();
  ctx.arc(mcx, footerY, markR, 0, Math.PI * 2);
  ctx.strokeStyle = theme.isDark ? 'rgba(96, 165, 250, 0.35)' : 'rgba(26, 89, 212, 0.30)';
  ctx.lineWidth = 1.4 * s;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(mcx, footerY, markR, -Math.PI * 0.5, 0);
  ctx.strokeStyle = theme.isDark ? '#60A5FA' : '#1A59D4';
  ctx.lineWidth = 2.0 * s;
  ctx.lineCap = 'round';
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(mcx, footerY, 1.8 * s, 0, Math.PI * 2);
  ctx.fillStyle = theme.inkStrong;
  ctx.fill();
  ctx.restore();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = theme.inkSecondary;
  ctx.fillText(footerText, startX + markR * 2 + markGap, footerY);

  return layout;
}
