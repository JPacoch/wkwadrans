import { applyPalette, GIFEncoder, quantize } from 'gifenc';
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { describe, expect, it } from 'vitest';
import { CATEGORIES, CATEGORY_MAP } from '../config/categories';
import { ASPECT_RATIOS, BYDGOSZCZ_CITY } from '../config/city';
import type { AspectRatioId, RouteResult } from '../types/geo';
import {
  clampCamera,
  computeCityOverviewCamera,
  createProjectionForCity,
  getCameraScaleBounds,
  zoomCameraAt,
} from './projection';
import {
  computeInteractiveLayout,
  computeRenderLayout,
  hitTestLayout,
  StaticLayerCache,
} from './renderer';

function dummyRoute(): RouteResult {
  return {
    routeId: 1,
    mode: 'walk',
    originLon: 18.00028,
    originLat: 53.12195,
    originX: -3000,
    originY: -1100,
    snappedNode: 0,
    snappedX: -3000,
    snappedY: -1100,
    snapDistanceMeters: 0,
    maxSeconds: 900,
    edgeCount: 0,
    edgeFrom: new Int32Array(0),
    edgeTo: new Int32Array(0),
    edgeTStart: new Float32Array(0),
    edgeTEnd: new Float32Array(0),
    edgeClass: new Uint8Array(0),
    poiHitCount: 0,
    poiIndex: new Int32Array(0),
    poiCategory: new Uint8Array(0),
    poiTHit: new Float32Array(0),
    bbox: { minX: -4200, minY: -2100, maxX: -1800, maxY: 0 },
    computeMs: 1,
  };
}

describe('Interactive camera bounds & zooming', () => {
  const proj = createProjectionForCity(BYDGOSZCZ_CITY);
  const [w, s, e, n] = BYDGOSZCZ_CITY.bbox;
  const cityBBox = {
    minX: proj.lonToX(w),
    minY: proj.latToY(s),
    maxX: proj.lonToX(e),
    maxY: proj.latToY(n),
  };

  it('keeps overview and clamped camera strictly inside Bydgoszcz scale and bbox bounds', () => {
    const cam = computeCityOverviewCamera(1440, 900, cityBBox, 1);
    const { minScale, maxScale } = getCameraScaleBounds(1440, 900, cityBBox, 1);
    expect(cam.scale).toBeGreaterThanOrEqual(minScale);
    expect(cam.scale).toBeLessThanOrEqual(maxScale);

    const tooFarOut = clampCamera({ centerX: 999_999, centerY: -999_999, scale: 0.0001 }, 1440, 900, cityBBox, 1);
    expect(tooFarOut.scale).toBeCloseTo(minScale, 6);
    expect(tooFarOut.centerX).toBeGreaterThanOrEqual(cityBBox.minX);
    expect(tooFarOut.centerX).toBeLessThanOrEqual(cityBBox.maxX);
  });

  it('zooms into Stare Miasto / Śródmieście on portrait mobile instead of showing empty outer mats', () => {
    const mobileCam = computeCityOverviewCamera(390 * 1.75, 844 * 1.75, cityBBox, 1.75);
    const { minScale } = getCameraScaleBounds(390 * 1.75, 844 * 1.75, cityBBox, 1.75);
    expect(mobileCam.scale).toBeGreaterThan(minScale * 4);
    expect(mobileCam.centerX).toBeCloseTo(-2950, -2);
    expect(mobileCam.centerY).toBeCloseTo(-980, -2);
  });

  it('zoomCameraAt preserves the world point beneath the pointer', () => {
    const panel = { x: 0, y: 0, width: 1200, height: 800 };
    const start = { centerX: -2000, centerY: -500, scale: 0.3 };
    const ax = 420;
    const ay = 260;
    const beforeWx = start.centerX + (ax - 600) / start.scale;
    const beforeWy = start.centerY - (ay - 400) / start.scale;

    const zoomed = zoomCameraAt(start, 2.0, ax, ay, panel, cityBBox, 1);
    const afterWx = zoomed.centerX + (ax - 600) / zoomed.scale;
    const afterWy = zoomed.centerY - (ay - 400) / zoomed.scale;

    expect(afterWx).toBeCloseTo(beforeWx, 3);
    expect(afterWy).toBeCloseTo(beforeWy, 3);
  });
});

