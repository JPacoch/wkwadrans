import { describe, expect, it } from 'vitest';
import { BUILD_INFO } from '../config/buildInfo';
import { CATEGORY_MAP } from '../config/categories';
import { CITIES_LIST, cityPathname, parseCityFromPathname } from '../config/city';
import {
  buildExportFilename,
  foldPolish,
  formatClock,
  formatCountPl,
  formatHudTime,
  parseUrlState,
  serializeUrlState,
  slugifyPolish,
} from './format';

describe('format utilities', () => {
  it('formats HUD and clock times with non-breaking spaces', () => {
    expect(formatHudTime(0)).toBe('0\u00A0min 00\u00A0s');
    expect(formatHudTime(65)).toBe('1\u00A0min 05\u00A0s');
    expect(formatHudTime(765)).toBe('12\u00A0min 45\u00A0s');
    expect(formatHudTime(900)).toBe('15\u00A0min 00\u00A0s');
    expect(formatHudTime(999)).toBe('15\u00A0min 00\u00A0s');

    expect(formatClock(0)).toBe('00:00');
    expect(formatClock(765)).toBe('12:45');
    expect(formatClock(900)).toBe('15:00');
  });

  it('pluralizes Polish category counts accurately using Intl.PluralRules', () => {
    expect(formatCountPl(1, CATEGORY_MAP.coffee.plurals)).toBe('1\u00A0kawiarnia');
    expect(formatCountPl(2, CATEGORY_MAP.coffee.plurals)).toBe('2\u00A0kawiarnie');
    expect(formatCountPl(4, CATEGORY_MAP.coffee.plurals)).toBe('4\u00A0kawiarnie');
    expect(formatCountPl(5, CATEGORY_MAP.coffee.plurals)).toBe('5\u00A0kawiarni');
    expect(formatCountPl(22, CATEGORY_MAP.coffee.plurals)).toBe('22\u00A0kawiarnie');
    expect(formatCountPl(12, CATEGORY_MAP.coffee.plurals)).toBe('12\u00A0kawiarni');
    expect(formatCountPl(0, CATEGORY_MAP.parks.plurals)).toBe('0\u00A0parków');
  });

  it('folds and slugifies Polish diacritics cleanly', () => {
    expect(foldPolish('Gdańska 15')).toBe('gdanska 15');
    expect(slugifyPolish('Zażółć gęślą jaźń')).toBe('zazolc-gesla-jazn');
    expect(slugifyPolish('Śródmieście - Łęgnowo')).toBe('srodmiescie-legnowo');
  });

  it('builds clean Polish export filenames for w kwadrans', () => {
    expect(
      buildExportFilename('w-kwadrans', 'bydgoszcz', 'walk', 'compare', 'coffee', 'bakery', 'mp4'),
    ).toBe('w-kwadrans-bydgoszcz-pieszo-kawiarnie-vs-piekarnie.mp4');
    expect(
      buildExportFilename('w-kwadrans', 'bydgoszcz', 'bike', 'single', 'parks', 'coffee', 'gif'),
    ).toBe('w-kwadrans-bydgoszcz-rowerem-parki.gif');
  });

  it('keeps default landing URL clean and round-trips active state', () => {
    expect(
      serializeUrlState({
        origin: null,
        mode: 'walk',
        catA: 'transit',
        catB: 'parks',
        ratio: '16:9',
        viewMode: 'single',
        duration: 9,
      }),
    ).toBe('');

    const query = serializeUrlState({
      origin: { lat: 53.122, lon: 18.0005 },
      mode: 'bike',
      catA: 'transit',
      catB: 'parks',
      ratio: '9:16',
      viewMode: 'compare',
      duration: 12,
    });
    const parsed = parseUrlState(query);
    expect(parsed.lat).toBeCloseTo(53.122, 4);
    expect(parsed.lon).toBeCloseTo(18.0005, 4);
    expect(parsed.mode).toBe('bike');
    expect(parsed.catA).toBe('transit');
    expect(parsed.catB).toBe('parks');
    expect(parsed.ratio).toBe('9:16');
    expect(parsed.view).toBe('compare');
    expect(parsed.duration).toBe(12);
  });

  it('exposes safe GitHub repo, release, and commit URL metadata', () => {
    expect(BUILD_INFO.repoUrl).toBe('https://github.com/JPacoch/wkwadrans');
    expect(BUILD_INFO.authorUrl).toBe('https://www.jakubpacocha.com/');
    expect(BUILD_INFO.releaseTag).toMatch(/^v\d+(?:\.\d+)*(?:-[\w.-]+)?$/i);
    if (BUILD_INFO.hasReleaseTag) {
      expect(BUILD_INFO.releaseUrl).toBe(`${BUILD_INFO.repoUrl}/releases/tag/${BUILD_INFO.releaseTag}`);
    } else {
      expect(BUILD_INFO.releaseUrl).toBe(`${BUILD_INFO.repoUrl}/releases`);
    }
    if (BUILD_INFO.hasCommit) {
      expect(BUILD_INFO.commitUrl).toBe(`${BUILD_INFO.repoUrl}/commit/${BUILD_INFO.commitSha}`);
    } else {
      // Never emit a broken /commit/dev URL before the first git commit
      expect(BUILD_INFO.commitShort).toBe('dev');
      expect(BUILD_INFO.commitUrl).toBe(BUILD_INFO.repoUrl);
    }
  });

  it('resolves clean Polish city routes and defaults / to Bydgoszcz', () => {
    expect(parseCityFromPathname('/')).toBe('bydgoszcz');
    expect(parseCityFromPathname('/bydgoszcz')).toBe('bydgoszcz');
    expect(parseCityFromPathname('/warszawa')).toBe('warszawa');
    expect(parseCityFromPathname('/trojmiasto/')).toBe('trojmiasto');
    expect(parseCityFromPathname('/unknown-city')).toBe('bydgoszcz');
    expect(cityPathname('bydgoszcz')).toBe('/');
    expect(cityPathname('krakow')).toBe('/krakow');
    expect(CITIES_LIST).toHaveLength(10);
  });
});
