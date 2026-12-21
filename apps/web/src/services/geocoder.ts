import { BYDGOSZCZ_CITY } from '../config/city';
import { haversineMeters } from '../engine/projection';
import type { CityConfig, DistrictCentroid, GeocoderResult, StreetRecord } from '../types/geo';
import { foldPolish } from '../utils/format';

interface PhotonProperties {
  name?: string;
  street?: string;
  housenumber?: string;
  district?: string;
  locality?: string;
  city?: string;
  osm_value?: string;
}

interface PhotonFeature {
  geometry?: {
    type?: string;
    coordinates?: [number, number];
  };
  properties?: PhotonProperties;
}

interface PhotonResponse {
  features?: PhotonFeature[];
}

function formatStreetPrefix(name: string): string {
  const lower = name.toLowerCase();
  if (
    lower.startsWith('ul.') ||
    lower.startsWith('al.') ||
    lower.startsWith('aleja ') ||
    lower.startsWith('aleje ') ||
    lower.startsWith('plac ') ||
    lower.startsWith('pl.') ||
    lower.startsWith('rondo ') ||
    lower.startsWith('skwer ') ||
    lower.startsWith('most ') ||
    lower.startsWith('bulwar ') ||
    lower.startsWith('osiedle ') ||
    lower.startsWith('rynek') ||
    lower.startsWith('stary rynek') ||
    lower.startsWith('wyspa ')
  ) {
    return name;
  }
  return `ul. ${name}`;
}

function formatPhotonLabel(
  props: PhotonProperties,
  fallbackCity: string,
): { label: string; subtitle: string } {
  const streetLine = props.street
    ? props.housenumber
      ? `${formatStreetPrefix(props.street)} ${props.housenumber}`
      : formatStreetPrefix(props.street)
    : '';
  const area = props.district ?? props.locality ?? props.city ?? fallbackCity;

  if (props.name && streetLine && foldPolish(props.name) !== foldPolish(props.street ?? '')) {
    return { label: props.name, subtitle: `${streetLine} · ${area}` };
  }
  if (streetLine) {
    return { label: streetLine, subtitle: area };
  }
  if (props.name) {
    return { label: props.name, subtitle: area };
  }
  return { label: area, subtitle: fallbackCity };
}

export function findNearestDistrict(
  lon: number,
  lat: number,
  districts: readonly DistrictCentroid[],
  cityName: string,
): string {
  if (districts.length === 0) return cityName;
  let best = districts[0]!;
  let bestDist = Infinity;
  for (let i = 0; i < districts.length; i++) {
    const d = districts[i]!;
    const dist = haversineMeters(lon, lat, d.lon, d.lat);
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  }
  return best.name;
}

function scoreMatch(foldedTarget: string, query: string): number {
  if (foldedTarget === query) return 100;
  if (foldedTarget.startsWith(query)) return 85 - Math.min(20, foldedTarget.length - query.length) * 0.2;
  const idx = foldedTarget.indexOf(` ${query}`);
  if (idx !== -1) return 70 - idx * 0.1;
  const sub = foldedTarget.indexOf(query);
  if (sub !== -1) return 45 - sub * 0.1;
  return -1;
}

/**
 * Instant offline search across Bydgoszcz presets, 1,900+ named streets & squares, and osiedla.
 * Strips optional street prefixes (`ul.`, `al.`) and trailing house numbers (`Gdańska 15`)
 * so local suggestions still appear while Photon resolves exact house numbers.
 */
