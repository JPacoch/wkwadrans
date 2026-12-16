import { Check, ChevronDown, Film, Image, Link2, Loader2, Share2, X } from 'lucide-react';
import { memo, useCallback, useEffect, useId, useRef, useState } from 'react';
import { CATEGORIES } from '../config/categories';
import { ASPECT_RATIOS, ASPECT_RATIO_LIST } from '../config/city';
import { MAP_THEME_LIST } from '../config/theme';
import type { ExportFormat, ExportProgress } from '../engine/exporter';
import { renderFrame, StaticLayerCache, type ExportRenderState } from '../engine/renderer';
import type {
  AspectRatioId,
  CategoryId,
  DurationSeconds,
  MapStyleId,
  ViewMode,
} from '../types/geo';
import { haptic } from '../utils/haptics';

interface ExportDialogProps {
  open: boolean;
  exportState: ExportRenderState | null;
  viewMode: ViewMode;
  catA: CategoryId;
  catB: CategoryId;
  ratio: AspectRatioId;
  mapStyle: MapStyleId;
  duration: DurationSeconds;
  autoFit: boolean;
  exportProgress: ExportProgress | null;
  exportFormat: ExportFormat | null;
  linkCopied: boolean;
  canNativeShare: boolean;
  onClose: () => void;
  onChangeViewMode: (v: ViewMode) => void;
  onChangeCatA: (c: CategoryId) => void;
  onChangeCatB: (c: CategoryId) => void;
  onChangeRatio: (r: AspectRatioId) => void;
  onChangeMapStyle: (s: MapStyleId) => void;
  onChangeDuration: (d: DurationSeconds) => void;
  onChangeAutoFit: (fit: boolean) => void;
  onExport: (format: ExportFormat) => void;
  onCancelExport: () => void;
  onShareOrCopy: () => void;
}

const DURATIONS: readonly DurationSeconds[] = [6, 9, 12];

function RatioIcon({ ratio }: { ratio: AspectRatioId }) {
  if (ratio === '9:16') {
    return (
      <span
        className="inline-block h-4 w-2.5 shrink-0 rounded-[2px] border-[1.5px] border-current"
        aria-hidden="true"
      />
    );
  }
  if (ratio === '1:1') {
    return (
      <span
        className="inline-block h-3.5 w-3.5 shrink-0 rounded-[2px] border-[1.5px] border-current"
        aria-hidden="true"
      />
    );
  }
  return (
    <span
      className="inline-block h-2.5 w-4 shrink-0 rounded-[2px] border-[1.5px] border-current"
      aria-hidden="true"
    />
  );
}

