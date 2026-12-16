import type { AspectRatioId, AspectRatioSpec, CityConfig } from '../types/geo';

export const BYDGOSZCZ_CITY: CityConfig = {
  id: 'bydgoszcz',
  name: 'Bydgoszcz',
  slug: 'bydgoszcz',
  appTitle: 'w kwadrans',
  appSlug: 'w-kwadrans',
  centerLon: 18.045,
  centerLat: 53.132,
  bbox: [17.9, 53.065, 18.21, 53.195],
  dataBaseUrl: '/data',
  maxSnapDistanceMeters: 250,
  maxSeconds: 900,
};

export const ACTIVE_CITY: CityConfig = BYDGOSZCZ_CITY;

export const ASPECT_RATIOS: Record<AspectRatioId, AspectRatioSpec> = {
  '9:16': {
    id: '9:16',
    label: 'Pionowy 9:16',
    shortLabel: '9:16',
    layout: 'stacked',
    width: 1080,
    height: 1920,
    mp4Width: 1080,
    mp4Height: 1920,
    gifWidth: 720,
    gifHeight: 1280,
  },
  '1:1': {
    id: '1:1',
    label: 'Kwadrat 1:1',
    shortLabel: '1:1',
    layout: 'side-by-side',
    width: 1080,
    height: 1080,
    mp4Width: 1080,
    mp4Height: 1080,
    gifWidth: 840,
    gifHeight: 840,
  },
  '16:9': {
    id: '16:9',
    label: 'Poziomy 16:9',
    shortLabel: '16:9',
    layout: 'side-by-side',
    width: 1920,
    height: 1080,
    mp4Width: 1920,
    mp4Height: 1080,
    gifWidth: 1280,
    gifHeight: 720,
  },
};

export const ASPECT_RATIO_LIST: AspectRatioSpec[] = [
  ASPECT_RATIOS['16:9'],
  ASPECT_RATIOS['1:1'],
  ASPECT_RATIOS['9:16'],
];
