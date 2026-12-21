import { AlertCircle, Loader2 } from 'lucide-react';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import {
  clampCamera,
  computeCityOverviewCamera,
  computeRouteFocusCamera,
  zoomCameraAt,
  type CityProjection,
  type MobileFocusMetric,
} from '../engine/projection';
import {
  computeInteractiveLayout,
  hitTestLayout,
  renderInteractiveFrame,
  StaticLayerCache,
  type RenderLayout,
} from '../engine/renderer';
import type {
  CategoryId,
  CityConfig,
  DurationSeconds,
  LoadedCityData,
  MapCamera,
  MapStyleId,
  RouteResult,
  TravelMode,
  ViewMode,
} from '../types/geo';

export interface MapViewportHandle {
  flyToCity: (instant?: boolean) => void;
  flyToRoute: (route: RouteResult, instant?: boolean) => void;
  zoomBy: (factor: number) => void;
  redraw: () => void;
}

interface MapViewportProps {
  city: CityConfig;
  dataCity: CityConfig | null;
  data: LoadedCityData | null;
  projection: CityProjection | null;
  isSwitchingCity?: boolean;
  route: RouteResult | null;
  mode: TravelMode;
  viewMode: ViewMode;
  catA: CategoryId;
  catB: CategoryId;
  mapStyle: MapStyleId;
  durationSeconds: DurationSeconds;
  simTimeRef: React.MutableRefObject<number>;
  animProgressRef: React.MutableRefObject<number>;
  isPlaying: boolean;
  isExporting: boolean;
  prefersReducedMotion: boolean;
  loadError: string | null;
  renderVersion: number;
  onRetryLoad: () => void;
  onPlaybackStep: (simTime: number, counts: number[], finished: boolean) => void;
  onPickOrigin: (lon: number, lat: number) => void;
  onScaleChange: (cssPxPerMeter: number) => void;
}

interface CameraTween {
  fromX: number;
  fromY: number;
  fromLogS: number;
  toX: number;
  toY: number;
  toLogS: number;
  startTs: number;
  durationMs: number;
}

const END_SETTLE_SECONDS = 0.65;
const DRAG_THRESHOLD_PX = 6;