describe('computeRenderLayout, computeInteractiveLayout & hitTestLayout', () => {
  const ratios: AspectRatioId[] = ['9:16', '1:1', '16:9'];

  it.each(ratios)('produces two equal non-overlapping export panels for %s (including odd dimensions)', (ratio) => {
    const spec = ASPECT_RATIOS[ratio];
    const route = dummyRoute();

    for (const [w, h] of [
      [spec.mp4Width, spec.mp4Height],
      [spec.gifWidth, spec.gifHeight],
      [spec.gifWidth + 1, spec.gifHeight + 1],
    ] as const) {
      const layout = computeRenderLayout(w, h, ratio, 'compare', 'coffee', 'bakery', route, true);
      expect(layout.panels).toHaveLength(2);
      const a = layout.panels[0]!;
      const b = layout.panels[1]!;

      expect(a.rect.width).toBe(b.rect.width);
      expect(a.rect.height).toBe(b.rect.height);

      const overlaps =
        a.rect.x < b.rect.x + b.rect.width &&
        a.rect.x + a.rect.width > b.rect.x &&
        a.rect.y < b.rect.y + b.rect.height &&
        a.rect.y + a.rect.height > b.rect.y;
      expect(overlaps).toBe(false);

      const hit = hitTestLayout(layout, a.rect.x + a.rect.width * 0.5, a.rect.y + a.rect.height * 0.5);
      expect(hit?.panelIndex).toBe(0);
      expect(hitTestLayout(layout, 5, 5)).toBeNull();
    }
  });

  it('produces full-bleed interactive panels without dead margins', () => {
    const cam = { centerX: 0, centerY: 0, scale: 0.1 };
    const single = computeInteractiveLayout(1440, 900, 'single', 'coffee', 'bakery', cam);
    expect(single.panels[0]!.rect).toEqual({ x: 0, y: 0, width: 1440, height: 900 });

    const wideSplit = computeInteractiveLayout(1440, 900, 'compare', 'coffee', 'bakery', cam);
    expect(wideSplit.panels).toHaveLength(2);
    expect(wideSplit.panels[0]!.rect.width).toBe(720);
    expect(wideSplit.panels[1]!.rect.x).toBe(720);

    const tallSplit = computeInteractiveLayout(390, 844, 'compare', 'coffee', 'bakery', cam);
    expect(tallSplit.panels).toHaveLength(2);
    expect(tallSplit.panels[0]!.rect.height).toBe(422);
    expect(tallSplit.panels[1]!.rect.y).toBe(422);

    const midWide = computeInteractiveLayout(1440, 900, 'compare', 'transit', 'parks', cam, 0.5);
    expect(midWide.panels).toHaveLength(2);
    expect(midWide.panels[0]!.rect.width).toBe(1080);
    expect(midWide.panels[1]!.rect.width).toBe(360);
    expect(midWide.panels[1]!.rect.x).toBe(1080);

    const midTall = computeInteractiveLayout(390, 844, 'compare', 'transit', 'parks', cam, 0.5);
    expect(midTall.panels).toHaveLength(2);
    expect(midTall.panels[0]!.rect.height).toBe(633);
    expect(midTall.panels[1]!.rect.height).toBe(211);
  });

  it('orders categories as requested while keeping baked pois.json indices intact', () => {
    expect(CATEGORIES.map((c) => c.id)).toEqual([
      'transit',
      'parks',
      'grocery',
      'pharmacy',
      'coffee',
      'restaurant',
      'playground',
      'bakery',
      'none',
    ]);
    expect(CATEGORY_MAP.coffee.index).toBe(0);
    expect(CATEGORY_MAP.bakery.index).toBe(1);
    expect(CATEGORY_MAP.restaurant.index).toBe(2);
    expect(CATEGORY_MAP.transit.index).toBe(3);
    expect(CATEGORY_MAP.parks.index).toBe(4);
    expect(CATEGORY_MAP.grocery.index).toBe(5);
    expect(CATEGORY_MAP.pharmacy.index).toBe(6);
    expect(CATEGORY_MAP.playground.index).toBe(7);
    expect(CATEGORY_MAP.none.index).toBe(-1);
  });

  it('clears StaticLayerCache safely even when unused', () => {
    const cache = new StaticLayerCache();
    expect(() => cache.clear()).not.toThrow();
  });
});