export const ExportDialog = memo(function ExportDialog({
  open,
  exportState,
  viewMode,
  catA,
  catB,
  ratio,
  mapStyle,
  duration,
  autoFit,
  exportProgress,
  exportFormat,
  linkCopied,
  canNativeShare,
  onClose,
  onChangeViewMode,
  onChangeCatA,
  onChangeCatB,
  onChangeRatio,
  onChangeMapStyle,
  onChangeDuration,
  onChangeAutoFit,
  onExport,
  onCancelExport,
  onShareOrCopy,
}: ExportDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const previewBoxRef = useRef<HTMLDivElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cacheRef = useRef<StaticLayerCache | null>(null);
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({ w: 280, h: 170 });
  const [hasMoreBelow, setHasMoreBelow] = useState(false);
  const titleId = useId();
  const isExporting = exportProgress !== null;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    cacheRef.current = new StaticLayerCache();
    return () => {
      cacheRef.current?.clear();
      cacheRef.current = null;
    };
  }, []);

  const updateScrollIndicator = useCallback(() => {
    const el = scrollAreaRef.current;
    if (!el) return;
    setHasMoreBelow(el.scrollHeight - el.scrollTop - el.clientHeight > 14);
  }, []);

  useEffect(() => {
    if (!open) return;
    const box = previewBoxRef.current;
    const scrollEl = scrollAreaRef.current;

    const measure = () => {
      if (box) {
        const rect = box.getBoundingClientRect();
        const pad = 24;
        const w = Math.max(80, Math.floor(rect.width - pad));
        const h = Math.max(80, Math.floor(rect.height - pad));
        setBoxSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      }
      updateScrollIndicator();
    };

    const rafId = window.requestAnimationFrame(measure);
    const ro = new ResizeObserver(measure);
    if (box) ro.observe(box);
    if (scrollEl) ro.observe(scrollEl);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [open, viewMode, updateScrollIndicator]);

  // Fit preview canvas strictly inside the measured preview box with exact aspect ratio
  const spec = ASPECT_RATIOS[ratio];
  const aspect = spec.width / spec.height;
  let displayW = boxSize.w;
  let displayH = Math.round(displayW / aspect);
  if (displayH > boxSize.h) {
    displayH = boxSize.h;
    displayW = Math.round(displayH * aspect);
  }

  useEffect(() => {
    if (!open || !exportState || !previewCanvasRef.current || !cacheRef.current) return;
    const canvas = previewCanvasRef.current;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const maxBacking = 640;
    const scaleDown = Math.min(1, maxBacking / Math.max(1, displayW * dpr, displayH * dpr));
    const pw = Math.max(2, Math.round(displayW * dpr * scaleDown));
    const ph = Math.max(2, Math.round(displayH * dpr * scaleDown));
    canvas.width = pw;
    canvas.height = ph;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;
    renderFrame(ctx, exportState, exportState.route.maxSeconds, 1.2, cacheRef.current);
  }, [open, exportState, ratio, viewMode, catA, catB, mapStyle, autoFit, duration, displayW, displayH]);

  const handleCancelEvent = (ev: React.SyntheticEvent<HTMLDialogElement>) => {
    if (isExporting) {
      ev.preventDefault();
      onCancelExport();
    } else {
      onClose();
    }
  };

  const handleScrollToMore = () => {
    const el = scrollAreaRef.current;
    if (!el) return;
    haptic('tick');
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={handleCancelEvent}
      onClick={(ev) => {
        if (ev.target === dialogRef.current && !isExporting) {
          onClose();
        }
      }}
      className="export-dialog"
    >
      <div className="export-dialog-card surface-dialog flex max-h-[92dvh] flex-col overflow-hidden rounded-t-[28px] md:max-h-[calc(100dvh-32px)] md:rounded-[24px]">
        <div className="flex justify-center pt-2.5 md:hidden" aria-hidden="true">
          <span className="h-1 w-10 rounded-full bg-[var(--color-border-strong)]" />
        </div>

        <div className="flex items-center justify-between gap-4 border-b border-[var(--color-border-subtle)] px-5 py-3 md:px-6 md:py-4">
          <div className="min-w-0">
            <h2
              id={titleId}
              className="text-[1.125rem] font-bold leading-[1.2] tracking-[-0.02em] text-[var(--color-text-strong)] md:text-[1.1875rem]"
            >
              Eksportuj animację
            </h2>
            <p className="mt-0.5 text-[0.75rem] text-[var(--color-text-secondary)] md:text-[0.8125rem]">
              Lokalnie w przeglądarce, +&nbsp;1,5&nbsp;s zatrzymania na końcu.
            </p>
          </div>
          <button
            type="button"
            disabled={isExporting}
            onClick={() => {
              haptic('tap');
              onClose();
            }}
            aria-label="Zamknij okno eksportu"
            className="pressable flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-strong)] disabled:opacity-40"
          >
            <X className="h-4.5 w-4.5" strokeWidth={1.85} aria-hidden="true" />
          </button>
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          <div
            ref={scrollAreaRef}
            onScroll={updateScrollIndicator}
            className="scroll-contain grid flex-1 grid-cols-1 gap-4 overflow-y-auto px-5 pb-6 pt-4 md:grid-cols-[minmax(0,1fr)_minmax(0,308px)] md:gap-6 md:p-6"
          >
            <div
              ref={previewBoxRef}
              className="flex h-[184px] w-full items-center justify-center overflow-hidden rounded-[18px] bg-[var(--color-surface-muted)] p-3 md:h-[380px] md:p-4"
            >
              <canvas
                ref={previewCanvasRef}
                aria-label="Podgląd eksportowanej karty mapy"
                style={{ width: `${displayW}px`, height: `${displayH}px` }}
                className="block shrink-0 rounded-[10px] shadow-md outline outline-1 -outline-offset-1 outline-black/10"
              />
            </div>

            <div className="flex flex-col gap-4">
              <div>
                <span className="mb-1.5 block text-[0.8125rem] font-semibold text-[var(--color-text-strong)]">
                  Układ
                </span>
                <div className="relative grid grid-cols-2 rounded-[14px] bg-[var(--color-surface-muted)] p-1">
                  <span
                    aria-hidden="true"
                    className="surface-segment pointer-events-none absolute bottom-1 left-1 top-1 w-[calc(50%-4px)] rounded-[10px] transition-transform duration-250 ease-[var(--ease-spring)]"
                    style={{
                      transform: viewMode === 'compare' ? 'translateX(100%)' : 'translateX(0%)',
                    }}
                  />
                  <button
                    type="button"
                    disabled={isExporting}
                    aria-pressed={viewMode === 'single'}
                    onClick={() => {
                      haptic('tick');
                      onChangeViewMode('single');
                    }}
                    className={`relative z-10 min-h-[36px] rounded-[10px] px-2 text-[0.8125rem] font-semibold transition-colors duration-150 disabled:opacity-50 ${
                      viewMode === 'single'
                        ? 'text-[var(--color-text-strong)]'
                        : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-strong)]'
                    }`}
                  >
                    Pojedynczy
                  </button>
                  <button
                    type="button"
                    disabled={isExporting}
                    aria-pressed={viewMode === 'compare'}
                    onClick={() => {
                      haptic('tick');
                      onChangeViewMode('compare');
                    }}
                    className={`relative z-10 min-h-[36px] rounded-[10px] px-2 text-[0.8125rem] font-semibold transition-colors duration-150 disabled:opacity-50 ${
                      viewMode === 'compare'
                        ? 'text-[var(--color-text-strong)]'
                        : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-strong)]'
                    }`}
                  >
                    Porównanie (2)
                  </button>
                </div>

                <div
                  className={`mt-2.5 grid gap-2 ${
                    viewMode === 'compare' ? 'grid-cols-2' : 'grid-cols-1'
                  }`}
                >
                  <label className="block min-w-0">
                    <span className="mb-1 block text-[0.75rem] font-medium text-[var(--color-text-secondary)]">
                      {viewMode === 'compare' ? 'Panel A' : 'Kategoria'}
                    </span>
                    <select
                      disabled={isExporting}
                      value={catA}
                      onChange={(e) => {
                        haptic('tick');
                        onChangeCatA(e.target.value as CategoryId);
                      }}
                      className="min-h-[42px] w-full rounded-[12px] border border-[var(--color-border-input)] bg-[var(--color-surface)] px-2.5 py-2 text-sm text-[var(--color-text-strong)]"
                    >
                      {CATEGORIES.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.shortLabel}
                        </option>
                      ))}
                    </select>
                  </label>

                  {viewMode === 'compare' && (
                    <label className="block min-w-0">
                      <span className="mb-1 block text-[0.75rem] font-medium text-[var(--color-text-secondary)]">
                        Panel B
                      </span>
                      <select
                        disabled={isExporting}
                        value={catB}
                        onChange={(e) => {
                          haptic('tick');
                          onChangeCatB(e.target.value as CategoryId);
                        }}
                        className="min-h-[42px] w-full rounded-[12px] border border-[var(--color-border-input)] bg-[var(--color-surface)] px-2.5 py-2 text-sm text-[var(--color-text-strong)]"
                      >
                        {CATEGORIES.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.shortLabel}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              </div>

              <div>
                <span className="mb-1.5 block text-[0.8125rem] font-semibold text-[var(--color-text-strong)]">
                  Proporcje kadru
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {ASPECT_RATIO_LIST.map((item) => {
                    const active = ratio === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        disabled={isExporting}
                        aria-pressed={active}
                        onClick={() => {
                          haptic('tick');
                          onChangeRatio(item.id);
                        }}
                        className={`pressable flex min-h-[50px] flex-col items-center justify-center gap-1 rounded-[12px] border px-2 py-1.5 text-center text-[0.75rem] font-semibold disabled:opacity-50 ${
                          active
                            ? 'border-[var(--color-accent-solid)] bg-[var(--color-accent-subtle)] text-[var(--color-accent-text)]'
                            : 'border-[var(--color-border-subtle)] bg-[var(--color-surface)] text-[var(--color-text-body)] hover:bg-[var(--color-surface-subtle)]'
                        }`}
                      >
                        <RatioIcon ratio={item.id} />
                        <span className="tabular-nums">{item.shortLabel}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <span className="mb-1.5 block text-[0.8125rem] font-semibold text-[var(--color-text-strong)]">
                    Czas
                  </span>
                  <div className="grid grid-cols-3 gap-1 rounded-[12px] bg-[var(--color-surface-muted)] p-1">
                    {DURATIONS.map((d) => (
                      <button
                        key={d}
                        type="button"
                        disabled={isExporting}
                        aria-pressed={duration === d}
                        onClick={() => {
                          haptic('tick');
                          onChangeDuration(d);
                        }}
                        className={`min-h-[34px] rounded-[8px] text-[0.75rem] font-semibold tabular-nums transition-colors duration-150 disabled:opacity-50 ${
                          duration === d
                            ? 'surface-segment text-[var(--color-text-strong)]'
                            : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-strong)]'
                        }`}
                      >
                        {d}s
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <span className="mb-1.5 block text-[0.8125rem] font-semibold text-[var(--color-text-strong)]">
                    Styl mapy
                  </span>
                  <div className="grid grid-cols-3 gap-1 rounded-[12px] bg-[var(--color-surface-muted)] p-1">
                    {MAP_THEME_LIST.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        disabled={isExporting}
                        aria-pressed={mapStyle === t.id}
                        onClick={() => {
                          haptic('tick');
                          onChangeMapStyle(t.id);
                        }}
                        className={`min-h-[34px] rounded-[8px] text-[0.75rem] font-semibold transition-colors duration-150 disabled:opacity-50 ${
                          mapStyle === t.id
                            ? 'surface-segment text-[var(--color-text-strong)]'
                            : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-strong)]'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <span className="block text-[0.8125rem] font-semibold text-[var(--color-text-strong)]">
                    Dopasuj kadr do zasięgu
                  </span>
                  <span className="block text-[0.75rem] text-[var(--color-text-secondary)]">
                    {autoFit ? 'Przybliża do obszaru 15\u00A0min' : 'Stała skala do porównań'}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoFit}
                  aria-label="Dopasuj kadr do zasięgu"
                  disabled={isExporting}
                  onClick={() => {
                    haptic('tick');
                    onChangeAutoFit(!autoFit);
                  }}
                  className={`relative inline-flex h-7 w-11 shrink-0 items-center rounded-full border border-transparent transition-colors duration-150 disabled:opacity-50 ${
                    autoFit ? 'bg-[var(--color-accent-solid)]' : 'bg-[var(--color-border-strong)]'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 rounded-full bg-[var(--color-surface)] shadow-xs transition-transform duration-150 ease-out ${
                      autoFit ? 'translate-x-[20px]' : 'translate-x-[3px]'
                    }`}
                  />
                </button>
              </div>
            </div>
          </div>

          {/* Dynamic scroll-more fade + tappable cue so mobile users immediately see there are more options below */}
          <div
            aria-hidden={!hasMoreBelow}
            className={`pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-end justify-center bg-gradient-to-t from-[var(--color-surface)] via-[var(--color-surface)]/85 to-transparent pb-2 pt-8 transition-opacity duration-200 ${
              hasMoreBelow ? 'opacity-100' : 'opacity-0'
            }`}
          >
            <button
              type="button"
              tabIndex={hasMoreBelow ? 0 : -1}
              onClick={handleScrollToMore}
              className="surface-control pressable pointer-events-auto inline-flex min-h-[30px] items-center gap-1 rounded-full px-3 text-[0.75rem] font-semibold text-[var(--color-text-body)]"
            >
              <span>Więcej opcji</span>
              <ChevronDown className="h-3.5 w-3.5 shrink-0" strokeWidth={2.2} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div
          className="border-t border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-5 pt-3 md:px-6 md:py-4"
          style={{ paddingBottom: 'max(14px, env(safe-area-inset-bottom))' }}
        >
          {exportProgress ? (
            <div className="rounded-[14px] border border-[var(--color-border-subtle)] bg-[var(--color-surface-subtle)] p-3">
              <div className="mb-1.5 flex items-center justify-between text-[0.8125rem]">
                <span className="flex items-center gap-1.5 font-semibold text-[var(--color-text-strong)]">
                  <Loader2
                    className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--color-accent-solid)]"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                  Eksport {exportFormat === 'gif' ? 'GIF' : 'MP4'}
                </span>
                <span className="font-semibold tabular-nums text-[var(--color-accent-text)]">
                  {exportProgress.percent}%
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--color-border-subtle)]">
                <div
                  className="h-full rounded-full bg-[var(--color-accent-solid)] transition-[width] duration-150 ease-out"
                  style={{ width: `${exportProgress.percent}%` }}
                />
              </div>
              <div className="mt-2.5 flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-[0.75rem] text-[var(--color-text-secondary)]">
                  {exportProgress.label}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    haptic('tap');
                    onCancelExport();
                  }}
                  className="pressable min-h-[34px] shrink-0 rounded-[10px] border border-[var(--color-border-input)] bg-[var(--color-surface)] px-3 text-[0.75rem] font-semibold text-[var(--color-text-strong)] hover:bg-[var(--color-surface-hover)]"
                >
                  Anuluj
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="grid grid-cols-2 gap-2 sm:flex">
                <button
                  type="button"
                  disabled={!exportState}
                  onClick={() => {
                    haptic('select');
                    onExport('mp4');
                  }}
                  className="pressable flex min-h-[46px] items-center justify-center gap-1.5 rounded-[14px] bg-[var(--color-accent-solid)] px-5 text-sm font-semibold text-[var(--color-text-inverse)] hover:bg-[var(--color-accent-solid-hover)] disabled:opacity-40"
                >
                  <Film className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden="true" />
                  <span>Pobierz MP4</span>
                </button>
                <button
                  type="button"
                  disabled={!exportState}
                  onClick={() => {
                    haptic('tap');
                    onExport('gif');
                  }}
                  className="pressable flex min-h-[46px] items-center justify-center gap-1.5 rounded-[14px] border border-[var(--color-border-input)] bg-[var(--color-surface)] px-4 text-sm font-semibold text-[var(--color-text-strong)] hover:bg-[var(--color-surface-hover)] disabled:opacity-40"
                >
                  <Image className="h-4 w-4 shrink-0" strokeWidth={1.85} aria-hidden="true" />
                  <span>Pobierz GIF</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  haptic('tap');
                  onShareOrCopy();
                }}
                className="pressable flex min-h-[44px] items-center justify-center gap-1.5 rounded-[12px] px-3.5 text-[0.875rem] font-semibold text-[var(--color-text-body)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-strong)]"
              >
                {linkCopied ? (
                  <>
                    <Check
                      className="h-4 w-4 text-[var(--color-success-text)]"
                      strokeWidth={2.2}
                      aria-hidden="true"
                    />
                    <span className="text-[var(--color-success-text)]">Skopiowano link</span>
                  </>
                ) : canNativeShare ? (
                  <>
                    <Share2 className="h-4 w-4" strokeWidth={1.85} aria-hidden="true" />
                    <span>Udostępnij link</span>
                  </>
                ) : (
                  <>
                    <Link2 className="h-4 w-4" strokeWidth={1.85} aria-hidden="true" />
                    <span>Kopiuj link</span>
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
});
