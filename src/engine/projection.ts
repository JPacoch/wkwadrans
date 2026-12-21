import type { CityConfig, MapCamera, MetricBBox, TravelMode } from '../types/geo';

const EARTH_RADIUS_M = 6_378_137;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * Conformal local Web Mercator projection centered at a city's reference coordinate.
 * Coordinates are scaled to true ground meters at centerLat so Float32Array retains
 * sub-centimeter accuracy across a metro area and Euclidean distances match ground meters.
 */
export interface CityProjection {
  readonly centerLon: number;
  readonly centerLat: number;
  readonly originMercX: number;
  readonly originMercY: number;
  readonly groundScale: number;
  lonLatToXY(lon: number, lat: number): [x: number, y: number];
  lonToX(lon: number): number;
  latToY(lat: number): number;
  xyToLonLat(x: number, y: number): [lon: number, lat: number];
}

function rawMercX(lon: number): number {
  return EARTH_RADIUS_M * lon * DEG_TO_RAD;
}

function rawMercY(lat: number): number {
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
  return EARTH_RADIUS_M * Math.log(Math.tan(Math.PI * 0.25 + clamped * DEG_TO_RAD * 0.5));
}

export function createCityProjection(centerLon: number, centerLat: number): CityProjection {
  const originMercX = rawMercX(centerLon);
  const originMercY = rawMercY(centerLat);
  const groundScale = Math.cos(centerLat * DEG_TO_RAD);
  const invGroundScale = 1 / groundScale;

  const lonToX = (lon: number): number => (rawMercX(lon) - originMercX) * groundScale;
  const latToY = (lat: number): number => (rawMercY(lat) - originMercY) * groundScale;

  const lonLatToXY = (lon: number, lat: number): [number, number] => [lonToX(lon), latToY(lat)];

  const xyToLonLat = (x: number, y: number): [number, number] => {
    const mx = x * invGroundScale + originMercX;
    const my = y * invGroundScale + originMercY;
    const lon = (mx / EARTH_RADIUS_M) * RAD_TO_DEG;
    const lat = (2 * Math.atan(Math.exp(my / EARTH_RADIUS_M)) - Math.PI * 0.5) * RAD_TO_DEG;
    return [lon, lat];
  };

  return {
    centerLon,
    centerLat,
    originMercX,
    originMercY,
    groundScale,
    lonLatToXY,
    lonToX,
    latToY,
    xyToLonLat,
  };
}

export function createProjectionForCity(city: CityConfig): CityProjection {
  return createCityProjection(city.centerLon, city.centerLat);
}

export interface PanelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportTransform {
  /** Physical canvas pixels per true ground meter */
  scale: number;
  /** World X (meters) at panel center */
  centerX: number;
  /** World Y (meters) at panel center */
  centerY: number;
  /** Panel center X in canvas pixels */
  pxCenterX: number;
  /** Panel center Y in canvas pixels */
  pxCenterY: number;
  visMinX: number;
  visMaxX: number;
  visMinY: number;
  visMaxY: number;
}

export function cameraToViewport(panel: PanelRect, camera: MapCamera): ViewportTransform {
  const pxCenterX = panel.x + panel.width * 0.5;
  const pxCenterY = panel.y + panel.height * 0.5;
  const halfWorldW = (panel.width * 0.5) / camera.scale;
  const halfWorldH = (panel.height * 0.5) / camera.scale;
  return {
    scale: camera.scale,
    centerX: camera.centerX,
    centerY: camera.centerY,
    pxCenterX,
    pxCenterY,
    visMinX: camera.centerX - halfWorldW,
    visMaxX: camera.centerX + halfWorldW,
    visMinY: camera.centerY - halfWorldH,
    visMaxY: camera.centerY + halfWorldH,
  };
}

/**
 * Compute comfortable min/max zoom scales keeping Bydgoszcz visible while allowing street-level zoom.
 */
