import { CATEGORY_MAP, isCategoryId, type PolishForms } from '../config/categories';
import { ASPECT_RATIOS } from '../config/city';
import type {
  AspectRatioId,
  CategoryId,
  DurationSeconds,
  MapStyleId,
  TravelMode,
  ViewMode,
} from '../types/geo';

const plPlurals = new Intl.PluralRules('pl');
const plNumber = new Intl.NumberFormat('pl-PL');

export function formatCountPl(count: number, forms: PolishForms): string {
  const rule = plPlurals.select(count);
  const noun = rule === 'one' ? forms.one : rule === 'few' ? forms.few : forms.many;
  return `${plNumber.format(count)}\u00A0${noun}`;
}

export function formatNumberPl(count: number): string {
  return plNumber.format(count);
}

/** Format simulation seconds as `12 min 45 s` (fixed two-digit seconds). */
export function formatHudTime(seconds: number): string {
  const clamped = Math.max(0, Math.min(900, Math.floor(seconds + 1e-4)));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}\u00A0min ${String(secs).padStart(2, '0')}\u00A0s`;
}

/** Format simulation seconds as `00:00` → `15:00` for playback bar. */
export function formatClock(seconds: number): string {
  const clamped = Math.max(0, Math.min(900, Math.floor(seconds + 1e-4)));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function foldPolish(value: string): string {
  return value
    .toLowerCase()
    .replaceAll('ł', 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export function slugifyPolish(text: string): string {
  return foldPolish(text)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function buildExportFilename(
  appSlug: string,
  citySlug: string,
  mode: TravelMode,
  viewMode: ViewMode,
  catA: CategoryId,
  catB: CategoryId,
  ext: 'mp4' | 'webm' | 'gif',
): string {
  const modeSlug = mode === 'walk' ? 'pieszo' : 'rowerem';
  const aSlug = CATEGORY_MAP[catA].slug;
  const bSlug = CATEGORY_MAP[catB].slug;
  const cats = viewMode === 'compare' ? `${aSlug}-vs-${bSlug}` : aSlug;
  return `${slugifyPolish(appSlug)}-${slugifyPolish(citySlug)}-${modeSlug}-${cats}.${ext}`;
}

export interface UrlAppState {
  lat?: number;
  lon?: number;
  mode?: TravelMode;
  catA?: CategoryId;
  catB?: CategoryId;
  ratio?: AspectRatioId;
  view?: ViewMode;
  duration?: DurationSeconds;
  style?: MapStyleId;
}

export function parseUrlState(search: string): UrlAppState {
  const params = new URLSearchParams(search);
  const out: UrlAppState = {};

  const latStr = params.get('lat');
  const lngStr = params.get('lng');
  if (latStr !== null && lngStr !== null) {
    const lat = Number(latStr);
    const lon = Number(lngStr);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      out.lat = lat;
      out.lon = lon;
    }
  }

  const mode = params.get('mode');
  if (mode === 'walk' || mode === 'bike') out.mode = mode;

  const a = params.get('a');
  if (a && isCategoryId(a)) out.catA = a;

  const b = params.get('b');
  if (b && isCategoryId(b)) out.catB = b;

  const ratio = params.get('ratio');
  if (ratio && ratio in ASPECT_RATIOS) out.ratio = ratio as AspectRatioId;

  const view = params.get('view');
  if (view === 'compare' || view === 'single') out.view = view;

  const dur = Number(params.get('dur'));
  if (dur === 6 || dur === 9 || dur === 12) out.duration = dur;

  const style = params.get('style');
  if (style === 'paper' || style === 'minimal' || style === 'dark') out.style = style;

  return out;
}

export function serializeUrlState(state: {
  origin: { lat: number; lon: number } | null;
  mode: TravelMode;
  catA: CategoryId;
  catB: CategoryId;
  ratio: AspectRatioId;
  viewMode: ViewMode;
  duration: DurationSeconds;
  mapStyle?: MapStyleId;
}): string {
  if (
    !state.origin &&
    state.mode === 'walk' &&
    state.catA === 'transit' &&
    state.viewMode === 'single' &&
    (!state.mapStyle || state.mapStyle === 'paper')
  ) {
    return '';
  }
  const params = new URLSearchParams();
  if (state.origin) {
    params.set('lat', state.origin.lat.toFixed(4));
    params.set('lng', state.origin.lon.toFixed(4));
  }
  params.set('mode', state.mode);
  params.set('a', state.catA);
  if (state.viewMode === 'compare') {
    params.set('view', 'compare');
    params.set('b', state.catB);
  }
  if (state.ratio !== '16:9') params.set('ratio', state.ratio);
  if (state.duration !== 9) params.set('dur', String(state.duration));
  if (state.mapStyle && state.mapStyle !== 'paper') params.set('style', state.mapStyle);
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}
