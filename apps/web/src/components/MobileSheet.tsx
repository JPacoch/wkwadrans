import {
  Bike,
  ChevronUp,
  Columns2,
  Compass,
  Download,
  Footprints,
  MapPin,
  Pause,
  Play,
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
  onFitCenter: () => void;
  onOpenExport: () => void;
  onShare: () => void;
  onClearOrigin: () => void;
}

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
  onFitCenter,
  onOpenExport,
  onShare,
  onClearOrigin,
}: MobileSheetProps) {
  const dragRef = useRef<{ startY: number; startTime: number; moved: boolean } | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [isDraggingSheet, setIsDraggingSheet] = useState(false);

  const metaA = CATEGORY_MAP[catA];
  const metaB = CATEGORY_MAP[catB];
  const pct = Math.max(0, Math.min(100, (simTime / Math.max(1, maxSeconds)) * 100));
  const fillBg =
    viewMode === 'compare'
      ? `linear-gradient(in oklab 90deg, ${metaA.color} 0%, ${metaB.color} 100%)`
      : metaA.color;

  const handlePointerDown = (ev: React.PointerEvent<HTMLDivElement>) => {
    const target = ev.target as HTMLElement | null;
    if (target?.closest('[data-no-sheet-drag="true"]')) return;
    ev.currentTarget.setPointerCapture(ev.pointerId);
    dragRef.current = { startY: ev.clientY, startTime: performance.now(), moved: false };
    setIsDraggingSheet(true);
  };

  const handlePointerMove = (ev: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const raw = ev.clientY - dragRef.current.startY;
    if (Math.abs(raw) > 6) dragRef.current.moved = true;
    // Soft rubber-band resistance beyond snap stops, responsive 1:1 follow within drag range
    if ((expanded && raw < 0) || (!expanded && raw > 0)) {
      setDragOffsetY(raw * 0.16);
    } else {
      setDragOffsetY(Math.max(-140, Math.min(140, raw * 0.72)));
    }
  };

  const handlePointerEnd = (ev: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    if (ev.currentTarget.hasPointerCapture(ev.pointerId)) {
      try {
        ev.currentTarget.releasePointerCapture(ev.pointerId);
      } catch {
        // Ignore capture release errors
      }
    }
    const { startY, startTime, moved } = dragRef.current;
    const dy = ev.clientY - startY;
    const dt = Math.max(1, performance.now() - startTime);
    const velocity = dy / dt;
    dragRef.current = null;
    setIsDraggingSheet(false);
    setDragOffsetY(0);

    if (!moved) {
      haptic('tick');
      onChangeExpanded(!expanded);
      return;
    }

    if (!expanded && (dy < -32 || velocity < -0.26)) {
      haptic('tick');
      onChangeExpanded(true);
    } else if (expanded && (dy > 32 || velocity > 0.26)) {
      haptic('tick');
      onChangeExpanded(false);
    }
  };

  const pluralA = formatCountPl(liveCounts[0], metaA.plurals).split('\u00A0').slice(1).join('\u00A0');

  return (
    <section
      aria-label="Szczegóły i sterowanie zasięgiem"
      className="mobile-sheet-enter surface-sheet relative w-full rounded-t-[28px] px-4 pt-1 will-change-transform"
      style={{
        paddingBottom: 'max(14px, env(safe-area-inset-bottom))',
        transform: dragOffsetY !== 0 ? `translate3d(0, ${dragOffsetY}px, 0)` : 'translate3d(0, 0, 0)',
        transition: isDraggingSheet
          ? 'none'
          : 'transform 300ms cubic-bezier(0.22, 1, 0.36, 1)',
      }}
    >
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        className="touch-none select-none"
      >
        <div className="flex justify-center py-2">
          <button
            type="button"
            data-no-sheet-drag="true"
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
              <ChevronUp
                className={`h-3.5 w-3.5 shrink-0 text-[var(--color-text-secondary)] transition-transform duration-300 ease-[var(--ease-spring)] ${
                  expanded ? 'rotate-180' : 'rotate-0'
                }`}
                strokeWidth={2.2}
                aria-hidden="true"
              />
            </div>

            {viewMode === 'single' ? (
              metaA.index < 0 ? (
                <p className="mt-0.5 text-[0.8125rem] font-medium text-[var(--color-text-secondary)]">
                  Zasięg 15&nbsp;min · {mode === 'walk' ? 'pieszo' : 'rowerem'}
                </p>
              ) : (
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
              )
            ) : (
              <p className="mt-0.5 flex items-baseline gap-3 text-[0.8125rem] font-medium text-[var(--color-text-secondary)]">
                <span className="inline-flex items-baseline gap-1">
                  {metaA.index >= 0 && (
                    <strong
                      style={{ color: metaA.ink }}
                      className="text-[1.25rem] font-bold leading-none tabular-nums"
                    >
                      {formatNumberPl(liveCounts[0])}
                    </strong>
                  )}
                  <span className="truncate">{metaA.shortLabel}</span>
                </span>
                <span className="inline-flex items-baseline gap-1">
                  {metaB.index >= 0 && (
                    <strong
                      style={{ color: metaB.ink }}
                      className="text-[1.25rem] font-bold leading-none tabular-nums"
                    >
                      {formatNumberPl(liveCounts[1])}
                    </strong>
                  )}
                  <span className="truncate">{metaB.shortLabel}</span>
                </span>
              </p>
            )}
          </div>

          <button
            type="button"
            data-no-sheet-drag="true"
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

      {/* Smooth GPU-friendly grid accordion kept mounted so expand & collapse glide seamlessly */}
      <div
        aria-hidden={!expanded}
        inert={!expanded}
        className={`mobile-sheet-drawer ${expanded ? 'is-expanded' : ''}`}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="mobile-sheet-drawer-inner mt-3.5 space-y-3 border-t border-[var(--color-border-subtle)] pt-3.5">
            <div className="relative grid grid-cols-2 rounded-[14px] bg-[var(--color-surface-muted)] p-1">
              <span
                aria-hidden="true"
                className="surface-segment pointer-events-none absolute bottom-1 left-1 top-1 w-[calc(50%-4px)] rounded-[10px] transition-transform duration-250 ease-[var(--ease-spring)]"
                style={{ transform: mode === 'bike' ? 'translateX(100%)' : 'translateX(0%)' }}
              />
              <button
                type="button"
                aria-pressed={mode === 'walk'}
                onClick={() => {
                  haptic('select');
                  onChangeMode('walk');
                }}
                className={`relative z-10 flex min-h-[42px] items-center justify-center gap-1.5 rounded-[10px] text-[0.8125rem] font-semibold transition-colors duration-150 ${
                  mode === 'walk'
                    ? 'text-[var(--color-text-strong)]'
                    : 'text-[var(--color-text-secondary)]'
                }`}
              >
                <Footprints className="h-4 w-4 shrink-0" strokeWidth={1.85} aria-hidden="true" />
                <span>Pieszo</span>
              </button>
              <button
                type="button"
                aria-pressed={mode === 'bike'}
                onClick={() => {
                  haptic('select');
                  onChangeMode('bike');
                }}
                className={`relative z-10 flex min-h-[42px] items-center justify-center gap-1.5 rounded-[10px] text-[0.8125rem] font-semibold transition-colors duration-150 ${
                  mode === 'bike'
                    ? 'text-[var(--color-text-strong)]'
                    : 'text-[var(--color-text-secondary)]'
                }`}
              >
                <Bike className="h-4 w-4 shrink-0" strokeWidth={1.85} aria-hidden="true" />
                <span>Rower</span>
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
                  onFitCenter();
                  onChangeExpanded(false);
                }}
                className="pressable flex min-h-[44px] items-center justify-center gap-1.5 rounded-[12px] bg-[var(--color-surface-muted)] px-2 text-[0.8125rem] font-medium text-[var(--color-text-strong)]"
              >
                <Compass className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                <span>Centrum</span>
              </button>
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
        </div>
      </div>
    </section>
  );
}