export function getCameraScaleBounds(
  panelW: number,
  panelH: number,
  cityBBox: MetricBBox,
  dpr: number,
): { minScale: number; maxScale: number } {
  const cityW = Math.max(1000, cityBBox.maxX - cityBBox.minX);
  const cityH = Math.max(1000, cityBBox.maxY - cityBBox.minY);
  // Fit the entire Bydgoszcz bbox with slight breathing margin
  const fitAll = Math.min(panelW / (cityW * 1.06), panelH / (cityH * 1.06));
  const minScale = Math.max(0.01 * dpr, fitAll);
  const maxScale = Math.max(minScale * 24, 1.8 * dpr);
  return { minScale, maxScale };
}

/** Clamp camera center and scale smoothly inside the Bydgoszcz boundary. */
export function clampCamera(
  camera: MapCamera,
  panelW: number,
  panelH: number,
  cityBBox: MetricBBox,
  dpr: number,
): MapCamera {
  const { minScale, maxScale } = getCameraScaleBounds(panelW, panelH, cityBBox, dpr);
  const scale = Math.max(minScale, Math.min(maxScale, camera.scale));

  const cityW = cityBBox.maxX - cityBBox.minX;
  const cityH = cityBBox.maxY - cityBBox.minY;
  const padX = 900;
  const padY = 700;
  const minBoundX = cityBBox.minX - padX;
  const maxBoundX = cityBBox.maxX + padX;
  const minBoundY = cityBBox.minY - padY;
  const maxBoundY = cityBBox.maxY + padY;

  const halfVisW = (panelW * 0.5) / scale;
  const halfVisH = (panelH * 0.5) / scale;

  let centerX: number;
  if (halfVisW * 2 >= cityW + padX * 2) {
    centerX = (cityBBox.minX + cityBBox.maxX) * 0.5;
  } else {
    centerX = Math.max(minBoundX + halfVisW, Math.min(maxBoundX - halfVisW, camera.centerX));
  }

  let centerY: number;
  if (halfVisH * 2 >= cityH + padY * 2) {
    centerY = (cityBBox.minY + cityBBox.maxY) * 0.5;
  } else {
    centerY = Math.max(minBoundY + halfVisH, Math.min(maxBoundY - halfVisH, camera.centerY));
  }

  return { centerX, centerY, scale };
}

export interface MobileFocusMetric {
  x: number;
  y: number;
  spanMeters: number;
}

/**
 * Initial overview camera: frames the full city on desktop landscape,
 * and zooms cleanly into the city's historic core on narrow portrait mobile
 * so the map fills the screen edge-to-edge without outer boundary mats.
 */
export function computeCityOverviewCamera(
  panelW: number,
  panelH: number,
  cityBBox: MetricBBox,
  dpr: number,
  mobileFocus?: MobileFocusMetric,
): MapCamera {
  const safeDpr = Math.max(1, dpr);
  const cssW = panelW / safeDpr;
  const isPortraitMobile = cssW < 768 && panelH > panelW * 1.05;

  if (isPortraitMobile) {
    const centerX = mobileFocus?.x ?? -2950;
    const centerY = mobileFocus?.y ?? -980;
    const targetSpanX = mobileFocus?.spanMeters ?? 2400;
    const scale = panelW / targetSpanX;
    return clampCamera({ centerX, centerY, scale }, panelW, panelH, cityBBox, dpr);
  }

  const { minScale } = getCameraScaleBounds(panelW, panelH, cityBBox, dpr);
  const centerX = mobileFocus ? mobileFocus.x * 0.25 + (cityBBox.minX + cityBBox.maxX) * 0.375 : (cityBBox.minX + cityBBox.maxX) * 0.5 - 600;
  const centerY = mobileFocus ? mobileFocus.y * 0.25 + (cityBBox.minY + cityBBox.maxY) * 0.375 : (cityBBox.minY + cityBBox.maxY) * 0.5 + 150;
  return clampCamera({ centerX, centerY, scale: minScale * 1.18 }, panelW, panelH, cityBBox, dpr);
}