export const MapViewport = forwardRef<MapViewportHandle, MapViewportProps>(function MapViewport(
  {
    city,
    dataCity,
    data,
    projection,
    isSwitchingCity = false,
    route,
    mode,
    viewMode,
    catA,
    catB,
    mapStyle,
    durationSeconds,
    simTimeRef,
    animProgressRef,
    isPlaying,
    isExporting,
    prefersReducedMotion,
    loadError,
    renderVersion,
    onRetryLoad,
    onPlaybackStep,
    onPickOrigin,
    onScaleChange,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cacheRef = useRef<StaticLayerCache | null>(null);
  const layoutRef = useRef<RenderLayout | null>(null);
  const cameraRef = useRef<MapCamera | null>(null);
  const tweenRef = useRef<CameraTween | null>(null);
  const dprRef = useRef<number>(1);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 1200, height: 800 });
  const hoverWorldRef = useRef<{ x: number; y: number } | null>(null);
  const interactingRef = useRef<boolean>(false);
  const settleTimerRef = useRef<number | null>(null);
  const tweenRafRef = useRef<number>(0);
  const splitProgressRef = useRef<number>(viewMode === 'compare' ? 1 : 0);
  const splitRafRef = useRef<number>(0);
  const lastReportedScaleRef = useRef<number>(0);

  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragStartRef = useRef<{ x: number; y: number; camX: number; camY: number; moved: boolean } | null>(
    null,
  );
  const pinchStartRef = useRef<{
    dist: number;
    midX: number;
    midY: number;
    cam: MapCamera;
    panelIdx: number;
  } | null>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [sizeTick, setSizeTick] = useState(0);

  const propsRef = useRef({
    city,
    dataCity,
    data,
    projection,
    isSwitchingCity,
    route,
    mode,
    viewMode,
    catA,
    catB,
    mapStyle,
    durationSeconds,
    isPlaying,
    isExporting,
    prefersReducedMotion,
    onPlaybackStep,
    onPickOrigin,
    onScaleChange,
  });
  propsRef.current = {
    city,
    dataCity,
    data,
    projection,
    isSwitchingCity,
    route,
    mode,
    viewMode,
    catA,
    catB,
    mapStyle,
    durationSeconds,
    isPlaying,
    isExporting,
    prefersReducedMotion,
    onPlaybackStep,
    onPickOrigin,
    onScaleChange,
  };

  const getPrimaryPanelSize = useCallback(() => {
    const { width, height } = sizeRef.current;
    const vm = propsRef.current.viewMode;
    if (vm === 'single') return { pw: width, ph: height };
    if (width >= height * 0.85) return { pw: Math.max(1, Math.floor(width / 2)), ph: height };
    return { pw: width, ph: Math.max(1, Math.floor(height / 2)) };
  }, []);

  const drawNow = useCallback(() => {
    const canvas = canvasRef.current;
    const cache = cacheRef.current;
    const p = propsRef.current;
    if (!canvas || !cache || !p.data) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    const { width, height } = sizeRef.current;
    const dpr = dprRef.current;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    const { pw, ph } = getPrimaryPanelSize();
    if (!cameraRef.current) {
      cameraRef.current = computeCityOverviewCamera(pw, ph, p.data.basemap.bboxMetric, dpr);
    }

    const cam = cameraRef.current;
    const { layout, counts } = renderInteractiveFrame(
      ctx,
      {
        data: p.data,
        route: p.route,
        mode: p.mode,
        viewMode: p.viewMode,
        catA: p.catA,
        catB: p.catB,
        mapStyle: p.mapStyle,
        camera: cam,
        dpr,
        durationSeconds: p.durationSeconds,
        isInteracting: interactingRef.current,
        splitProgress: splitProgressRef.current,
        hoverWorld: isDragging ? null : hoverWorldRef.current,
      },
      simTimeRef.current,
      animProgressRef.current,
      cache,
    );
    layoutRef.current = layout;

    const cssScale = cam.scale / Math.max(0.5, dpr);
    if (Math.abs(cssScale - lastReportedScaleRef.current) / Math.max(1e-5, cssScale) > 0.04) {
      lastReportedScaleRef.current = cssScale;
      p.onScaleChange(cssScale);
    }

    if (!p.isPlaying && p.route) {
      // Keep live counts synchronized when switching categories or scrubbing while paused
      p.onPlaybackStep(simTimeRef.current, counts, false);
    }
  }, [animProgressRef, getPrimaryPanelSize, isDragging, simTimeRef]);

  const scheduleSettle = useCallback(
    (delayMs = 110) => {
      interactingRef.current = true;
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
      }
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null;
        if (!tweenRef.current && pointersRef.current.size === 0) {
          interactingRef.current = false;
          drawNow();
        }
      }, delayMs);
    },
    [drawNow],
  );

  const cancelTween = useCallback(() => {
    tweenRef.current = null;
    if (tweenRafRef.current) {
      window.cancelAnimationFrame(tweenRafRef.current);
      tweenRafRef.current = 0;
    }
  }, []);

  const startTween = useCallback(
    (target: MapCamera, durationMs = 520) => {
      const p = propsRef.current;
      const current = cameraRef.current;
      if (!current || p.prefersReducedMotion || durationMs <= 0) {
        cancelTween();
        cameraRef.current = target;
        interactingRef.current = false;
        drawNow();
        return;
      }

      cancelTween();
      tweenRef.current = {
        fromX: current.centerX,
        fromY: current.centerY,
        fromLogS: Math.log(current.scale),
        toX: target.centerX,
        toY: target.centerY,
        toLogS: Math.log(target.scale),
        startTs: performance.now(),
        durationMs,
      };
      interactingRef.current = true;

      const step = (now: number) => {
        const tw = tweenRef.current;
        if (!tw) return;
        const u = Math.min(1, (now - tw.startTs) / tw.durationMs);
        // Smooth spring-like ease-out with zero bounce
        const eased = 1 - Math.pow(1 - u, 3.6);
        cameraRef.current = {
          centerX: tw.fromX + (tw.toX - tw.fromX) * eased,
          centerY: tw.fromY + (tw.toY - tw.fromY) * eased,
          scale: Math.exp(tw.fromLogS + (tw.toLogS - tw.fromLogS) * eased),
        };
        if (u >= 1) {
          tweenRef.current = null;
          tweenRafRef.current = 0;
          interactingRef.current = false;
          drawNow();
        } else {
          drawNow();
          tweenRafRef.current = window.requestAnimationFrame(step);
        }
      };
      tweenRafRef.current = window.requestAnimationFrame(step);
    },
    [cancelTween, drawNow],
  );

  const lastCityIdRef = useRef<string | null>(dataCity?.id ?? null);
  const getMobileFocus = useCallback((): MobileFocusMetric | undefined => {
    const p = propsRef.current;
    const focusCity = p.dataCity ?? p.city;
    if (!p.projection) return undefined;
    return {
      x: p.projection.lonToX(focusCity.mobileFocus.lon),
      y: p.projection.latToY(focusCity.mobileFocus.lat),
      spanMeters: focusCity.mobileFocus.spanMeters,
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      flyToCity(instant = false) {
        const p = propsRef.current;
        if (!p.data) return;
        const { pw, ph } = getPrimaryPanelSize();
        const target = computeCityOverviewCamera(
          pw,
          ph,
          p.data.basemap.bboxMetric,
          dprRef.current,
          getMobileFocus(),
        );
        startTween(target, instant ? 0 : 480);
      },
      flyToRoute(nextRoute: RouteResult, instant = false) {
        const p = propsRef.current;
        if (!p.data) return;
        const { pw, ph } = getPrimaryPanelSize();
        const target = computeRouteFocusCamera(
          pw,
          ph,
          nextRoute.bbox,
          nextRoute.mode,
          p.data.basemap.bboxMetric,
          dprRef.current,
        );
        startTween(target, instant ? 0 : 560);
      },
      zoomBy(factor: number) {
        const p = propsRef.current;
        if (!p.data || !cameraRef.current) return;
        const { pw, ph } = getPrimaryPanelSize();
        const layout = computeInteractiveLayout(
          sizeRef.current.width,
          sizeRef.current.height,
          p.viewMode,
          p.catA,
          p.catB,
          cameraRef.current,
        );
        const panel = layout.panels[0]!.rect;
        const target = zoomCameraAt(
          cameraRef.current,
          factor,
          panel.x + pw * 0.5,
          panel.y + ph * 0.5,
          panel,
          p.data.basemap.bboxMetric,
          dprRef.current,
        );
        startTween(target, 240);
      },
      redraw() {
        drawNow();
      },
    }),
    [drawNow, getPrimaryPanelSize, startTween],
  );

  useEffect(() => {
    cacheRef.current = new StaticLayerCache();
    return () => {
      cancelTween();
      if (splitRafRef.current) window.cancelAnimationFrame(splitRafRef.current);
      if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
      cacheRef.current?.clear();
      cacheRef.current = null;
    };
  }, [cancelTween]);

  useEffect(() => {
    let active = true;
    if ('fonts' in document) {
      document.fonts.ready.then(() => {
        if (active) drawNow();
      });
    }
    return () => {
      active = false;
    };
  }, [drawNow]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, rect.width < 768 ? 1.75 : 2);
      const nextW = Math.max(2, Math.round(rect.width * dpr));
      const nextH = Math.max(2, Math.round(rect.height * dpr));
      const prevDpr = dprRef.current;
      dprRef.current = dpr;
      sizeRef.current = { width: nextW, height: nextH };
      if (cameraRef.current && prevDpr !== dpr && prevDpr > 0) {
        cameraRef.current = {
          ...cameraRef.current,
          scale: cameraRef.current.scale * (dpr / prevDpr),
        };
      }
      setSizeTick((n) => n + 1);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Smoothly animate split-screen divider (0 <-> 1) when toggling Compare mode
  useEffect(() => {
    const target = viewMode === 'compare' ? 1 : 0;
    const from = splitProgressRef.current;
    if (Math.abs(from - target) < 0.001) return;

    if (splitRafRef.current) {
      window.cancelAnimationFrame(splitRafRef.current);
      splitRafRef.current = 0;
    }

    if (prefersReducedMotion) {
      splitProgressRef.current = target;
      drawNow();
      return;
    }

    const startTs = performance.now();
    const durationMs = target === 1 ? 360 : 280;
    interactingRef.current = true;

    const step = (now: number) => {
      const u = Math.min(1, (now - startTs) / durationMs);
      const eased = 1 - Math.pow(1 - u, 3.6);
      splitProgressRef.current = from + (target - from) * eased;
      if (u >= 1) {
        splitProgressRef.current = target;
        splitRafRef.current = 0;
        interactingRef.current = false;
        drawNow();
      } else {
        drawNow();
        splitRafRef.current = window.requestAnimationFrame(step);
      }
    };
    splitRafRef.current = window.requestAnimationFrame(step);

    return () => {
      if (splitRafRef.current) {
        window.cancelAnimationFrame(splitRafRef.current);
        splitRafRef.current = 0;
      }
    };
  }, [viewMode, prefersReducedMotion, drawNow]);

  useEffect(() => {
    if (!data || !dataCity) {
      cameraRef.current = null;
      lastCityIdRef.current = null;
      return;
    }
    const { pw, ph } = getPrimaryPanelSize();
    const prevCityId = lastCityIdRef.current;
    const cityChanged = prevCityId !== dataCity.id;
    lastCityIdRef.current = dataCity.id;
    if (cameraRef.current && !cityChanged) {
      cameraRef.current = clampCamera(cameraRef.current, pw, ph, data.basemap.bboxMetric, dprRef.current);
      drawNow();
    } else {
      cancelTween();
      cacheRef.current?.clear();
      const target = computeCityOverviewCamera(
        pw,
        ph,
        data.basemap.bboxMetric,
        dprRef.current,
        getMobileFocus(),
      );
      if (prevCityId !== null && cityChanged && !prefersReducedMotion) {
        // Gentle arrival glide + soft opacity reveal when switching cities (works for both cached & network loads)
        interactingRef.current = true;
        cameraRef.current = {
          ...target,
          scale: target.scale * 0.93,
        };
        drawNow();
        startTween(target, 380);
        canvasRef.current?.animate(
          [{ opacity: 0.5 }, { opacity: 1 }],
          { duration: 300, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
        );
      } else {
        cameraRef.current = target;
        drawNow();
      }
    }
  }, [dataCity, data, route, mode, viewMode, catA, catB, mapStyle, sizeTick, renderVersion, prefersReducedMotion, cancelTween, drawNow, getMobileFocus, getPrimaryPanelSize, startTween]);

  // Native non-passive wheel listener for smooth cursor-anchored zooming
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const onWheel = (ev: WheelEvent) => {
      const p = propsRef.current;
      if (!p.data || !cameraRef.current || p.isExporting) return;
      ev.preventDefault();
      cancelTween();

      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const cx = (ev.clientX - rect.left) * (canvas.width / rect.width);
      const cy = (ev.clientY - rect.top) * (canvas.height / rect.height);

      const layout =
        layoutRef.current ??
        computeInteractiveLayout(canvas.width, canvas.height, p.viewMode, p.catA, p.catB, cameraRef.current);
      const hit = hitTestLayout(layout, cx, cy);
      const panel = layout.panels[hit?.panelIndex ?? 0]!.rect;

      const delta = ev.deltaMode === 1 ? ev.deltaY * 18 : ev.deltaMode === 2 ? ev.deltaY * 320 : ev.deltaY;
      const sensitivity = ev.ctrlKey ? 0.01 : 0.0022;
      const factor = Math.exp(-delta * sensitivity);

      cameraRef.current = zoomCameraAt(
        cameraRef.current,
        factor,
        cx,
        cy,
        panel,
        p.data.basemap.bboxMetric,
        dprRef.current,
      );
      scheduleSettle(110);
      drawNow();
    };

    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [cancelTween, drawNow, scheduleSettle]);

  useEffect(() => {
    if (!isPlaying || isExporting || !route || !data) return;
    let rafId = 0;
    let lastTs = performance.now();
    let lastReport = 0;
    const maxSec = route.maxSeconds;
    const endProgress = 1 + END_SETTLE_SECONDS / durationSeconds;

    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;

      const nextProgress = animProgressRef.current + dt / durationSeconds;
      const finished = nextProgress >= endProgress;
      animProgressRef.current = finished ? endProgress : nextProgress;
      simTimeRef.current = finished ? maxSec : Math.min(maxSec, nextProgress * maxSec);

      const canvas = canvasRef.current;
      const cache = cacheRef.current;
      const cam = cameraRef.current;
      const p = propsRef.current;
      if (canvas && cache && cam && p.data && p.route) {
        const ctx = canvas.getContext('2d', { alpha: false });
        if (ctx) {
          const { layout, counts } = renderInteractiveFrame(
            ctx,
            {
              data: p.data,
              route: p.route,
              mode: p.mode,
              viewMode: p.viewMode,
              catA: p.catA,
              catB: p.catB,
              mapStyle: p.mapStyle,
              camera: cam,
              dpr: dprRef.current,
              durationSeconds: p.durationSeconds,
              isInteracting: interactingRef.current,
              splitProgress: splitProgressRef.current,
              hoverWorld: isDragging ? null : hoverWorldRef.current,
            },
            simTimeRef.current,
            animProgressRef.current,
            cache,
          );
          layoutRef.current = layout;

          if (finished || now - lastReport >= 42) {
            lastReport = now;
            p.onPlaybackStep(simTimeRef.current, counts, finished);
          }
        }
      }

      if (!finished) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, isExporting, route, data, durationSeconds, animProgressRef, simTimeRef, isDragging]);

  const toCanvasPt = (clientX: number, clientY: number): [number, number] | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return [
      (clientX - rect.left) * (canvas.width / rect.width),
      (clientY - rect.top) * (canvas.height / rect.height),
    ];
  };

  const handlePointerDown = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    if (ev.button !== 0 || isExporting || !data || !cameraRef.current) return;
    ev.currentTarget.setPointerCapture(ev.pointerId);
    cancelTween();

    const pt = toCanvasPt(ev.clientX, ev.clientY);
    if (!pt) return;
    pointersRef.current.set(ev.pointerId, { x: pt[0], y: pt[1] });

    if (pointersRef.current.size === 1) {
      dragStartRef.current = {
        x: pt[0],
        y: pt[1],
        camX: cameraRef.current.centerX,
        camY: cameraRef.current.centerY,
        moved: false,
      };
      pinchStartRef.current = null;
    } else if (pointersRef.current.size === 2) {
      const pts = Array.from(pointersRef.current.values());
      const a = pts[0]!;
      const b = pts[1]!;
      const midX = (a.x + b.x) * 0.5;
      const midY = (a.y + b.y) * 0.5;
      const dist = Math.max(10, Math.hypot(b.x - a.x, b.y - a.y));
      const hit = layoutRef.current ? hitTestLayout(layoutRef.current, midX, midY) : null;
      pinchStartRef.current = {
        dist,
        midX,
        midY,
        cam: { ...cameraRef.current },
        panelIdx: hit?.panelIndex ?? 0,
      };
      dragStartRef.current = null;
      setIsDragging(true);
    }
  };

  const handlePointerMove = (ev: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = toCanvasPt(ev.clientX, ev.clientY);
    if (!pt || !data || !cameraRef.current) return;

    if (pointersRef.current.has(ev.pointerId)) {
      pointersRef.current.set(ev.pointerId, { x: pt[0], y: pt[1] });
    }

    if (pointersRef.current.size === 2 && pinchStartRef.current) {
      const pts = Array.from(pointersRef.current.values());
      const a = pts[0]!;
      const b = pts[1]!;
      const midX = (a.x + b.x) * 0.5;
      const midY = (a.y + b.y) * 0.5;
      const dist = Math.max(10, Math.hypot(b.x - a.x, b.y - a.y));
      const ps = pinchStartRef.current;
      const factor = dist / ps.dist;
      const layout =
        layoutRef.current ??
        computeInteractiveLayout(sizeRef.current.width, sizeRef.current.height, viewMode, catA, catB, ps.cam);
      const panel = layout.panels[ps.panelIdx]?.rect ?? layout.panels[0]!.rect;

      const zoomed = zoomCameraAt(ps.cam, factor, ps.midX, ps.midY, panel, data.basemap.bboxMetric, dprRef.current);
      const panDx = (midX - ps.midX) / zoomed.scale;
      const panDy = (midY - ps.midY) / zoomed.scale;
      cameraRef.current = clampCamera(
        { centerX: zoomed.centerX - panDx, centerY: zoomed.centerY + panDy, scale: zoomed.scale },
        panel.width,
        panel.height,
        data.basemap.bboxMetric,
        dprRef.current,
      );
      scheduleSettle(110);
      drawNow();
      return;
    }

    if (dragStartRef.current) {
      const ds = dragStartRef.current;
      const dxPx = pt[0] - ds.x;
      const dyPx = pt[1] - ds.y;
      if (!ds.moved && Math.hypot(dxPx, dyPx) >= DRAG_THRESHOLD_PX * dprRef.current) {
        ds.moved = true;
        setIsDragging(true);
      }
      if (ds.moved) {
        const { pw, ph } = getPrimaryPanelSize();
        const sc = cameraRef.current.scale;
        cameraRef.current = clampCamera(
          {
            centerX: ds.camX - dxPx / sc,
            centerY: ds.camY + dyPx / sc,
            scale: sc,
          },
          pw,
          ph,
          data.basemap.bboxMetric,
          dprRef.current,
        );
        interactingRef.current = true;
        drawNow();
      }
      return;
    }

    if (ev.pointerType !== 'touch' && layoutRef.current) {
      const hit = hitTestLayout(layoutRef.current, pt[0], pt[1]);
      hoverWorldRef.current = hit ? { x: hit.worldX, y: hit.worldY } : null;
      if (!isPlaying) {
        drawNow();
      }
    }
  };

  const endPointer = (ev: React.PointerEvent<HTMLCanvasElement>, commitClick: boolean) => {
    if (ev.currentTarget.hasPointerCapture(ev.pointerId)) {
      try {
        ev.currentTarget.releasePointerCapture(ev.pointerId);
      } catch {
        // Ignore
      }
    }
    const wasDragging = dragStartRef.current?.moved === true || pinchStartRef.current !== null;
    const pt = toCanvasPt(ev.clientX, ev.clientY);

    if (commitClick && !wasDragging && dragStartRef.current && pt && layoutRef.current && projection && !isExporting) {
      const hit = hitTestLayout(layoutRef.current, pt[0], pt[1]);
      if (hit) {
        const [lon, lat] = projection.xyToLonLat(hit.worldX, hit.worldY);
        onPickOrigin(lon, lat);
      }
    }

    pointersRef.current.delete(ev.pointerId);
    if (pointersRef.current.size < 2) {
      pinchStartRef.current = null;
    }
    if (pointersRef.current.size === 0) {
      dragStartRef.current = null;
      setIsDragging(false);
      if (interactingRef.current && !tweenRef.current) {
        if (settleTimerRef.current !== null) {
          window.clearTimeout(settleTimerRef.current);
          settleTimerRef.current = null;
        }
        interactingRef.current = false;
        drawNow();
      }
    }
  };

  const handleKeyDown = (ev: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (!data || !cameraRef.current || isExporting) return;
    const { pw, ph } = getPrimaryPanelSize();
    const cam = cameraRef.current;
    const stepX = (pw * 0.14) / cam.scale;
    const stepY = (ph * 0.14) / cam.scale;
    let handled = true;

    if (ev.key === 'ArrowLeft') {
      cameraRef.current = clampCamera({ ...cam, centerX: cam.centerX - stepX }, pw, ph, data.basemap.bboxMetric, dprRef.current);
    } else if (ev.key === 'ArrowRight') {
      cameraRef.current = clampCamera({ ...cam, centerX: cam.centerX + stepX }, pw, ph, data.basemap.bboxMetric, dprRef.current);
    } else if (ev.key === 'ArrowUp') {
      cameraRef.current = clampCamera({ ...cam, centerY: cam.centerY + stepY }, pw, ph, data.basemap.bboxMetric, dprRef.current);
    } else if (ev.key === 'ArrowDown') {
      cameraRef.current = clampCamera({ ...cam, centerY: cam.centerY - stepY }, pw, ph, data.basemap.bboxMetric, dprRef.current);
    } else if (ev.key === '+' || ev.key === '=') {
      const layout = layoutRef.current ?? computeInteractiveLayout(sizeRef.current.width, sizeRef.current.height, viewMode, catA, catB, cam);
      const panel = layout.panels[0]!.rect;
      startTween(zoomCameraAt(cam, 1.45, panel.x + pw * 0.5, panel.y + ph * 0.5, panel, data.basemap.bboxMetric, dprRef.current), 200);
      ev.preventDefault();
      return;
    } else if (ev.key === '-' || ev.key === '_') {
      const layout = layoutRef.current ?? computeInteractiveLayout(sizeRef.current.width, sizeRef.current.height, viewMode, catA, catB, cam);
      const panel = layout.panels[0]!.rect;
      startTween(zoomCameraAt(cam, 1 / 1.45, panel.x + pw * 0.5, panel.y + ph * 0.5, panel, data.basemap.bboxMetric, dprRef.current), 200);
      ev.preventDefault();
      return;
    } else if (ev.key === '0') {
      startTween(
        computeCityOverviewCamera(pw, ph, data.basemap.bboxMetric, dprRef.current, getMobileFocus()),
        360,
      );
      ev.preventDefault();
      return;
    } else {
      handled = false;
    }

    if (handled) {
      ev.preventDefault();
      cancelTween();
      scheduleSettle(100);
      drawNow();
    }
  };

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden bg-[var(--color-canvas)]">
      <canvas
        ref={canvasRef}
        tabIndex={0}
        role="application"
        data-switching={isSwitchingCity ? 'true' : 'false'}
        aria-label={`Interaktywna mapa ${city.genitive}. Kliknij, aby wybrać punkt startowy, przeciągnij lub użyj strzałek, aby przesuwać, a kółka myszy albo klawiszy plus i minus, aby przybliżać.`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => endPointer(e, true)}
        onPointerCancel={(e) => endPointer(e, false)}
        onPointerLeave={() => {
          if (hoverWorldRef.current) {
            hoverWorldRef.current = null;
            if (!isPlaying) drawNow();
          }
        }}
        onKeyDown={handleKeyDown}
        className={`map-canvas-transition block h-full w-full select-none touch-none ${
          isDragging ? 'cursor-grabbing' : data && !isSwitchingCity ? 'cursor-grab' : 'cursor-wait'
        }`}
      />

      {isSwitchingCity && !loadError && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="surface-floating animate-delayed-pill flex items-center gap-2.5 rounded-full px-4 py-2.5">
            <Loader2
              className="h-4 w-4 shrink-0 animate-spin text-[var(--color-accent-solid)]"
              strokeWidth={2}
              aria-hidden="true"
            />
            <span className="text-sm font-semibold text-[var(--color-text-strong)]">
              {city.name}…
            </span>
          </div>
        </div>
      )}

      {!data && !loadError && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[var(--color-canvas)]/80 backdrop-blur-xs">
          <div className="surface-floating flex items-center gap-3 rounded-2xl px-5 py-3.5">
            <Loader2
              className="h-4.5 w-4.5 shrink-0 animate-spin text-[var(--color-accent-solid)]"
              strokeWidth={2}
              aria-hidden="true"
            />
            <div>
              <p className="text-sm font-semibold leading-snug text-[var(--color-text-strong)]">
                Ładowanie mapy {city.genitive}…
              </p>
              <p className="text-[0.8125rem] leading-snug text-[var(--color-text-secondary)]">
                Sieć ulic, rzeki i punkty z OpenStreetMap
              </p>
            </div>
          </div>
        </div>
      )}

      {loadError && (
        <div className="absolute inset-0 flex items-center justify-center bg-[var(--color-canvas)]/90 p-4">
          <div className="surface-dialog max-w-md rounded-2xl p-6 text-start">
            <div className="mb-3 flex items-center gap-2.5 text-[var(--color-danger-text)]">
              <AlertCircle className="h-5 w-5 shrink-0" strokeWidth={2} aria-hidden="true" />
              <h2 className="text-base font-semibold leading-snug">Nie udało się wczytać mapy</h2>
            </div>
            <p className="text-sm leading-relaxed text-[var(--color-text-body)] [text-wrap:pretty]">
              {loadError}
            </p>
            <button
              type="button"
              onClick={onRetryLoad}
              className="pressable mt-4 rounded-xl bg-[var(--color-accent-solid)] px-4 py-2 text-sm font-semibold text-[var(--color-text-inverse)] hover:bg-[var(--color-accent-solid-hover)]"
            >
              Spróbuj ponownie
            </button>
          </div>
        </div>
      )}
    </div>
  );
});
