import { Check, Film, Image, Link2, Loader2, Share2, X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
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

export function ExportDialog({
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
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cacheRef = useRef<StaticLayerCache | null>(null);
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

  useEffect(() => {
    if (!open || !exportState || !previewCanvasRef.current || !cacheRef.current) return;
    const canvas = previewCanvasRef.current;
    const spec = ASPECT_RATIOS[ratio];
    const maxPreview = 640;
    const aspect = spec.width / spec.height;
    let pw = maxPreview;
    let ph = Math.round(pw / aspect);
    if (ph > maxPreview) {
      ph = maxPreview;
      pw = Math.round(ph * aspect);
    }
    canvas.width = pw;
    canvas.height = ph;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;
    renderFrame(ctx, exportState, exportState.route.maxSeconds, 1.2, cacheRef.current);
  }, [open, exportState, ratio, viewMode, catA, catB, mapStyle, autoFit, duration]);

  const handleCancelEvent = (ev: React.SyntheticEvent<HTMLDialogElement>) => {
    if (isExporting) {
      ev.preventDefault();
      onCancelExport();
    } else {
      onClose();
    }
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

        <div className="flex items-center justify-between gap-4 border-b border-[var(--color-border-subtle)] px-5 py-3.5 md:px-6 md:py-4">
          <div className="min-w-0">
            <h2
              id={titleId}
              className="text-[1.1875rem] font-bold leading-[1.2] tracking-[-0.02em] text-[var(--color-text-strong)]"
            >
              Eksportuj animację
            </h2>
            <p className="mt-0.5 text-[0.8125rem] text-[var(--color-text-secondary)]">
              Renderowanie lokalnie w przeglądarce, +&nbsp;1,5&nbsp;s zatrzymania na końcu.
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

        <div className="scroll-contain grid flex-1 grid-cols-1 gap-5 overflow-y-auto p-5 md:grid-cols-[minmax(0,1fr)_minmax(0,308px)] md:gap-6 md:p-6">
          <div className="flex min-h-[180px] items-center justify-center rounded-[18px] bg-[var(--color-surface-muted)] p-3.5 md:p-4">
            <canvas
              ref={previewCanvasRef}
              aria-label="Podgląd eksportowanej karty mapy"
              className="max-h-[240px] max-w-full rounded-[10px] shadow-md outline outline-1 -outline-offset-1 outline-black/10 md:max-h-[380px]"
            />
          </div>

          <div className="flex flex-col gap-4.5">
            <div>
              <span className="mb-1.5 block text-[0.8125rem] font-semibold text-[var(--color-text-strong)]">
                Układ
              </span>
              <div className="grid grid-cols-2 gap-1 rounded-[14px] bg-[var(--color-surface-muted)] p-1">
                <button
                  type="button"
                  disabled={isExporting}
                  aria-pressed={viewMode === 'single'}
                  onClick={() => {
                    haptic('tick');
                    onChangeViewMode('single');
                  }}
                  className={`min-h-[36px] rounded-[10px] px-2 text-[0.8125rem] font-semibold transition-colors duration-150 disabled:opacity-50 ${
                    viewMode === 'single'
                      ? 'surface-segment text-[var(--color-text-strong)]'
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
                  className={`min-h-[36px] rounded-[10px] px-2 text-[0.8125rem] font-semibold transition-colors duration-150 disabled:opacity-50 ${
                    viewMode === 'compare'
                      ? 'surface-segment text-[var(--color-text-strong)]'
                      : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-strong)]'
                  }`}
                >
                  Porównanie (2)
                </button>
              </div>

              <div className="mt-2.5 grid grid-cols-1 gap-2">
                <label className="block">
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
                    className="min-h-[42px] w-full rounded-[12px] border border-[var(--color-border-input)] bg-[var(--color-surface)] px-3 py-2 text-base text-[var(--color-text-strong)] md:text-sm"
                  >
                    {CATEGORIES.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>

                {viewMode === 'compare' && (
                  <label className="block">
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
                      className="min-h-[42px] w-full rounded-[12px] border border-[var(--color-border-input)] bg-[var(--color-surface)] px-3 py-2 text-base text-[var(--color-text-strong)] md:text-sm"
                    >
                      {CATEGORIES.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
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
                {ASPECT_RATIO_LIST.map((spec) => {
                  const active = ratio === spec.id;
                  return (
                    <button
                      key={spec.id}
                      type="button"
                      disabled={isExporting}
                      aria-pressed={active}
                      onClick={() => {
                        haptic('tick');
                        onChangeRatio(spec.id);
                      }}
                      className={`pressable flex min-h-[54px] flex-col items-center justify-center gap-1 rounded-[12px] border px-2 py-2 text-center text-[0.75rem] font-semibold disabled:opacity-50 ${
                        active
                          ? 'border-[var(--color-accent-solid)] bg-[var(--color-accent-subtle)] text-[var(--color-accent-text)]'
                          : 'border-[var(--color-border-subtle)] bg-[var(--color-surface)] text-[var(--color-text-body)] hover:bg-[var(--color-surface-subtle)]'
                      }`}
                    >
                      <RatioIcon ratio={spec.id} />
                      <span className="tabular-nums">{spec.shortLabel}</span>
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

        <div
          className="border-t border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-5 pt-3.5 md:px-6 md:py-4"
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
}
