import {
  AlertCircle,
  ArrowLeftRight,
  Bike,
  CheckCircle2,
  Columns2,
  Compass,
  Download,
  Footprints,
  Info,
  LocateFixed,
  MapPin,
  Minus,
  Plus,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CategoryChips, ComparePanelBadge } from './components/CategoryChips';
import { CitySwitcher } from './components/CitySwitcher';
import { ExportDialog } from './components/ExportDialog';
import { MapStylePicker } from './components/MapStylePicker';
import { MapViewport, type MapViewportHandle } from './components/MapViewport';
import { MobileSheet } from './components/MobileSheet';
import { PlaybackDock } from './components/PlaybackDock';
import { SearchBar } from './components/SearchBar';
import { WelcomeView } from './components/WelcomeView';
import { CATEGORIES, CATEGORY_MAP } from './config/categories';
import {
  cityPathname,
  getCityById,
  parseCityFromPathname,
} from './config/city';
import { MAP_THEMES } from './config/theme';
import { loadCityBundle, RoutingRequestError, type CityBundle } from './engine/dataLoader';
import {
  ExportAbortError,
  exportAnimation,
  triggerBlobDownload,
  type ExportFormat,
  type ExportProgress,
} from './engine/exporter';
import type { ExportRenderState } from './engine/renderer';
import { findNearestDistrict, reverseGeocode } from './services/geocoder';
import type {
  AspectRatioId,
  CategoryId,
  CityConfig,
  CityId,
  DurationSeconds,
  MapStyleId,
  RouteResult,
  TravelMode,
  ViewMode,
} from './types/geo';
import {
  formatCountPl,
  formatNumberPl,
  parseUrlState,
  serializeUrlState,
} from './utils/format';
import { haptic } from './utils/haptics';

interface ToastState {
  id: number;
  tone: 'info' | 'success' | 'error';
  message: string;
}

interface InitialParams {
  cityId: CityId;
  origin: { lon: number; lat: number } | null;
  label: string;
  needsReverseGeocode: boolean;
  mode: TravelMode;
  catA: CategoryId;
  catB: CategoryId;
  ratio: AspectRatioId;
  viewMode: ViewMode;
  duration: DurationSeconds;
  mapStyle: MapStyleId;
}

function resolveInitialParams(): InitialParams {
  const cityId =
    typeof window !== 'undefined' ? parseCityFromPathname(window.location.pathname) : 'bydgoszcz';
  const city: CityConfig = getCityById(cityId);
  const parsed = parseUrlState(typeof window !== 'undefined' ? window.location.search : '');
  const [west, south, east, north] = city.bbox;
  const hasValidCoords =
    parsed.lon !== undefined &&
    parsed.lat !== undefined &&
    parsed.lon >= west &&
    parsed.lon <= east &&
    parsed.lat >= south &&
    parsed.lat <= north;

  let origin: { lon: number; lat: number } | null = null;
  let label = '';
  let needsReverseGeocode = false;

  if (hasValidCoords && parsed.lon !== undefined && parsed.lat !== undefined) {
    origin = { lon: parsed.lon, lat: parsed.lat };
    const match = city.presets.find(
      (p) => Math.abs(p.lon - parsed.lon!) < 0.0004 && Math.abs(p.lat - parsed.lat!) < 0.0004,
    );
    if (match) {
      label = match.name;
    } else {
      label = city.name;
      needsReverseGeocode = true;
    }
  }

  return {
    cityId,
    origin,
    label,
    needsReverseGeocode,
    mode: parsed.mode ?? 'walk',
    catA: parsed.catA ?? 'transit',
    catB: parsed.catB ?? 'parks',
    ratio: parsed.ratio ?? '16:9',
    viewMode: parsed.view ?? 'single',
    duration: parsed.duration ?? 9,
    mapStyle: parsed.style ?? 'paper',
  };
}

function computeScaleBar(cssPxPerMeter: number): { widthPx: number; label: string } {
  const candidates = [50, 100, 200, 250, 500, 1000, 2000, 5000];
  const raw = 76 / Math.max(1e-5, cssPxPerMeter);
  let best = candidates[0]!;
  let bestDiff = Infinity;
  for (const c of candidates) {
    const diff = Math.abs(Math.log(c / raw));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = c;
    }
  }
  return {
    widthPx: Math.round(best * cssPxPerMeter),
    label: best >= 1000 ? `${best / 1000}\u00A0km` : `${best}\u00A0m`,
  };
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

