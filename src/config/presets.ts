import type { OriginPreset } from '../types/geo';

export const BYDGOSZCZ_PRESETS: readonly OriginPreset[] = [
  {
    id: 'stary-rynek',
    name: 'Stary Rynek',
    shortLabel: 'Stary Rynek',
    lat: 53.12195,
    lon: 18.00028,
  },
  {
    id: 'wyspa-mlynska',
    name: 'Wyspa Młyńska',
    shortLabel: 'Wyspa Młyńska',
    lat: 53.12232,
    lon: 17.99645,
  },
  {
    id: 'dworzec-glowny',
    name: 'Dworzec Główny',
    shortLabel: 'Dworzec Główny',
    lat: 53.13372,
    lon: 17.99042,
  },
  {
    id: 'bartodzieje',
    name: 'Bartodzieje',
    shortLabel: 'Bartodzieje',
    lat: 53.12655,
    lon: 18.0467,
  },
  {
    id: 'rondo-kujawskie',
    name: 'R. Kujawskie',
    shortLabel: 'R. Kujawskie',
    lat: 53.11464,
    lon: 18.00762,
  },
  {
    id: 'stary-fordon',
    name: 'Stary Fordon',
    shortLabel: 'Stary Fordon',
    lat: 53.14942,
    lon: 18.17451,
  },
] as const;
