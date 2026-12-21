import type { CategoryId } from '../types/geo';

export interface PolishForms {
  one: string;
  few: string;
  many: string;
}

export interface CategoryMeta {
  id: CategoryId;
  index: number;
  label: string;
  shortLabel: string;
  slug: string;
  /** High-contrast ink color (>= 5.5:1 on white and soft bg) */
  ink: string;
  inkRgb: [r: number, g: number, b: number];
  /** Vibrant map trail/marker color on light paper (>= 4.0:1 on #F4F1EC) */
  color: string;
  rgb: [r: number, g: number, b: number];
  /** Luminous lifted map color on dark obsidian map (#141821) */
  darkColor: string;
  darkRgb: [r: number, g: number, b: number];
  /** Soft tinted chip background */
  bg: string;
  /** Soft tinted chip border */
  border: string;
  plurals: PolishForms;
}

/**
 * Exact sRGB conversions of OKLCH tokens spaced >= 22° apart around the hue wheel.
 * Transit sits at H=240° (22° away from brand cobalt H=262°).
 */
export const CATEGORIES: readonly CategoryMeta[] = [
  {
    id: 'transit',
    index: 3,
    label: 'Przystanki komunikacji',
    shortLabel: 'Przystanki',
    slug: 'przystanki',
    ink: '#166795',
    inkRgb: [22, 103, 149],
    color: '#157CB4',
    rgb: [21, 124, 180],
    darkColor: '#38BDF8',
    darkRgb: [56, 189, 248],
    bg: '#E9F4FD',
    border: '#A0D0F2',
    plurals: { one: 'przystanek', few: 'przystanki', many: 'przystanków' },
  },
  {
    id: 'parks',
    index: 4,
    label: 'Parki i zieleń',
    shortLabel: 'Parki',
    slug: 'parki',
    ink: '#166F2F',
    inkRgb: [22, 111, 47],
    color: '#158638',
    rgb: [21, 134, 56],
    darkColor: '#34D399',
    darkRgb: [52, 211, 153],
    bg: '#E8F7EA',
    border: '#ABD6B0',
    plurals: { one: 'park', few: 'parki', many: 'parków' },
  },
  {
    id: 'grocery',
    index: 5,
    label: 'Sklepy spożywcze',
    shortLabel: 'Sklepy',
    slug: 'sklepy',
    ink: '#7720BB',
    inkRgb: [119, 32, 187],
    color: '#9033DE',
    rgb: [144, 51, 222],
    darkColor: '#C084FC',
    darkRgb: [192, 132, 252],
    bg: '#F5F0FD',
    border: '#D3BEEF',
    plurals: { one: 'sklep', few: 'sklepy', many: 'sklepów' },
  },
  {
    id: 'pharmacy',
    index: 6,
    label: 'Apteki',
    shortLabel: 'Apteki',
    slug: 'apteki',
    ink: '#176B69',
    inkRgb: [23, 107, 105],
    color: '#15807D',
    rgb: [21, 128, 125],
    darkColor: '#2DD4BF',
    darkRgb: [45, 212, 191],
    bg: '#E1F8F6',
    border: '#92D8D5',
    plurals: { one: 'apteka', few: 'apteki', many: 'aptek' },
  },
  {
    id: 'coffee',
    index: 0,
    label: 'Kawiarnie',
    shortLabel: 'Kawiarnie',
    slug: 'kawiarnie',
    ink: '#904E14',
    inkRgb: [144, 78, 20],
    color: '#B36013',
    rgb: [179, 96, 19],
    darkColor: '#F59E0B',
    darkRgb: [245, 158, 11],
    bg: '#FDF0E7',
    border: '#EDBE9D',
    plurals: { one: 'kawiarnia', few: 'kawiarnie', many: 'kawiarni' },
  },
  {
    id: 'restaurant',
    index: 2,
    label: 'Restauracje i gastro',
    shortLabel: 'Restauracje',
    slug: 'restauracje',
    ink: '#A81A67',
    inkRgb: [168, 26, 103],
    color: '#D11980',
    rgb: [209, 25, 128],
    darkColor: '#F472B6',
    darkRgb: [244, 114, 182],
    bg: '#FDEEF3',
    border: '#EFB7CC',
    plurals: { one: 'lokal', few: 'lokale', many: 'lokali' },
  },
  {
    id: 'playground',
    index: 7,
    label: 'Place zabaw',
    shortLabel: 'Place zabaw',
    slug: 'place-zabaw',
    ink: '#795D14',
    inkRgb: [121, 93, 20],
    color: '#937013',
    rgb: [147, 112, 19],
    darkColor: '#FACC15',
    darkRgb: [250, 204, 21],
    bg: '#FAF2E1',
    border: '#DDC695',
    plurals: { one: 'plac zabaw', few: 'place zabaw', many: 'placów zabaw' },
  },
  {
    id: 'bakery',
    index: 1,
    label: 'Piekarnie i cukiernie',
    shortLabel: 'Piekarnie',
    slug: 'piekarnie',
    ink: '#B12A14',
    inkRgb: [177, 42, 20],
    color: '#DD3114',
    rgb: [221, 49, 20],
    darkColor: '#FB923C',
    darkRgb: [251, 146, 60],
    bg: '#FDEFEC',
    border: '#F3B9AD',
    plurals: { one: 'piekarnia', few: 'piekarnie', many: 'piekarni' },
  },
  {
    id: 'none',
    index: -1,
    label: 'Tylko zasięg',
    shortLabel: 'Bez punktów',
    slug: 'zasieg',
    ink: '#1A4DC4',
    inkRgb: [26, 77, 196],
    color: '#1A59D4',
    rgb: [26, 89, 212],
    darkColor: '#60A5FA',
    darkRgb: [96, 165, 250],
    bg: '#EDF3FE',
    border: '#B3CBFA',
    plurals: { one: 'punkt', few: 'punkty', many: 'punktów' },
  },
] as const;

export const CATEGORY_MAP: Record<CategoryId, CategoryMeta> = Object.fromEntries(
  CATEGORIES.map((c) => [c.id, c]),
) as Record<CategoryId, CategoryMeta>;

export function isCategoryId(value: string): value is CategoryId {
  return value in CATEGORY_MAP;
}

export function rgba(rgb: [number, number, number], alpha: number): string {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
}

/** Lighten an RGB triple toward white for glowing wavefront crests on dark map style. */
export function lightenRgb(rgb: [number, number, number], amount: number): [number, number, number] {
  return [
    Math.round(rgb[0] + (255 - rgb[0]) * amount),
    Math.round(rgb[1] + (255 - rgb[1]) * amount),
    Math.round(rgb[2] + (255 - rgb[2]) * amount),
  ];
}
export function darkenRgb(rgb: [number, number, number], amount: number): [number, number, number] {
  return [
    Math.round(rgb[0] * (1 - amount) + 28 * amount),
    Math.round(rgb[1] * (1 - amount) + 25 * amount),
    Math.round(rgb[2] * (1 - amount) + 20 * amount),
  ];
}