export function searchLocalPlaces(
  query: string,
  streets: readonly StreetRecord[],
  districts: readonly DistrictCentroid[],
  limit = 7,
  city: CityConfig = BYDGOSZCZ_CITY,
): GeocoderResult[] {
  const foldedCity = foldPolish(city.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const citySuffixRe = new RegExp(`,?\\s*${foldedCity}$`, 'i');
  const cleaned = foldPolish(query)
    .replace(/^(ul\.|ulica|al\.|aleja|aleje|pl\.|plac)\s+/i, '')
    .replace(citySuffixRe, '')
    .trim();
  const streetOnly = cleaned.replace(/\s+\d+[a-z]?(\/\d+)?$/i, '').trim();
  const q = streetOnly.length >= 2 ? streetOnly : cleaned;
  const hasHouseNumber = streetOnly !== cleaned && streetOnly.length >= 2;
  if (q.length < 2) return [];

  const scored: Array<{ score: number; item: GeocoderResult; key: string }> = [];

  for (const preset of city.presets) {
    const s = scoreMatch(foldPolish(preset.name), q);
    if (s > 0) {
      scored.push({
        score: s + 18,
        key: `p:${foldPolish(preset.name)}`,
        item: {
          label: preset.name,
          subtitle: `Popularne miejsce · ${city.name}`,
          lon: preset.lon,
          lat: preset.lat,
          source: 'local',
        },
      });
    }
  }

  for (let i = 0; i < streets.length; i++) {
    const st = streets[i]!;
    const s = scoreMatch(st.folded, q);
    if (s > 0) {
      scored.push({
        score: s + (hasHouseNumber ? 8 : 4),
        key: `s:${st.folded}`,
        item: {
          label: formatStreetPrefix(st.name),
          subtitle: st.district
            ? hasHouseNumber
              ? `${st.district} · środek ulicy`
              : `${st.district} · ${city.name}`
            : city.name,
          lon: st.lon,
          lat: st.lat,
          source: 'local',
        },
      });
    }
  }

  for (let i = 0; i < districts.length; i++) {
    const d = districts[i]!;
    const s = scoreMatch(foldPolish(d.name), q);
    if (s > 0) {
      scored.push({
        score: s,
        key: `d:${foldPolish(d.name)}`,
        item: {
          label: d.name,
          subtitle: `Dzielnica · ${city.name}`,
          lon: d.lon,
          lat: d.lat,
          source: 'local',
        },
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const out: GeocoderResult[] = [];
  const seen = new Set<string>();
  for (const entry of scored) {
    const labelKey = foldPolish(entry.item.label);
    if (seen.has(labelKey)) continue;
    seen.add(labelKey);
    out.push(entry.item);
    if (out.length >= limit) break;
  }
  return out;
}

export async function searchAddress(
  query: string,
  city: CityConfig,
  streets: readonly StreetRecord[],
  districts: readonly DistrictCentroid[],
  signal?: AbortSignal,
): Promise<{ results: GeocoderResult[]; photonAvailable: boolean }> {
  const trimmed = query.trim();
  const local = searchLocalPlaces(trimmed, streets, districts, 6, city);
  if (trimmed.length < 2) return { results: [], photonAvailable: true };

  const [west, south, east, north] = city.bbox;
  // For multi-city metro areas like Trójmiasto, rely on bbox rather than appending "Trójmiasto" to the query
  const queryWithCity =
    city.id === 'trojmiasto' || foldPolish(trimmed).includes(foldPolish(city.name))
      ? trimmed
      : `${trimmed}, ${city.name}`;

  const params = new URLSearchParams({
    q: queryWithCity,
    lat: city.centerLat.toFixed(4),
    lon: city.centerLon.toFixed(4),
    bbox: `${west},${south},${east},${north}`,
    limit: '6',
    location_bias_scale: '0.5',
  });

  try {
    const res = await fetch(`https://photon.komoot.io/api/?${params.toString()}`, {
      signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return { results: local, photonAvailable: false };
    }
    const json = (await res.json()) as PhotonResponse;
    const out: GeocoderResult[] = [];
    const seen = new Set<string>();

    for (const feat of json.features ?? []) {
      const coords = feat.geometry?.coordinates;
      if (!coords || coords.length < 2) continue;
      const [lon, lat] = coords;
      if (lon < west || lon > east || lat < south || lat > north) continue;
      const formatted = formatPhotonLabel(feat.properties ?? {}, city.name);
      const key = foldPolish(formatted.label);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        label: formatted.label,
        subtitle: formatted.subtitle,
        lon,
        lat,
        source: 'photon',
      });
    }

    // Append distinct local matches so streets & presets remain reachable even if Photon returns few
    for (const item of local) {
      const key = foldPolish(item.label);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= 7) break;
    }

    return { results: out.slice(0, 7), photonAvailable: true };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    return { results: local, photonAvailable: false };
  }
}

export async function reverseGeocode(
  lon: number,
  lat: number,
  districts: readonly DistrictCentroid[],
  cityName: string,
  signal?: AbortSignal,
): Promise<string> {
  const fallback = findNearestDistrict(lon, lat, districts, cityName);
  const params = new URLSearchParams({
    lon: lon.toFixed(5),
    lat: lat.toFixed(5),
    limit: '1',
  });

  try {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 3500);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const res = await fetch(`https://photon.komoot.io/reverse?${params.toString()}`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return fallback;
      const json = (await res.json()) as PhotonResponse;
      const props = json.features?.[0]?.properties;
      if (!props) return fallback;

      if (props.street) {
        return props.housenumber
          ? `${formatStreetPrefix(props.street)} ${props.housenumber}`
          : formatStreetPrefix(props.street);
      }
      if (props.name) return props.name;
      if (props.district) return props.district;
      return fallback;
    } finally {
      window.clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
    }
  } catch (err) {
    if (signal?.aborted) {
      throw err;
    }
    return fallback;
  }
}
