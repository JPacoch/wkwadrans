import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RawBasemapData, RawStreetTuple, StreetRecord } from '../types/geo';
import { foldPolish } from '../utils/format';
import { searchLocalPlaces } from './geocoder';

describe('Offline Bydgoszcz street & place autocomplete', () => {
  const dataDir = resolve(process.cwd(), 'public/data/bydgoszcz');
  const rawStreets = JSON.parse(readFileSync(resolve(dataDir, 'streets.json'), 'utf-8')) as RawStreetTuple[];
  const rawBasemap = JSON.parse(readFileSync(resolve(dataDir, 'basemap.json'), 'utf-8')) as RawBasemapData;
  const streets: StreetRecord[] = rawStreets.map(([name, lon, lat, district]) => ({
    name,
    folded: foldPolish(name),
    lon,
    lat,
    district,
  }));

  it('indexes at least 1,500 Bydgoszcz streets and finds Gdańska (even without diacritics or with house number)', () => {
    expect(streets.length).toBeGreaterThan(1500);

    const exact = searchLocalPlaces('Gdańska', streets, rawBasemap.districts);
    expect(exact[0]?.label).toContain('Gdańska');

    const ascii = searchLocalPlaces('gdanska 15', streets, rawBasemap.districts);
    expect(ascii[0]?.label).toContain('Gdańska');

    const prefixed = searchLocalPlaces('ul. Długa', streets, rawBasemap.districts);
    expect(prefixed[0]?.label).toContain('Długa');

    const preset = searchLocalPlaces('stary fordon', streets, rawBasemap.districts);
    expect(preset[0]?.label).toBe('Stary Fordon');
  });
});