describe('Export encoders sanity (gifenc & mp4-muxer)', () => {
  it('encodes a valid GIF89a with rgb565 warm-paper palette and 1.5s hold frame', () => {
    const w = 16;
    const h = 16;
    const rgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = i % 2 === 0 ? 244 : 179;
      rgba[i * 4 + 1] = i % 2 === 0 ? 241 : 96;
      rgba[i * 4 + 2] = i % 2 === 0 ? 236 : 19;
      rgba[i * 4 + 3] = 255;
    }
    const palette = quantize(rgba, 256, { format: 'rgb565' });
    const indexed = applyPalette(rgba, palette, 'rgb565');
    const gif = GIFEncoder();
    gif.writeFrame(indexed, w, h, { palette, delay: 50, repeat: 0 });
    gif.writeFrame(indexed, w, h, { delay: 1500 });
    gif.finish();
    const bytes = gif.bytes();
    const header = String.fromCharCode(...bytes.slice(0, 6));
    expect(header).toBe('GIF89a');
    expect(bytes[bytes.length - 1]).toBe(0x3b);
  });

  it('instantiates and finalizes an MP4 Muxer container', () => {
    const target = new ArrayBufferTarget();
    const muxer = new Muxer({
      target,
      video: { codec: 'avc', width: 1080, height: 1920, frameRate: 30 },
      fastStart: 'in-memory',
    });
    const avcC = new Uint8Array([1, 0x64, 0x00, 0x2a, 0xff, 0xe0, 0x00]);
    muxer.addVideoChunkRaw(new Uint8Array([0, 0, 0, 1, 0x65]), 'key', 0, 33_333, {
      decoderConfig: {
        codec: 'avc1.64002a',
        codedWidth: 1080,
        codedHeight: 1920,
        description: avcC,
      },
    });
    muxer.finalize();
    const view = new Uint8Array(target.buffer);
    const boxType = String.fromCharCode(view[4]!, view[5]!, view[6]!, view[7]!);
    expect(boxType).toBe('ftyp');
    expect(view.byteLength).toBeGreaterThan(128);
  });

  it('finalizes a VP9-in-MP4 Muxer cleanly with synthesized colorSpace decoderConfig (Firefox WebCodecs fix)', () => {
    const target = new ArrayBufferTarget();
    const muxer = new Muxer({
      target,
      video: { codec: 'vp9', width: 1080, height: 1080, frameRate: 30 },
      fastStart: 'in-memory',
    });
    muxer.addVideoChunkRaw(new Uint8Array([0x82, 0x49, 0x83, 0x42, 0x00]), 'key', 0, 33_333, {
      decoderConfig: {
        codec: 'vp09.00.41.08',
        codedWidth: 1080,
        codedHeight: 1080,
        colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false },
      },
    });
    muxer.finalize();
    const view = new Uint8Array(target.buffer);
    const boxType = String.fromCharCode(view[4]!, view[5]!, view[6]!, view[7]!);
    expect(boxType).toBe('ftyp');
    expect(view.byteLength).toBeGreaterThan(128);
  });
});
