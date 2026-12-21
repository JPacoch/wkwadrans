export type TravelMode = 'walk' | 'bike';

export type CityId =
  | 'bydgoszcz'
  | 'warszawa'
  | 'krakow'
  | 'wroclaw'
  | 'poznan'
  | 'trojmiasto'
  | 'lodz'
  | 'szczecin'
  | 'lublin'
  | 'bialystok';

export type CategoryId =
  | 'coffee'
  | 'bakery'
  | 'restaurant'
  | 'transit'
  | 'parks'
  | 'grocery'
  | 'pharmacy'
  | 'playground'
  | 'none';

export type AspectRatioId = '9:16' | '1:1' | '16:9';

export type DurationSeconds = 6 | 9 | 12;

export type ViewMode = 'compare' | 'single';

export type MapStyleId = 'paper' | 'minimal' | 'dark';

export type RawEdgeTuple = [targetNodeIdx: number, travelTimeSeconds: number, roadClass: number];

export interface RawGraphData {
  mode: TravelMode;
  speedKmh: number;
  nodes: number[];
  edges: RawEdgeTuple[][];
}

export type RawPoiTuple = [
  catIdx: number,
  entityId: number,
  lon: number,
  lat: number,
  walkNode: number,
  walkSnapSec: number,
  bikeNode: number,
  bikeSnapSec: number,
  name: string,
];

export interface RawPoisData {
  categories: CategoryId[];
  entityCount: number;
  items: RawPoiTuple[];
}

export type RawStreetTuple = [name: string, lon: number, lat: number, district: string];

export interface StreetRecord {
  name: string;
  folded: string;
  lon: number;
  lat: number;
  district: string;
}

export interface DistrictCentroid {
  name: string;
  lon: number;
  lat: number;
}

export interface ProjectedDistrict extends DistrictCentroid {
  x: number;
  y: number;
  major: boolean;
}

export type RawParkShapeTuple = [
  entityId: number,
  name: string,
  repLon: number,
  repLat: number,
  rings: number[][],
];

export interface ProjectedParkShape {
  entityId: number;
  name: string;
  repX: number;
  repY: number;
  rings: Float32Array[];
  bbox: MetricBBox;
}

export interface ParkCenterMarker {
  entityId: number;
  name: string;
  x: number;
  y: number;
}

export interface RawBasemapData {
  city: string;
  bbox: [west: number, south: number, east: number, north: number];
  water: number[][][];
  waterLines: number[][];
  parks: number[][][];
  parkShapes?: RawParkShapeTuple[];
  districts: DistrictCentroid[];
}

export interface CsrGraph {
  mode: TravelMode;
  nodeCount: number;
  edgeCount: number;
  nodesX: Float32Array;
  nodesY: Float32Array;
  offsets: Int32Array;
  targets: Int32Array;
  weights: Float32Array;
  classes: Uint8Array;
  hasReverse: Uint8Array;
}

export interface RenderGraph {
  mode: TravelMode;
  nodeCount: number;
  nodesX: Float32Array;
  nodesY: Float32Array;
  bgCount: number;
  bgFrom: Int32Array;
  bgTo: Int32Array;
  bgClass: Uint8Array;
  /** End index in bgFrom/bgTo for roadClass 0, 1, 2, 3 (sorted ascending for O(1) LOD skip) */
  bgClassOffsets: [number, number, number, number];
}

export interface ProjectedPoiData {
  count: number;
  entityCount: number;
  categories: CategoryId[];
  catIdx: Uint8Array;
  entityId: Int32Array;
  x: Float32Array;
  y: Float32Array;
  walkNode: Int32Array;
  walkSnapSec: Float32Array;
  bikeNode: Int32Array;
  bikeSnapSec: Float32Array;
  names: string[];
  byCategory: Int32Array[];
}

export interface ProjectedBasemap {
  city: string;
  bbox: [west: number, south: number, east: number, north: number];
  bboxMetric: MetricBBox;
  water: Float32Array[][];
  waterLines: Float32Array[];
  parks: Float32Array[][];
  /** Counted park polygons linked to routing entityId (highlighted instead of entrance dots) */
  parkShapes: ProjectedParkShape[];
  /** Exactly one visual representative center per unique counted park entity */
  parkCenters: ParkCenterMarker[];
  districts: ProjectedDistrict[];
}

export interface LoadedCityData {
  basemap: ProjectedBasemap;
  pois: ProjectedPoiData;
  streets: StreetRecord[];
  renderGraphs: Partial<Record<TravelMode, RenderGraph>>;
}

export interface MetricBBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface MapCamera {
  /** World X (meters) at panel center */
  centerX: number;
  /** World Y (meters) at panel center */
  centerY: number;
  /** Pixels per true ground meter (in physical canvas pixels) */
  scale: number;
}

export interface RouteResult {
  routeId: number;
  mode: TravelMode;
  originLon: number;
  originLat: number;
  originX: number;
  originY: number;
  snappedNode: number;
  snappedX: number;
  snappedY: number;
  snapDistanceMeters: number;
  maxSeconds: number;
  edgeCount: number;
  edgeFrom: Int32Array;
  edgeTo: Int32Array;
  edgeTStart: Float32Array;
  edgeTEnd: Float32Array;
  edgeClass: Uint8Array;
  poiHitCount: number;
  poiIndex: Int32Array;
  poiCategory: Uint8Array;
  poiTHit: Float32Array;
  bbox: MetricBBox;
  computeMs: number;
}

export interface RouteError {
  code: 'TOO_FAR' | 'NOT_READY' | 'INTERNAL';
  message: string;
  distanceMeters?: number;
}

export interface CityConfig {
  id: CityId;
  name: string;
  locative: string;
  genitive: string;
  slug: string;
  appTitle: string;
  appSlug: string;
  centerLon: number;
  centerLat: number;
  mobileFocus: { lon: number; lat: number; spanMeters: number };
  bbox: [west: number, south: number, east: number, north: number];
  dataBaseUrl: string;
  maxSnapDistanceMeters: number;
  maxSeconds: number;
  placeholder: string;
  presets: readonly OriginPreset[];
  majorDistricts: readonly string[];
}

export interface OriginPreset {
  id: string;
  name: string;
  shortLabel: string;
  lon: number;
  lat: number;
}

export interface GeocoderResult {
  label: string;
  subtitle: string;
  lon: number;
  lat: number;
  source: 'photon' | 'local';
}

export interface AspectRatioSpec {
  id: AspectRatioId;
  label: string;
  shortLabel: string;
  layout: 'stacked' | 'side-by-side';
  width: number;
  height: number;
  mp4Width: number;
  mp4Height: number;
  gifWidth: number;
  gifHeight: number;
}
