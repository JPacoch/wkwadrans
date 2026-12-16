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
    lat: 53.12775,
    lon: 18.04455,
  },
  {
    id: 'szwederowo',
    name: 'Szwederowo',
    shortLabel: 'Szwederowo',
    lat: 53.11285,
    lon: 17.99085,
  },
  {
    id: 'stary-fordon',
    name: 'Stary Fordon',
    shortLabel: 'Stary Fordon',
    lat: 53.14942,
    lon: 18.17385,
  },
] as const;