export function App() {
  const initialRef = useRef<InitialParams | null>(null);
  if (initialRef.current === null) {
    initialRef.current = resolveInitialParams();
  }
  const initial = initialRef.current;

  const prefersReducedMotion = usePrefersReducedMotion();
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const [cityId, setCityId] = useState<CityId>(initial.cityId);
  const [citySwitchTick, setCitySwitchTick] = useState(0);
  const activeCity = getCityById(cityId);
  const quickPresets = activeCity.presets.slice(0, 4);

  const [loadedBundle, setLoadedBundle] = useState<CityBundle | null>(null);
  const bundle = loadedBundle && loadedBundle.city.id === activeCity.id ? loadedBundle : null;
  const isSwitchingCity = loadedBundle !== null && loadedBundle.city.id !== activeCity.id;
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);

  const [showWelcome, setShowWelcome] = useState<boolean>(initial.origin === null);
  const [hintDismissed, setHintDismissed] = useState<boolean>(false);

  const [origin, setOrigin] = useState<{ lon: number; lat: number } | null>(initial.origin);
  const [originLabel, setOriginLabel] = useState<string>(initial.label);
  const [mode, setMode] = useState<TravelMode>(initial.mode);
  const [viewMode, setViewMode] = useState<ViewMode>(initial.viewMode);
  const [catA, setCatA] = useState<CategoryId>(initial.catA);
  const [catB, setCatB] = useState<CategoryId>(initial.catB);
  const [mapStyle, setMapStyle] = useState<MapStyleId>(initial.mapStyle);
  const [duration, setDuration] = useState<DurationSeconds>(initial.duration);
  const [ratio, setRatio] = useState<AspectRatioId>(initial.ratio);
  const [autoFitExport, setAutoFitExport] = useState<boolean>(true);

  const [route, setRoute] = useState<RouteResult | null>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [uiSimTime, setUiSimTime] = useState<number>(0);
  const [liveCounts, setLiveCounts] = useState<[number, number]>([0, 0]);
  const [renderVersion, setRenderVersion] = useState<number>(0);
  const [cssPxPerMeter, setCssPxPerMeter] = useState<number>(0.08);
  const [mobileSheetExpanded, setMobileSheetExpanded] = useState<boolean>(false);

  const [exportOpen, setExportOpen] = useState<boolean>(false);
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [exportFormat, setExportFormat] = useState<ExportFormat | null>(null);
  const [linkCopied, setLinkCopied] = useState<boolean>(false);

  const [toast, setToast] = useState<ToastState | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState<string>('');
  const [alertAnnouncement, setAlertAnnouncement] = useState<string>('');

  const mapRef = useRef<MapViewportHandle | null>(null);
  const simTimeRef = useRef<number>(0);
  const animProgressRef = useRef<number>(0);
  const routeReqSeqRef = useRef<number>(0);
  const reverseAbortRef = useRef<AbortController | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const didInitialEnterRef = useRef<boolean>(initial.origin !== null);

  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', showWelcome ? MAP_THEMES.paper.land : MAP_THEMES[mapStyle].land);
    }
  }, [mapStyle, showWelcome]);

  const showToast = useCallback((message: string, tone: ToastState['tone'] = 'info', ms = 3200) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast({ id: Date.now(), tone, message });
    if (tone === 'error') {
      haptic('error');
      setAlertAnnouncement('');
      window.requestAnimationFrame(() => setAlertAnnouncement(message));
    } else {
      if (tone === 'success') haptic('success');
      setStatusAnnouncement('');
      window.requestAnimationFrame(() => setStatusAnnouncement(message));
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
        toastTimerRef.current = null;
      }, ms);
    }
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(null);
  }, []);

  useEffect(() => {
    document.title = `w kwadrans - ${activeCity.name} w 15 minut`;
  }, [activeCity.name]);

  const initialModeRef = useRef<TravelMode>(initial.mode);
  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    loadCityBundle(activeCity, initialModeRef.current)
      .then((loaded) => {
        if (!cancelled) {
          setLoadedBundle(loaded);
          setRenderVersion((v) => v + 1);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(
          err instanceof Error
            ? err.message
            : `Nie udało się pobrać danych ${activeCity.genitive}. Odśwież stronę i spróbuj ponownie.`,
        );
      });
    return () => {
      cancelled = true;
    };
  }, [activeCity, loadAttempt]);

  const handleSelectCity = useCallback(
    (nextCityId: CityId, pushHistory = true) => {
      if (nextCityId === cityId) return;
      routeReqSeqRef.current += 1;
      reverseAbortRef.current?.abort();
      exportAbortRef.current?.abort();
      dismissToast();
      setIsPlaying(false);
      setOrigin(null);
      setOriginLabel('');
      setRoute(null);
      simTimeRef.current = 0;
      animProgressRef.current = 0;
      setUiSimTime(0);
      setLiveCounts([0, 0]);
      setMobileSheetExpanded(false);
      setHintDismissed(false);
      setExportOpen(false);
      didInitialEnterRef.current = false;
      initialModeRef.current = mode;
      setCitySwitchTick((t) => t + 1);
      setCityId(nextCityId);
      if (pushHistory && typeof window !== 'undefined') {
        const nextPath = cityPathname(nextCityId);
        if (window.location.pathname !== nextPath) {
          window.history.pushState(null, '', nextPath);
        }
      }
    },
    [cityId, dismissToast, mode],
  );

  useEffect(() => {
    const onPopState = () => {
      const nextCity = parseCityFromPathname(window.location.pathname);
      if (nextCity !== cityId) {
        handleSelectCity(nextCity, false);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [cityId, handleSelectCity]);

  useEffect(() => {
    return () => {
      reverseAbortRef.current?.abort();
      exportAbortRef.current?.abort();
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  const startRouteAnimation = useCallback(
    (nextRoute: RouteResult) => {
      if (prefersReducedMotion) {
        simTimeRef.current = nextRoute.maxSeconds;
        animProgressRef.current = 1.2;
        setUiSimTime(nextRoute.maxSeconds);
        setIsPlaying(false);
        setRenderVersion((v) => v + 1);
      } else {
        simTimeRef.current = 0;
        animProgressRef.current = 0;
        setUiSimTime(0);
        setLiveCounts([0, 0]);
        setRenderVersion((v) => v + 1);
        setIsPlaying(true);
      }
    },
    [prefersReducedMotion],
  );

  const runReverseGeocode = useCallback((lon: number, lat: number, activeBundle: CityBundle) => {
    reverseAbortRef.current?.abort();
    const controller = new AbortController();
    reverseAbortRef.current = controller;
    const fallback = findNearestDistrict(
      lon,
      lat,
      activeBundle.data.basemap.districts,
      activeBundle.city.name,
    );
    setOriginLabel(fallback);

    reverseGeocode(
      lon,
      lat,
      activeBundle.data.basemap.districts,
      activeBundle.city.name,
      controller.signal,
    )
      .then((resolved) => {
        if (!controller.signal.aborted) setOriginLabel(resolved);
      })
      .catch(() => {
        // Fallback district is already shown
      });
  }, []);

  const didInitRef = useRef(false);
  useEffect(() => {
    if (!bundle || didInitRef.current) return;
    didInitRef.current = true;
    if (!initial.origin) return;

    const reqId = ++routeReqSeqRef.current;
    bundle.router
      .compute(initial.origin.lon, initial.origin.lat, initial.mode, bundle.city.maxSeconds)
      .then((res) => {
        if (reqId !== routeReqSeqRef.current) return;
        setRoute(res);
        setShowWelcome(false);
        if (initial.needsReverseGeocode) {
          runReverseGeocode(initial.origin!.lon, initial.origin!.lat, bundle);
        }
        mapRef.current?.flyToRoute(res);
        startRouteAnimation(res);
      })
      .catch((err) => {
        if (reqId !== routeReqSeqRef.current) return;
        setOrigin(null);
        setOriginLabel('');
        showToast(
          err instanceof Error ? err.message : `Wybierz punkt bliżej sieci ulic ${bundle.city.locative}.`,
          'error',
        );
      });
  }, [bundle, initial, runReverseGeocode, showToast, startRouteAnimation]);

  useEffect(() => {
    const query = serializeUrlState({
      origin,
      mode,
      catA,
      catB,
      ratio,
      viewMode,
      duration,
      mapStyle,
    });
    const basePath = cityPathname(cityId);
    const nextUrl = `${basePath}${query}`;
    if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
      window.history.replaceState(null, '', nextUrl);
    }
  }, [cityId, origin, mode, catA, catB, ratio, viewMode, duration, mapStyle]);

  const computeAndCommit = useCallback(
    (
      nextLon: number,
      nextLat: number,
      nextMode: TravelMode,
      opts: { explicitLabel?: string; reverseLookup?: boolean; keepSheetState?: boolean },
    ) => {
      if (!bundle) return;
      const reqId = ++routeReqSeqRef.current;
      bundle.router
        .compute(nextLon, nextLat, nextMode, bundle.city.maxSeconds)
        .then((res) => {
          if (reqId !== routeReqSeqRef.current) return;
          dismissToast();
          haptic('select');
          setShowWelcome(false);
          setHintDismissed(true);
          if (!opts.keepSheetState) {
            setMobileSheetExpanded(false);
          }
          setOrigin({ lon: nextLon, lat: nextLat });
          setMode(nextMode);
          setRoute(res);
          if (opts.explicitLabel !== undefined) {
            reverseAbortRef.current?.abort();
            setOriginLabel(opts.explicitLabel);
          } else if (opts.reverseLookup) {
            runReverseGeocode(nextLon, nextLat, bundle);
          }
          mapRef.current?.flyToRoute(res);
          startRouteAnimation(res);
        })
        .catch((err) => {
          if (reqId !== routeReqSeqRef.current) return;
          if (err instanceof RoutingRequestError) {
            showToast(`${err.message}.`, 'error');
          } else {
            showToast('Nie udało się wyznaczyć trasy z tego punktu. Wybierz inną ulicę.', 'error');
          }
        });
    },
    [bundle, dismissToast, runReverseGeocode, showToast, startRouteAnimation],
  );

  const handleSelectLocation = useCallback(
    (lon: number, lat: number, label: string) => {
      computeAndCommit(lon, lat, mode, { explicitLabel: label });
    },
    [computeAndCommit, mode],
  );

  const handlePickOrigin = useCallback(
    (lon: number, lat: number) => {
      computeAndCommit(lon, lat, mode, { reverseLookup: true });
    },
    [computeAndCommit, mode],
  );

  const handleChangeMode = useCallback(
    (nextMode: TravelMode) => {
      if (nextMode === mode) return;
      initialModeRef.current = nextMode;
      if (origin) {
        computeAndCommit(origin.lon, origin.lat, nextMode, { keepSheetState: true });
      } else {
        setMode(nextMode);
        if (bundle && !bundle.data.renderGraphs[nextMode]) {
          void bundle.router
            .ensureMode(nextMode)
            .then(() => setRenderVersion((v) => v + 1))
            .catch(() => {
              // Error will be surfaced if user computes a route
            });
        }
      }
    },
    [bundle, mode, origin, computeAndCommit],
  );

  const handleClearOrigin = useCallback(() => {
    routeReqSeqRef.current += 1;
    reverseAbortRef.current?.abort();
    setIsPlaying(false);
    setOrigin(null);
    setOriginLabel('');
    setRoute(null);
    simTimeRef.current = 0;
    animProgressRef.current = 0;
    setUiSimTime(0);
    setLiveCounts([0, 0]);
    setMobileSheetExpanded(false);
    setHintDismissed(false);
    setExportOpen(false);
    mapRef.current?.flyToCity();
  }, []);

  const handleTogglePlay = useCallback(() => {
    if (!route || exportProgress !== null) return;
    setIsPlaying((prev) => {
      if (prev) return false;
      if (simTimeRef.current >= route.maxSeconds - 0.5) {
        simTimeRef.current = 0;
        animProgressRef.current = 0;
        setUiSimTime(0);
        setLiveCounts([0, 0]);
        setRenderVersion((v) => v + 1);
      }
      return true;
    });
  }, [route, exportProgress]);

  const handleRestart = useCallback(() => {
    if (!route || exportProgress !== null) return;
    simTimeRef.current = 0;
    animProgressRef.current = 0;
    setUiSimTime(0);
    setLiveCounts([0, 0]);
    setRenderVersion((v) => v + 1);
    setIsPlaying(true);
  }, [route, exportProgress]);

  const handleScrub = useCallback(
    (seconds: number) => {
      if (!route || exportProgress !== null) return;
      const clamped = Math.max(0, Math.min(route.maxSeconds, seconds));
      setIsPlaying(false);
      simTimeRef.current = clamped;
      animProgressRef.current = clamped / Math.max(1, route.maxSeconds);
      setUiSimTime(clamped);
      setRenderVersion((v) => v + 1);
    },
    [route, exportProgress],
  );

  const handlePlaybackStep = useCallback((simTime: number, counts: number[], finished: boolean) => {
    setUiSimTime((prev) =>
      finished || simTime === 0 || Math.abs(prev - simTime) >= 0.8 ? simTime : prev,
    );
    const c0 = counts[0] ?? 0;
    const c1 = counts[1] ?? 0;
    setLiveCounts((prev) => (prev[0] === c0 && prev[1] === c1 ? prev : [c0, c1]));
    if (finished) setIsPlaying(false);
  }, []);

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (
        ev.code !== 'Space' ||
        ev.repeat ||
        ev.metaKey ||
        ev.ctrlKey ||
        ev.altKey ||
        exportOpen ||
        showWelcome
      ) {
        return;
      }
      const target = ev.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          tag === 'BUTTON' ||
          target.isContentEditable ||
          target.getAttribute('role') === 'switch'
        ) {
          return;
        }
      }
      if (!route) return;
      ev.preventDefault();
      handleTogglePlay();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleTogglePlay, route, exportOpen, showWelcome]);

  const categoryTotals = useMemo<number[]>(() => {
    if (!route) return [];
    const totals = new Array<number>(CATEGORIES.length).fill(0);
    for (let i = 0; i < route.poiHitCount; i++) {
      const c = route.poiCategory[i]!;
      if (c < totals.length) totals[c]! += 1;
    }
    return totals;
  }, [route]);

  const exportState = useMemo<ExportRenderState | null>(() => {
    if (!bundle || !route) return null;
    return {
      appTitle: bundle.city.appTitle,
      cityName: bundle.city.name,
      data: bundle.data,
      route,
      mode: route.mode,
      viewMode,
      catA,
      catB,
      ratio,
      mapStyle,
      autoFit: autoFitExport,
      durationSeconds: duration,
      originLabel: originLabel || bundle.city.name,
    };
  }, [bundle, route, viewMode, catA, catB, ratio, mapStyle, autoFitExport, duration, originLabel]);

  const handleExport = useCallback(
    async (format: ExportFormat) => {
      if (!bundle || !exportState || exportProgress !== null) return;
      setIsPlaying(false);
      setExportFormat(format);
      const controller = new AbortController();
      exportAbortRef.current = controller;

      try {
        const result = await exportAnimation({
          appSlug: bundle.city.appSlug,
          citySlug: bundle.city.slug,
          format,
          state: exportState,
          signal: controller.signal,
          onProgress: (p) => setExportProgress(p),
        });
        triggerBlobDownload(result.blob, result.filename);
        if (result.notice) {
          showToast(result.notice, 'info', 5500);
        } else {
          showToast(`Zapisano plik ${result.filename}`, 'success', 3800);
        }
      } catch (err) {
        if (err instanceof ExportAbortError) {
          showToast('Anulowano eksport.', 'info', 2400);
        } else {
          showToast(
            err instanceof Error
              ? err.message
              : 'Nie udało się wyeksportować animacji. Spróbuj ponownie.',
            'error',
          );
        }
      } finally {
        exportAbortRef.current = null;
        setExportProgress(null);
        setExportFormat(null);
      }
    },
    [bundle, exportState, exportProgress, showToast],
  );

  const buildShareUrl = useCallback(() => {
    const query = serializeUrlState({
      origin,
      mode,
      catA,
      catB,
      ratio,
      viewMode,
      duration,
      mapStyle,
    });
    return `${window.location.origin}${cityPathname(cityId)}${query}`;
  }, [cityId, origin, mode, catA, catB, ratio, viewMode, duration, mapStyle]);

  const handleCopyLink = useCallback(async () => {
    const url = buildShareUrl();
    try {
      await navigator.clipboard.writeText(url);
      setLinkCopied(true);
      showToast('Skopiowano link', 'success', 2400);
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setLinkCopied(false), 2400);
    } catch {
      showToast('Nie udało się skopiować linku. Skopiuj adres z paska przeglądarki.', 'error');
    }
  }, [buildShareUrl, showToast]);

  const handleShareOrCopy = useCallback(async () => {
    if (canNativeShare) {
      const url = buildShareUrl();
      try {
        await navigator.share({
          title: originLabel
            ? `w kwadrans - ${originLabel} (${activeCity.name})`
            : `w kwadrans - ${activeCity.name}`,
          text: originLabel
            ? `Zobacz, dokąd dotrzesz w 15 minut od: ${originLabel} (${activeCity.name})`
            : `Mapa dostępności 15-minutowej ${activeCity.genitive}`,
          url,
        });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        // Fall through to clipboard copy
      }
    }
    await handleCopyLink();
  }, [canNativeShare, buildShareUrl, originLabel, activeCity, handleCopyLink]);

  const scaleBar = useMemo(() => computeScaleBar(cssPxPerMeter), [cssPxPerMeter]);
  const metaA = CATEGORY_MAP[catA];
  const metaB = CATEGORY_MAP[catB];
  const isReady = bundle !== null;

  return (
    <main className="relative h-dvh w-full overflow-hidden bg-[var(--color-canvas)]">
      {!showWelcome && (
        <h1 className="sr-only">
          w kwadrans - mapa dostępności 15-minutowej {activeCity.genitive}
        </h1>
      )}

      <MapViewport
        ref={mapRef}
        city={activeCity}
        dataCity={loadedBundle?.city ?? null}
        data={loadedBundle?.data ?? null}
        projection={loadedBundle?.projection ?? null}
        isSwitchingCity={isSwitchingCity}
        route={route}
        mode={mode}
        viewMode={viewMode}
        catA={catA}
        catB={catB}
        mapStyle={mapStyle}
        durationSeconds={duration}
        simTimeRef={simTimeRef}
        animProgressRef={animProgressRef}
        isPlaying={isPlaying}
        isExporting={exportProgress !== null}
        prefersReducedMotion={prefersReducedMotion}
        loadError={loadError}
        renderVersion={renderVersion}
        onRetryLoad={() => setLoadAttempt((n) => n + 1)}
        onPlaybackStep={handlePlaybackStep}
        onPickOrigin={handlePickOrigin}
        onScaleChange={setCssPxPerMeter}
      />

      {!loadError && (
        <WelcomeView
          isOpen={showWelcome}
          city={activeCity}
          streets={bundle?.data.streets ?? []}
          districts={bundle?.data.basemap.districts ?? []}
          mode={mode}
          isReady={isReady}
          onChangeCity={handleSelectCity}
          onChangeMode={handleChangeMode}
          onExploreMap={() => {
            setShowWelcome(false);
            if (!didInitialEnterRef.current && !route) {
              didInitialEnterRef.current = true;
              mapRef.current?.zoomBy(1.06);
            }
          }}
          onSelectLocation={handleSelectLocation}
        />
      )}

      <div
        data-visible={showWelcome ? 'false' : 'true'}
        inert={showWelcome}
        className="map-chrome-layer pointer-events-none absolute inset-x-0 top-0 z-[35] flex flex-col gap-1.5 md:gap-2"
        style={{
          paddingTop: 'max(10px, env(safe-area-inset-top))',
          paddingLeft: 'max(12px, env(safe-area-inset-left))',
          paddingRight: 'max(12px, env(safe-area-inset-right))',
        }}
      >
        <div className="flex flex-col gap-1.5 lg:flex-row lg:items-center lg:justify-between lg:gap-2">
          <div className="pointer-events-auto flex min-w-0 flex-1 flex-col gap-1.5 lg:flex-row lg:items-center lg:gap-2">
            <div className="flex min-w-0 items-center gap-2 lg:w-[412px] lg:shrink-0">
              <div className="min-w-0 flex-1">
                <SearchBar
                  city={activeCity}
                  streets={bundle?.data.streets ?? []}
                  districts={bundle?.data.basemap.districts ?? []}
                  disabled={!isReady}
                  mobileTrailing={
                    <MapStylePicker variant="inline" value={mapStyle} onChange={setMapStyle} />
                  }
                  onChangeCity={handleSelectCity}
                  onSelectLocation={handleSelectLocation}
                  onOpenWelcome={() => setShowWelcome(true)}
                />
              </div>

              <div className="hidden shrink-0 md:block lg:hidden">
                <CitySwitcher city={activeCity} onChange={handleSelectCity} variant="compact" />
              </div>

              <button
                type="button"
                disabled={!isReady}
                aria-pressed={viewMode === 'compare'}
                aria-label={viewMode === 'compare' ? 'Wyłącz tryb porównania' : 'Porównaj dwie kategorie'}
                onClick={() => {
                  haptic('select');
                  setViewMode((v) => (v === 'single' ? 'compare' : 'single'));
                }}
                className={`pressable hidden h-[50px] w-[50px] shrink-0 items-center justify-center rounded-[18px] disabled:opacity-40 md:flex lg:hidden ${
                  viewMode === 'compare'
                    ? 'border border-[var(--color-accent-solid)] bg-[var(--color-accent-subtle)] text-[var(--color-accent-text)] shadow-xs'
                    : 'surface-floating text-[var(--color-text-strong)]'
                }`}
              >
                <Columns2 className="h-4.5 w-4.5" strokeWidth={1.85} aria-hidden="true" />
              </button>
            </div>

            {viewMode === 'single' ? (
              <div key="single-chips" className="animate-mode-swap min-w-0 flex-1">
                <CategoryChips
                  activeCategory={catA}
                  totals={categoryTotals}
                  hasRoute={route !== null}
                  onSelect={setCatA}
                />
              </div>
            ) : (
              <div
                key="compare-badges"
                className="animate-mode-swap flex min-w-0 flex-wrap items-center gap-1.5 py-0.5"
              >
                <ComparePanelBadge
                  panelLabel="A"
                  value={catA}
                  liveCount={liveCounts[0]}
                  hasRoute={route !== null}
                  onChange={setCatA}
                />
                <button
                  type="button"
                  onClick={() => {
                    haptic('tick');
                    setCatA(catB);
                    setCatB(catA);
                  }}
                  aria-label="Zamień porównywane kategorie"
                  title="Zamień kategorie"
                  className="surface-control pressable flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-text-strong)]"
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" strokeWidth={1.85} aria-hidden="true" />
                </button>
                <ComparePanelBadge
                  panelLabel="B"
                  value={catB}
                  liveCount={liveCounts[1]}
                  hasRoute={route !== null}
                  onChange={setCatB}
                />
                <button
                  type="button"
                  onClick={() => {
                    haptic('tap');
                    setViewMode('single');
                  }}
                  aria-label="Zamknij tryb porównania"
                  className="surface-control pressable flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--color-text-secondary)] md:hidden"
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.85} aria-hidden="true" />
                </button>
              </div>
            )}
          </div>

            <div className="pointer-events-auto hidden shrink-0 items-center gap-2 lg:flex">
              <CitySwitcher city={activeCity} onChange={handleSelectCity} variant="compact" />
              <button
                type="button"
                disabled={!isReady}
                aria-pressed={viewMode === 'compare'}
                onClick={() => {
                  haptic('select');
                  setViewMode((v) => (v === 'single' ? 'compare' : 'single'));
                }}
                className={`pressable flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-[14px] px-3.5 text-[0.8125rem] font-semibold disabled:opacity-40 ${
                  viewMode === 'compare'
                    ? 'border border-[var(--color-accent-solid)] bg-[var(--color-accent-subtle)] text-[var(--color-accent-text)] shadow-xs'
                    : 'surface-floating text-[var(--color-text-strong)] hover:bg-[var(--color-surface-subtle)]'
                }`}
              >
                <Columns2 className="h-4 w-4 shrink-0" strokeWidth={1.85} aria-hidden="true" />
                <span>Porównaj</span>
              </button>

              {route && (
                <button
                  type="button"
                  onClick={() => {
                    haptic('tap');
                    setIsPlaying(false);
                    setExportOpen(true);
                  }}
                  className="pressable flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-[14px] bg-[var(--color-accent-solid)] px-4 text-[0.8125rem] font-semibold text-[var(--color-text-inverse)] shadow-sm hover:bg-[var(--color-accent-solid-hover)]"
                >
                  <Download className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden="true" />
                  <span>Eksportuj</span>
                </button>
              )}
            </div>
          </div>

          {route && (
            <section
              aria-label="Podsumowanie zasięgu"
              className="surface-floating pointer-events-auto hidden w-full max-w-[344px] rounded-[18px] p-3.5 md:block"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <MapPin
                    className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent-text)]"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                  <p
                    title={originLabel}
                    className="min-w-0 truncate text-sm font-semibold leading-snug text-[var(--color-text-strong)]"
                  >
                    {originLabel || activeCity.name}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    haptic('tap');
                    handleClearOrigin();
                  }}
                  aria-label="Wyczyść punkt startowy"
                  title="Wyczyść punkt"
                  className="pressable -me-1 -mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-strong)]"
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.85} aria-hidden="true" />
                </button>
              </div>

              {viewMode === 'single' ? (
                metaA.index < 0 ? (
                  <p className="mt-2 text-sm font-medium text-[var(--color-text-secondary)]">
                    Zasięg 15&nbsp;min · {mode === 'walk' ? 'pieszo' : 'rowerem'}
                  </p>
                ) : (
                  <div className="mt-2 flex items-baseline gap-2">
                    <span
                      style={{ color: metaA.ink }}
                      className="text-[2rem] font-bold leading-[1.05] tracking-[-0.03em] tabular-nums"
                    >
                      {formatNumberPl(liveCounts[0])}
                    </span>
                    <span className="min-w-0 truncate text-sm font-medium text-[var(--color-text-body)]">
                      {formatCountPl(liveCounts[0], metaA.plurals).split('\u00A0').slice(1).join('\u00A0')}
                    </span>
                  </div>
                )
              ) : (
                <div className="mt-2 grid grid-cols-2 gap-3">
                  <div className="min-w-0">
                    {metaA.index >= 0 && (
                      <span
                        style={{ color: metaA.ink }}
                        className="block text-[1.625rem] font-bold leading-[1.05] tracking-[-0.025em] tabular-nums"
                      >
                        {formatNumberPl(liveCounts[0])}
                      </span>
                    )}
                    <span className="block truncate text-[0.75rem] font-medium text-[var(--color-text-secondary)]">
                      {metaA.shortLabel}
                    </span>
                  </div>
                  <div className="min-w-0">
                    {metaB.index >= 0 && (
                      <span
                        style={{ color: metaB.ink }}
                        className="block text-[1.625rem] font-bold leading-[1.05] tracking-[-0.025em] tabular-nums"
                      >
                        {formatNumberPl(liveCounts[1])}
                      </span>
                    )}
                    <span className="block truncate text-[0.75rem] font-medium text-[var(--color-text-secondary)]">
                      {metaB.shortLabel}
                    </span>
                  </div>
                </div>
              )}

              <div className="mt-3 grid grid-cols-2 gap-1 rounded-[12px] bg-[var(--color-surface-muted)] p-1">
                <button
                  type="button"
                  aria-pressed={mode === 'walk'}
                  onClick={() => {
                    haptic('select');
                    handleChangeMode('walk');
                  }}
                  className={`flex min-h-[34px] items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] px-2 text-[0.75rem] font-semibold transition-colors duration-150 ${
                    mode === 'walk'
                      ? 'surface-segment text-[var(--color-text-strong)]'
                      : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-strong)]'
                  }`}
                >
                  <Footprints className="h-3.5 w-3.5 shrink-0" strokeWidth={1.85} aria-hidden="true" />
                  <span>Pieszo</span>
                </button>
                <button
                  type="button"
                  aria-pressed={mode === 'bike'}
                  onClick={() => {
                    haptic('select');
                    handleChangeMode('bike');
                  }}
                  className={`flex min-h-[34px] items-center justify-center gap-1.5 whitespace-nowrap rounded-[8px] px-2 text-[0.75rem] font-semibold transition-colors duration-150 ${
                    mode === 'bike'
                      ? 'surface-segment text-[var(--color-text-strong)]'
                      : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-strong)]'
                  }`}
                >
                  <Bike className="h-3.5 w-3.5 shrink-0" strokeWidth={1.85} aria-hidden="true" />
                  <span>Rower</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  haptic('tap');
                  setIsPlaying(false);
                  setExportOpen(true);
                }}
                className="pressable mt-2.5 flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-[10px] bg-[var(--color-accent-solid)] px-3 text-[0.8125rem] font-semibold text-[var(--color-text-inverse)] hover:bg-[var(--color-accent-solid-hover)] lg:hidden"
              >
                <Download className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
                <span>Eksportuj animację</span>
              </button>
            </section>
          )}
      </div>

      {!showWelcome && viewMode === 'compare' && (
        <div className="animate-mode-swap pointer-events-none absolute inset-0 z-10">
          <span
            className="surface-control absolute hidden items-center gap-1.5 rounded-full px-3 py-1 text-[0.75rem] font-semibold md:inline-flex"
            style={{
              ...(route
                ? { bottom: 'max(84px, calc(76px + env(safe-area-inset-bottom)))' }
                : { top: 'max(76px, calc(64px + env(safe-area-inset-top)))' }),
              left: 'max(16px, env(safe-area-inset-left))',
              color: metaA.ink,
            }}
          >
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: metaA.color }} aria-hidden="true" />
            {metaA.shortLabel}
          </span>
          <span
            className="surface-control absolute hidden items-center gap-1.5 rounded-full px-3 py-1 text-[0.75rem] font-semibold md:inline-flex"
            style={{
              ...(route
                ? { bottom: 'max(84px, calc(76px + env(safe-area-inset-bottom)))' }
                : { top: 'max(76px, calc(64px + env(safe-area-inset-top)))' }),
              left: 'calc(50% + 16px)',
              color: metaB.ink,
            }}
          >
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: metaB.color }} aria-hidden="true" />
            {metaB.shortLabel}
          </span>
          <span
            className="surface-control absolute inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[0.6875rem] font-semibold md:hidden"
            style={{
              bottom: 'calc(50% + 8px)',
              left: 'max(10px, env(safe-area-inset-left))',
              color: metaA.ink,
            }}
          >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: metaA.color }} aria-hidden="true" />
            {metaA.shortLabel}
          </span>
          <span
            className="surface-control absolute inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[0.6875rem] font-semibold md:hidden"
            style={{
              top: 'calc(50% + 8px)',
              left: 'max(10px, env(safe-area-inset-left))',
              color: metaB.ink,
            }}
          >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: metaB.color }} aria-hidden="true" />
            {metaB.shortLabel}
          </span>
        </div>
      )}

      {isReady && !route && !hintDismissed && (
        <aside
          aria-label="Podpowiedź wyboru punktu"
          data-visible={showWelcome ? 'false' : 'true'}
          inert={showWelcome}
          className="map-chrome-layer from-bottom surface-floating pointer-events-auto absolute z-20 max-w-[min(calc(100%-76px),360px)] rounded-full px-3.5 py-2 md:rounded-[20px] md:p-3.5"
          style={{
            bottom: 'max(16px, env(safe-area-inset-bottom))',
            left: 'max(12px, env(safe-area-inset-left))',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <p className="truncate text-[0.8125rem] font-semibold leading-snug text-[var(--color-text-strong)] md:text-[0.875rem]">
              Kliknij mapę, aby sprawdzić zasięg
            </p>
            <button
              type="button"
              onClick={() => {
                haptic('tap');
                setHintDismissed(true);
              }}
              aria-label="Ukryj podpowiedź"
              className="pressable -me-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] md:h-8 md:w-8"
            >
              <X className="h-3.5 w-3.5" strokeWidth={1.85} aria-hidden="true" />
            </button>
          </div>
          <div className="mt-2 hidden flex-wrap gap-1.5 md:flex">
            {quickPresets.map((preset, idx) => (
              <button
                key={`${activeCity.id}-${preset.id}`}
                type="button"
                onClick={() => handleSelectLocation(preset.lon, preset.lat, preset.name)}
                style={citySwitchTick > 0 ? { animationDelay: `${idx * 26}ms` } : undefined}
                className={`pressable min-h-[34px] rounded-full border border-[var(--color-border-subtle)] bg-[var(--color-surface-subtle)] px-3 text-[0.8125rem] font-medium text-[var(--color-text-strong)] hover:bg-[var(--color-surface-hover)] ${
                  citySwitchTick > 0 ? 'animate-city-chip' : ''
                }`}
              >
                {preset.shortLabel}
              </button>
            ))}
          </div>
        </aside>
      )}

      {route && (
        <div
          data-visible={showWelcome ? 'false' : 'true'}
          inert={showWelcome}
          className="map-chrome-layer from-bottom pointer-events-none absolute inset-x-0 bottom-0 z-20 hidden justify-center md:flex"
          style={{
            paddingBottom: 'max(16px, env(safe-area-inset-bottom))',
            paddingLeft: 'max(16px, env(safe-area-inset-left))',
            paddingRight: 'max(72px, calc(64px + env(safe-area-inset-right)))',
          }}
        >
          <div className="pointer-events-auto flex w-full justify-center">
            <PlaybackDock
              simTime={uiSimTime}
              maxSeconds={route.maxSeconds}
              isPlaying={isPlaying}
              disabled={exportProgress !== null}
              catA={catA}
              catB={catB}
              viewMode={viewMode}
              linkCopied={linkCopied}
              onTogglePlay={handleTogglePlay}
              onRestart={handleRestart}
              onScrub={handleScrub}
              onCopyLink={handleCopyLink}
            />
          </div>
        </div>
      )}

      {route && (
        <div
          data-visible={showWelcome ? 'false' : 'true'}
          inert={showWelcome}
          className="map-chrome-layer from-bottom fixed inset-x-0 bottom-0 z-30 md:hidden"
        >
          <MobileSheet
          originLabel={originLabel || activeCity.name}
          mode={mode}
          viewMode={viewMode}
          catA={catA}
          catB={catB}
          liveCounts={liveCounts}
          simTime={uiSimTime}
          maxSeconds={route.maxSeconds}
          isPlaying={isPlaying}
          disabled={exportProgress !== null}
          expanded={mobileSheetExpanded}
          onChangeExpanded={setMobileSheetExpanded}
          onChangeMode={handleChangeMode}
          onToggleCompare={() => setViewMode((v) => (v === 'single' ? 'compare' : 'single'))}
          onTogglePlay={handleTogglePlay}
          onRestart={handleRestart}
          onScrub={handleScrub}
          onFitCenter={() => mapRef.current?.flyToCity()}
          onOpenExport={() => {
            setIsPlaying(false);
            setExportOpen(true);
          }}
          onShare={handleShareOrCopy}
          onClearOrigin={handleClearOrigin}
        />
        </div>
      )}

      <div
        data-visible={showWelcome ? 'false' : 'true'}
        inert={showWelcome}
        className={`map-chrome-layer from-bottom map-controls-corner pointer-events-none absolute z-20 flex-col items-end gap-2 ${
          route ? 'has-mobile-sheet' : ''
        } ${route && mobileSheetExpanded ? 'hidden md:flex' : 'flex'}`}
      >
        <button
          type="button"
          disabled={!isReady}
          onClick={() => {
            haptic('tap');
            if (route) mapRef.current?.flyToRoute(route);
            else mapRef.current?.flyToCity();
          }}
          aria-label={route ? 'Dopasuj widok do zasięgu' : `Wróć do centrum ${activeCity.genitive}`}
          className="surface-floating pressable pointer-events-auto flex h-11 w-11 items-center justify-center rounded-full text-[var(--color-text-strong)] disabled:opacity-40 md:hidden"
        >
          {route ? (
            <LocateFixed className="h-4.5 w-4.5" strokeWidth={1.9} aria-hidden="true" />
          ) : (
            <Compass className="h-4.5 w-4.5" strokeWidth={1.9} aria-hidden="true" />
          )}
        </button>

        <div className="pointer-events-auto hidden flex-col items-end gap-2 md:flex">
          <MapStylePicker value={mapStyle} onChange={setMapStyle} />

          <div className="surface-floating flex flex-col overflow-hidden rounded-[14px] p-1">
            <button
              type="button"
              disabled={!isReady}
              onClick={() => {
                haptic('tick');
                mapRef.current?.zoomBy(1.5);
              }}
              aria-label="Przybliż mapę"
              title="Przybliż (+)"
              className="pressable flex h-9 w-9 items-center justify-center rounded-[10px] text-[var(--color-text-strong)] hover:bg-[var(--color-surface-hover)] disabled:opacity-40"
            >
              <Plus className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
            </button>
            <span className="mx-1.5 h-px bg-[var(--color-border-subtle)]" aria-hidden="true" />
            <button
              type="button"
              disabled={!isReady}
              onClick={() => {
                haptic('tick');
                mapRef.current?.zoomBy(1 / 1.5);
              }}
              aria-label="Oddal mapę"
              title="Oddal (−)"
              className="pressable flex h-9 w-9 items-center justify-center rounded-[10px] text-[var(--color-text-strong)] hover:bg-[var(--color-surface-hover)] disabled:opacity-40"
            >
              <Minus className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
            </button>
            {route && (
              <>
                <span className="mx-1.5 h-px bg-[var(--color-border-subtle)]" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => {
                    haptic('tap');
                    mapRef.current?.flyToRoute(route);
                  }}
                  aria-label="Dopasuj widok do zasięgu 15 minut"
                  title="Dopasuj do zasięgu"
                  className="pressable flex h-9 w-9 items-center justify-center rounded-[10px] text-[var(--color-text-strong)] hover:bg-[var(--color-surface-hover)]"
                >
                  <LocateFixed className="h-4 w-4" strokeWidth={1.85} aria-hidden="true" />
                </button>
              </>
            )}
            <span className="mx-1.5 h-px bg-[var(--color-border-subtle)]" aria-hidden="true" />
            <button
              type="button"
              disabled={!isReady}
              onClick={() => {
                haptic('tap');
                mapRef.current?.flyToCity();
              }}
              aria-label={`Pokaż całe miasto ${activeCity.name}`}
              title={`${activeCity.name} (0)`}
              className="pressable flex h-9 w-9 items-center justify-center rounded-[10px] text-[var(--color-text-strong)] hover:bg-[var(--color-surface-hover)] disabled:opacity-40"
            >
              <Compass className="h-4 w-4" strokeWidth={1.85} aria-hidden="true" />
            </button>
          </div>

          <div className="flex items-center gap-2 rounded-full bg-[var(--color-surface)]/88 px-2.5 py-1 text-[0.75rem] text-[var(--color-text-secondary)] shadow-xs backdrop-blur-xs">
            <div className="flex items-center gap-1.5">
              <span className="font-medium tabular-nums">{scaleBar.label}</span>
              <span
                className="inline-block h-1.5 border-x-[1.5px] border-b-[1.5px] border-[var(--color-text-secondary)]"
                style={{ width: Math.max(24, Math.min(110, scaleBar.widthPx)) }}
                aria-hidden="true"
              />
            </div>
            <span aria-hidden="true">·</span>
            <span>© OpenStreetMap</span>
            {route && (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">
                  {route.computeMs < 1 ? '<1' : Math.round(route.computeMs)}&nbsp;ms
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      <ExportDialog
        open={exportOpen}
        exportState={exportState}
        viewMode={viewMode}
        catA={catA}
        catB={catB}
        ratio={ratio}
        mapStyle={mapStyle}
        duration={duration}
        autoFit={autoFitExport}
        exportProgress={exportProgress}
        exportFormat={exportFormat}
        linkCopied={linkCopied}
        canNativeShare={canNativeShare}
        onClose={() => setExportOpen(false)}
        onChangeViewMode={setViewMode}
        onChangeCatA={setCatA}
        onChangeCatB={setCatB}
        onChangeRatio={setRatio}
        onChangeMapStyle={setMapStyle}
        onChangeDuration={setDuration}
        onChangeAutoFit={setAutoFitExport}
        onExport={handleExport}
        onCancelExport={() => exportAbortRef.current?.abort()}
        onShareOrCopy={handleShareOrCopy}
      />

      {toast && (
        <div
          key={toast.id}
          className={`surface-floating animate-popover fixed left-1/2 z-50 flex max-w-[min(calc(100%-24px),440px)] -translate-x-1/2 items-center gap-2 rounded-full py-2 pe-2.5 ps-3.5 text-[0.8125rem] font-medium ${
            toast.tone === 'error'
              ? 'bg-[var(--color-danger-bg)] text-[var(--color-danger-text)]'
              : toast.tone === 'success'
                ? 'bg-[var(--color-success-bg)] text-[var(--color-success-text)]'
                : 'text-[var(--color-text-strong)]'
          }`}
          style={{ top: 'max(72px, calc(60px + env(safe-area-inset-top)))' }}
        >
          {toast.tone === 'error' ? (
            <AlertCircle className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden="true" />
          ) : toast.tone === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden="true" />
          ) : (
            <Info className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1">{toast.message}</span>
          <button
            type="button"
            onClick={dismissToast}
            aria-label="Zamknij komunikat"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full hover:bg-[var(--color-surface-hover)]"
          >
            <X className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      )}

      <div role="status" aria-live="polite" className="sr-only">
        {statusAnnouncement}
      </div>
      <div role="alert" aria-live="assertive" className="sr-only">
        {alertAnnouncement}
      </div>
    </main>
  );
}

export default App;
