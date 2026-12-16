import {
  Bike,
  Columns2,
  Compass,
  Download,
  Footprints,
  MapPin,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Share2,
  X,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { CATEGORY_MAP } from '../config/categories';
import type { CategoryId, TravelMode, ViewMode } from '../types/geo';
import { formatClock, formatCountPl, formatNumberPl } from '../utils/format';
import { haptic } from '../utils/haptics';

interface MobileSheetProps {
  originLabel: string;
  mode: TravelMode;
  viewMode: ViewMode;
  catA: CategoryId;
  catB: CategoryId;
  liveCounts: [number, number];
  simTime: number;
  maxSeconds: number;
  isPlaying: boolean;
  disabled: boolean;
  expanded: boolean;
  onChangeExpanded: (expanded: boolean) => void;
  onChangeMode: (mode: TravelMode) => void;
  onToggleCompare: () => void;
  onTogglePlay: () => void;
  onRestart: () => void;
  onScrub: (seconds: number) => void;
  onFitCity: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onOpenExport: () => void;
  onShare: () => void;
  onClearOrigin: () => void;
}

/**
 * Native-feeling draggable bottom sheet for mobile viewports (< md).
 * Keeps the map dominant in peek mode and expands smoothly with zero bounce.
 */
export function MobileSheet({
  originLabel,
  mode,
  viewMode,
  catA,
  catB,
  liveCounts,
  simTime,
  maxSeconds,
  isPlaying,
  disabled,
  expanded,
  onChangeExpanded,
  onChangeMode,
  onToggleCompare,
  onTogglePlay,
  onRestart,
  onScrub,
  onFitCity,
  onZoomIn,
  onZoomOut,
  onOpenExport,
  onShare,
  onClearOrigin,
}: MobileSheetProps) {
  const dragRef = useRef<{ startY: number; startTime: number } | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);

  const metaA = CATEGORY_MAP[catA];
  const metaB = CATEGORY_MAP[catB];
  const pct = Math.max(0, Math.min(100, (simTime / Math.max(1, maxSeconds)) * 100));
  const fillBg =
    viewMode === 'compare'
      ? `linear-gradient(in oklab 90deg, ${metaA.color} 0%, ${metaB.color} 100%)`
      : metaA.color;

  const handlePointerDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    ev.currentTarget.setPointerCapture(ev.pointerId);
    dragRef.current = { startY: ev.clientY, startTime: performance.now() };
  };

  const handlePointerMove = (ev: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const raw = ev.clientY - dragRef.current.startY;
    // Slight resistance past the snap endpoints
    if ((expanded && raw < 0) || (!expanded && raw > 0)) {
      setDragOffsetY(raw * 0.2);
    } else {
      setDragOffsetY(Math.max(-180, Math.min(180, raw)));
    }
  };

  const handlePointerEnd = (ev: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    if (ev.currentTarget.hasPointerCapture(ev.pointerId)) {
      try {
        ev.currentTarget.releasePointerCapture(ev.pointerId);
      } catch {
        // Ignore
      }
    }
    const dy = ev.clientY - dragRef.current.startY;
    const dt = Math.max(1, performance.now() - dragRef.current.startTime);
    const velocity = dy / dt; // px/ms
    dragRef.current = null;
    setDragOffsetY(0);

    if (!expanded && (dy < -42 || velocity < -0.35)) {
      haptic('tick');
      onChangeExpanded(true);
    } else if (expanded && (dy > 42 || velocity > 0.35)) {
      haptic('tick');
      onChangeExpanded(false);
    }
  };

  const pluralA = formatCountPl(liveCounts[0], metaA.plurals).split('\u00A0').slice(1).join('\u00A0');

  return (
    <section
      aria-label="Szczegóły i sterowanie zasięgiem"
      className="surface-sheet relative w-full rounded-t-[28px] px-4 pt-1"
      style={{
        paddingBottom: 'max(14px, env(safe-area-inset-bottom))',
        transform: dragOffsetY !== 0 ? `translateY(${dragOffsetY}px)` : undefined,
        transition:
          dragOffsetY === 0 ? 'transform 320ms cubic-bezier(0.2, 0, 0, 1)' : 'none',
      }}
    >
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        className="flex touch-none justify-center py-2"
      >
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={expanded ? 'Zwiń panel szczegółów' : 'Rozwiń panel szczegółów'}
          onClick={() => {
            haptic('tick');
            onChangeExpanded(!expanded);
          }}
          className="flex h-5 w-16 items-center justify-center rounded-full"
        >
          <span className="h-1 w-10 rounded-full bg-[var(--color-border-strong)]" />
        </button>
      </div>

      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <MapPin
              className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent-text)]"
              strokeWidth={2}
              aria-hidden="true"
            />
            <p
              title={originLabel}
              className="min-w-0 truncate text-[0.875rem] font-semibold leading-snug text-[var(--color-text-strong)]"
            >
              {originLabel}
            </p>
          </div>

          {viewMode === 'single' ? (
            <p className="mt-0.5 flex items-baseline gap-1.5">
              <span
                style={{ color: metaA.ink }}
                className="text-[1.5rem] font-bold leading-[1.1] tracking-[-0.025em] tabular-nums"
              >
                {formatNumberPl(liveCounts[0])}
              </span>
              <span className="truncate text-[0.8125rem] font-medium text-[var(--color-text-secondary)]">
                {pluralA} · {mode === 'walk' ? 'pieszo' : 'rowerem'}
              </span>
            </p>
          ) : (
            <p className="mt-0.5 flex items-baseline gap-3 text-[0.8125rem] font-medium text-[var(--color-text-secondary)]">
              <span className="inline-flex items-baseline gap-1">
                <strong
                  style={{ color: metaA.ink }}
                  className="text-[1.25rem] font-bold leading-none tabular-nums"
                >
                  {formatNumberPl(liveCounts[0])}
                </strong>
                <span className="truncate">{metaA.shortLabel}</span>
              </span>
              <span className="inline-flex items-baseline gap-1">
                <strong
                  style={{ color: metaB.ink }}
                  className="text-[1.25rem] font-bold leading-none tabular-nums"
                >
                  {formatNumberPl(liveCounts[1])}
                </strong>
                <span className="truncate">{metaB.shortLabel}</span>
              </span>
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            haptic('tap');
            onClearOrigin();
          }}
          aria-label="Wyczyść punkt startowy"
          className="pressable flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--color-surface-muted)] text-[var(--color-text-body)]"
        >
          <X className="h-4.5 w-4.5" strokeWidth={1.85} aria-hidden="true" />
        </button>
      </div>

      <div className="mt-1.5 flex items-center gap-2.5">
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            haptic('tap');
            onTogglePlay();
          }}
          aria-label={isPlaying ? 'Wstrzymaj animację' : 'Odtwórz animację'}
          className="pressable relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--color-surface-inverse)] text-[var(--color-text-inverse)] disabled:opacity-40"
        >
          <Pause
            className={`icon-swap-item absolute h-4.5 w-4.5 fill-current ${
              isPlaying ? 'icon-swap-visible' : 'icon-swap-hidden'
            }`}
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <Play
            className={`icon-swap-item optical-play absolute h-4.5 w-4.5 fill-current ${
              isPlaying ? 'icon-swap-hidden' : 'icon-swap-visible'
            }`}
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </button>

        <span className="w-10 shrink-0 text-end text-[0.8125rem] font-semibold tabular-nums text-[var(--color-text-strong)]">
          {formatClock(simTime)}
        </span>

        <div className="relative flex min-w-0 flex-1 items-center">
          <div className="pointer-events-none absolute inset-x-0 h-[5px] overflow-hidden rounded-full bg-[var(--color-border-subtle)]">
            <div className="h-full rounded-full" style={{ width: `${pct}%`, background: fillBg }} />
          </div>
          <input
            type="range"
            min={0}
            max={maxSeconds}
            step={0.5}
            value={simTime}
            disabled={disabled}
            aria-label="Oś czasu animacji zasięgu"
            onChange={(e) => onScrub(Number(e.target.value))}
            className="timeline-slider relative z-10 w-full"
          />
        </div>

        <span className="w-10 shrink-0 text-[0.8125rem] tabular-nums text-[var(--color-text-secondary)]">
          {formatClock(maxSeconds)}
        </span>
      </div>

      {expanded && (
        <div className="mt-4 space-y-3 border-t border-[var(--color-border-subtle)] pt-3.5">
          <div className="grid grid-cols-2 gap-1 rounded-[14px] bg-[var(--color-surface-muted)] p-1">
            <button
              type="button"
              aria-pressed={mode === 'walk'}
              onClick={() => {
                haptic('select');
                onChangeMode('walk');
              }}
              className={`flex min-h-[42px] items-center justify-center gap-1.5 rounded-[10px] text-[0.8125rem] font-semibold transition-colors duration-150 ${
                mode === 'walk'
                  ? 'surface-segment text-[var(--color-text-strong)]'
                  : 'text-[var(--color-text-secondary)]'
              }`}
            >
              <Footprints className="h-4 w-4 shrink-0" strokeWidth={1.85} aria-hidden="true" />
              <span>Pieszo (4,8 km/h)</span>
            </button>
            <button
              type="button"
              aria-pressed={mode === 'bike'}
              onClick={() => {
                haptic('select');
                onChangeMode('bike');
              }}
              className={`flex min-h-[42px] items-center justify-center gap-1.5 rounded-[10px] text-[0.8125rem] font-semibold transition-colors duration-150 ${
                mode === 'bike'
                  ? 'surface-segment text-[var(--color-text-strong)]'
                  : 'text-[var(--color-text-secondary)]'
              }`}
            >
              <Bike className="h-4 w-4 shrink-0" strokeWidth={1.85} aria-hidden="true" />
              <span>Rower (15 km/h)</span>
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => {
                haptic('tap');
                onRestart();
              }}
              className="pressable flex min-h-[44px] items-center justify-center gap-1.5 rounded-[12px] bg-[var(--color-surface-muted)] px-2 text-[0.8125rem] font-medium text-[var(--color-text-strong)]"
            >
              <RotateCcw className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span>Od nowa</span>
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'compare'}
              onClick={() => {
                haptic('select');
                onToggleCompare();
                onChangeExpanded(false);
              }}
              className={`pressable flex min-h-[44px] items-center justify-center gap-1.5 rounded-[12px] px-2 text-[0.8125rem] font-medium ${
                viewMode === 'compare'
                  ? 'bg-[var(--color-accent-subtle)] text-[var(--color-accent-text)]'
                  : 'bg-[var(--color-surface-muted)] text-[var(--color-text-strong)]'
              }`}
            >
              <Columns2 className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span>Porównaj</span>
            </button>
            <button
              type="button"
              onClick={() => {
                haptic('tap');
                onFitCity();
                onChangeExpanded(false);
              }}
              className="pressable flex min-h-[44px] items-center justify-center gap-1.5 rounded-[12px] bg-[var(--color-surface-muted)] px-2 text-[0.8125rem] font-medium text-[var(--color-text-strong)]"
            >
              <Compass className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span>Cała mapa</span>
            </button>
          </div>

          {/* Single-pointer zoom alternative (WCAG 2.5.7) kept out of the live map canvas */}
          <div className="flex items-center justify-between gap-2 rounded-[12px] bg-[var(--color-surface-subtle)] px-3 py-1.5">
            <span className="text-[0.8125rem] font-medium text-[var(--color-text-secondary)]">
              Przybliżenie mapy
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  haptic('tick');
                  onZoomOut();
                }}
                aria-label="Oddal mapę"
                className="pressable flex h-9 w-9 items-center justify-center rounded-[10px] bg-[var(--color-surface-muted)] text-[var(--color-text-strong)]"
              >
                <Minus className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => {
                  haptic('tick');
                  onZoomIn();
                }}
                aria-label="Przybliż mapę"
                className="pressable flex h-9 w-9 items-center justify-center rounded-[10px] bg-[var(--color-surface-muted)] text-[var(--color-text-strong)]"
              >
                <Plus className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
            <button
              type="button"
              onClick={() => {
                haptic('tap');
                onOpenExport();
              }}
              className="pressable flex min-h-[48px] items-center justify-center gap-2 rounded-[14px] bg-[var(--color-accent-solid)] px-4 text-[0.9375rem] font-semibold text-[var(--color-text-inverse)]"
            >
              <Download className="h-4.5 w-4.5 shrink-0" strokeWidth={2} aria-hidden="true" />
              <span>Eksportuj MP4 / GIF</span>
            </button>
            <button
              type="button"
              onClick={() => {
                haptic('tap');
                onShare();
              }}
              aria-label="Udostępnij link"
              className="pressable flex min-h-[48px] items-center justify-center gap-1.5 rounded-[14px] border border-[var(--color-border-input)] bg-[var(--color-surface)] px-4 text-[0.875rem] font-semibold text-[var(--color-text-strong)]"
            >
              <Share2 className="h-4.5 w-4.5 shrink-0" strokeWidth={1.85} aria-hidden="true" />
              <span>Wyślij</span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
