import type { MapStyleId } from '../types/geo';

export interface MapThemePalette {
  id: MapStyleId;
  label: string;
  isDark: boolean;
  swatchBg: string;
  swatchWater: string;
  swatchPark: string;
  exportFrameBg: string;
  land: string;
  landOuter: string;
  panelBorder: string;
  parkFill: string;
  parkStroke: string;
  parkActiveFill: string;
  parkActiveStroke: string;
  parkReachedFill: string;
  parkReachedStroke: string;
  waterFill: string;
  waterStroke: string;
  roadMajorCasing: string;
  roadMajorFill: string;
  roadUrbanClose: string;
  roadUrbanFar: string;
  roadPath: string;
  districtText: string;
  districtMinorText: string;
  districtHalo: string;
  inkStrong: string;
  inkBody: string;
  inkSecondary: string;
  scaleBarStroke: string;
  scaleBarText: string;
  originCore: string;
  originHalo: string;
  originTether: string;
  tooltipBg: string;
  tooltipText: string;
  scrimTop: string;
  scrimMid: string;
  scrimEnd: string;
}

export const MAP_THEMES: Record<MapStyleId, MapThemePalette> = {
  paper: {
    id: 'paper',
    label: 'Jasna',
    isDark: false,
    swatchBg: '#F5F6F8',
    swatchWater: '#C2DFF6',
    swatchPark: '#D6ECDC',
    exportFrameBg: '#FAFAFC',
    land: '#F5F6F8',
    landOuter: '#E9ECF1',
    panelBorder: '#DCE0E8',
    parkFill: '#D6ECDC',
    parkStroke: '#BCDEC5',
    parkActiveFill: '#C2E5CB',
    parkActiveStroke: '#77BE89',
    parkReachedFill: 'rgba(21, 134, 56, 0.34)',
    parkReachedStroke: '#158638',
    waterFill: '#C2DFF6',
    waterStroke: '#96C3E8',
    roadMajorCasing: '#CFD4DE',
    roadMajorFill: '#FFFFFF',
    roadUrbanClose: '#FFFFFF',
    roadUrbanFar: '#DFE3EB',
    roadPath: '#E4E7EE',
    districtText: '#58606E',
    districtMinorText: 'rgba(88, 96, 110, 0.72)',
    districtHalo: 'rgba(250, 250, 252, 0.90)',
    inkStrong: '#161920',
    inkBody: '#3D434E',
    inkSecondary: '#5D6470',
    scaleBarStroke: '#5D6470',
    scaleBarText: '#3D434E',
    originCore: '#161920',
    originHalo: '#FFFFFF',
    originTether: 'rgba(22, 25, 32, 0.35)',
    tooltipBg: '#161920',
    tooltipText: '#FFFFFF',
    scrimTop: 'rgba(250, 250, 252, 0.92)',
    scrimMid: 'rgba(250, 250, 252, 0.45)',
    scrimEnd: 'rgba(250, 250, 252, 0)',
  },
  minimal: {
    id: 'minimal',
    label: 'Minimal',
    isDark: false,
    swatchBg: '#F7F8FA',
    swatchWater: '#D7E2EC',
    swatchPark: '#E6ECE7',
    exportFrameBg: '#FFFFFF',
    land: '#F7F8FA',
    landOuter: '#EBEEF2',
    panelBorder: '#E0E4EA',
    parkFill: '#E6ECE7',
    parkStroke: '#D2DDD4',
    parkActiveFill: '#CBE3D0',
    parkActiveStroke: '#7EB98C',
    parkReachedFill: 'rgba(21, 134, 56, 0.34)',
    parkReachedStroke: '#158638',
    waterFill: '#D7E2EC',
    waterStroke: '#B8C9D9',
    roadMajorCasing: '#D4D9E1',
    roadMajorFill: '#FFFFFF',
    roadUrbanClose: '#FFFFFF',
    roadUrbanFar: '#E3E7ED',
    roadPath: '#E7EBF0',
    districtText: '#5A616C',
    districtMinorText: 'rgba(90, 97, 108, 0.72)',
    districtHalo: 'rgba(255, 255, 255, 0.9)',
    inkStrong: '#181B20',
    inkBody: '#3E444D',
    inkSecondary: '#5A616C',
    scaleBarStroke: '#5A616C',
    scaleBarText: '#3E444D',
    originCore: '#181B20',
    originHalo: '#FFFFFF',
    originTether: 'rgba(24, 27, 32, 0.35)',
    tooltipBg: '#181B20',
    tooltipText: '#FFFFFF',
    scrimTop: 'rgba(255, 255, 255, 0.92)',
    scrimMid: 'rgba(255, 255, 255, 0.45)',
    scrimEnd: 'rgba(255, 255, 255, 0)',
  },
  dark: {
    id: 'dark',
    label: 'Ciemna',
    isDark: true,
    swatchBg: '#141821',
    swatchWater: '#090D15',
    swatchPark: '#1A2722',
    exportFrameBg: '#0C0F16',
    land: '#141821',
    landOuter: '#0D1017',
    panelBorder: '#242A37',
    parkFill: '#1A2722',
    parkStroke: '#23362E',
    parkActiveFill: '#1E382B',
    parkActiveStroke: '#357855',
    parkReachedFill: 'rgba(52, 211, 153, 0.30)',
    parkReachedStroke: '#34D399',
    waterFill: '#090D15',
    waterStroke: '#1D293D',
    roadMajorCasing: '#232A38',
    roadMajorFill: '#2B3344',
    roadUrbanClose: '#232936',
    roadUrbanFar: '#1E2430',
    roadPath: '#1B212C',
    districtText: '#9AA4B4',
    districtMinorText: 'rgba(154, 164, 180, 0.68)',
    districtHalo: 'rgba(14, 18, 26, 0.85)',
    inkStrong: '#F3F5F8',
    inkBody: '#CBD2DD',
    inkSecondary: '#9AA4B4',
    scaleBarStroke: '#9AA4B4',
    scaleBarText: '#CBD2DD',
    originCore: '#FFFFFF',
    originHalo: '#0C0F16',
    originTether: 'rgba(243, 245, 248, 0.4)',
    tooltipBg: '#F3F5F8',
    tooltipText: '#141821',
    scrimTop: 'rgba(12, 15, 22, 0.88)',
    scrimMid: 'rgba(12, 15, 22, 0.4)',
    scrimEnd: 'rgba(12, 15, 22, 0)',
  },
};

export const MAP_THEME_LIST: readonly MapThemePalette[] = [
  MAP_THEMES.paper,
  MAP_THEMES.minimal,
  MAP_THEMES.dark,
];