/** Frame a 15-minute reachable bounding box with generous padding for floating controls. */
export function computeRouteFocusCamera(
  panelW: number,
  panelH: number,
  reachBBox: MetricBBox,
  mode: TravelMode,
  cityBBox: MetricBBox,
  dpr: number,
): MapCamera {
  const centerX = (reachBBox.minX + reachBBox.maxX) * 0.5;
  const centerY = (reachBBox.minY + reachBBox.maxY) * 0.5;
  const minSpan = mode === 'walk' ? 1100 : 2800;
  const spanX = Math.max(minSpan, reachBBox.maxX - reachBBox.minX) * 1.52;
  const spanY = Math.max(minSpan, reachBBox.maxY - reachBBox.minY) * 1.62;
  const scale = Math.min(panelW / spanX, panelH / spanY);
  return clampCamera({ centerX, centerY, scale }, panelW, panelH, cityBBox, dpr);
}

/** Zoom camera by `factor` while keeping the world point under `(anchorPxX, anchorPxY)` stationary. */
export function zoomCameraAt(
  camera: MapCamera,
  factor: number,
  anchorPxX: number,
  anchorPxY: number,
  panel: PanelRect,
  cityBBox: MetricBBox,
  dpr: number,
): MapCamera {
  const { minScale, maxScale } = getCameraScaleBounds(panel.width, panel.height, cityBBox, dpr);
  const nextScale = Math.max(minScale, Math.min(maxScale, camera.scale * factor));
  if (Math.abs(nextScale - camera.scale) < 1e-8) return camera;

  const pcx = panel.x + panel.width * 0.5;
  const pcy = panel.y + panel.height * 0.5;
  const wx = camera.centerX + (anchorPxX - pcx) / camera.scale;
  const wy = camera.centerY - (anchorPxY - pcy) / camera.scale;

  const nextCenterX = wx - (anchorPxX - pcx) / nextScale;
  const nextCenterY = wy + (anchorPxY - pcy) / nextScale;
  return clampCamera({ centerX: nextCenterX, centerY: nextCenterY, scale: nextScale }, panel.width, panel.height, cityBBox, dpr);
}

/** Deterministic export viewport framing a route cleanly inside an export card panel. */
export function computeViewport(
  panel: PanelRect,
  originX: number,
  originY: number,
  reachBBox: MetricBBox,
  mode: TravelMode,
  autoFit: boolean,
): ViewportTransform {
  let centerX = originX;
  let centerY = originY;
  let spanX: number;
  let spanY: number;

  if (autoFit) {
    centerX = (reachBBox.minX + reachBBox.maxX) * 0.5;
    centerY = (reachBBox.minY + reachBBox.maxY) * 0.5;
    const minSpan = mode === 'walk' ? 950 : 2400;
    spanX = Math.max(minSpan, reachBBox.maxX - reachBBox.minX) * 1.28;
    spanY = Math.max(minSpan, reachBBox.maxY - reachBBox.minY) * 1.28;
  } else {
    const radius = mode === 'walk' ? 1400 : 4100;
    spanX = radius * 2;
    spanY = radius * 2;
  }

  const scale = Math.min(panel.width / Math.max(1, spanX), panel.height / Math.max(1, spanY));
  return cameraToViewport(panel, { centerX, centerY, scale });
}

export function worldToScreenX(vp: ViewportTransform, wx: number): number {
  return vp.pxCenterX + (wx - vp.centerX) * vp.scale;
}

export function worldToScreenY(vp: ViewportTransform, wy: number): number {
  return vp.pxCenterY - (wy - vp.centerY) * vp.scale;
}

export function screenToWorld(vp: ViewportTransform, sx: number, sy: number): [wx: number, wy: number] {
  const wx = vp.centerX + (sx - vp.pxCenterX) / vp.scale;
  const wy = vp.centerY - (sy - vp.pxCenterY) / vp.scale;
  return [wx, wy];
}

export function haversineMeters(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const r = 6_371_000;
  const p1 = lat1 * DEG_TO_RAD;
  const p2 = lat2 * DEG_TO_RAD;
  const dp = p2 - p1;
  const dl = (lon2 - lon1) * DEG_TO_RAD;
  const a =
    Math.sin(dp * 0.5) * Math.sin(dp * 0.5) +
    Math.cos(p1) * Math.cos(p2) * Math.sin(dl * 0.5) * Math.sin(dl * 0.5);
  return 2 * r * Math.asin(Math.sqrt(Math.min(1, a)));
}
