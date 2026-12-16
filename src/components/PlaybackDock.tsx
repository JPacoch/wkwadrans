import { Check, Link2, Pause, Play, RotateCcw } from 'lucide-react';
import { CATEGORY_MAP } from '../config/categories';
import type { CategoryId, ViewMode } from '../types/geo';
import { formatClock } from '../utils/format';
import { haptic } from '../utils/haptics';

interface PlaybackDockProps {
  simTime: number;
  maxSeconds: number;
  isPlaying: boolean;
  disabled: boolean;
  catA: CategoryId;
  catB: CategoryId;
  viewMode: ViewMode;
  linkCopied: boolean;
  onTogglePlay: () => void;
  onRestart: () => void;
  onScrub: (seconds: number) => void;
  onCopyLink: () => void;
}

export function PlaybackDock({
  simTime,
  maxSeconds,
  isPlaying,
  disabled,
  catA,
  catB,
  viewMode,
  linkCopied,
  onTogglePlay,
  onRestart,
  onScrub,
  onCopyLink,
}: PlaybackDockProps) {
  const pct = Math.max(0, Math.min(100, (simTime / Math.max(1, maxSeconds)) * 100));
  const colorA = CATEGORY_MAP[catA].color;
  const colorB = CATEGORY_MAP[catB].color;
  const fillBg =
    viewMode === 'compare'
      ? `linear-gradient(in oklab 90deg, ${colorA} 0%, ${colorB} 100%)`
      : colorA;

  return (
    <div className="surface-floating flex w-full max-w-[540px] items-center gap-2 rounded-[20px] p-2">
      <button
        type="button"
        onClick={() => {
          haptic('tap');
          onTogglePlay();
        }}
        disabled={disabled}
        aria-label={isPlaying ? 'Wstrzymaj animację' : 'Odtwórz animację'}
        title={isPlaying ? 'Wstrzymaj (Spacja)' : 'Odtwórz (Spacja)'}
        className="pressable relative flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--color-surface-inverse)] text-[var(--color-text-inverse)] disabled:opacity-40"
      >
        <Pause
          className={`icon-swap-item absolute h-4 w-4 fill-current ${
            isPlaying ? 'icon-swap-visible' : 'icon-swap-hidden'
          }`}
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <Play
          className={`icon-swap-item optical-play absolute h-4 w-4 fill-current ${
            isPlaying ? 'icon-swap-hidden' : 'icon-swap-visible'
          }`}
          strokeWidth={1.75}
          aria-hidden="true"
        />
      </button>

      <button
        type="button"
        onClick={() => {
          haptic('tap');
          onRestart();
        }}
        disabled={disabled}
        aria-label="Odtwórz od początku"
        title="Od początku"
        className="pressable flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] text-[var(--color-text-body)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-strong)] disabled:opacity-40"
      >
        <RotateCcw className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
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

      <span className="hidden w-10 shrink-0 text-[0.8125rem] tabular-nums text-[var(--color-text-secondary)] sm:inline">
        {formatClock(maxSeconds)}
      </span>

      <span
        className="hidden h-5 w-px shrink-0 bg-[var(--color-border-subtle)] sm:inline-block"
        aria-hidden="true"
      />

      <button
        type="button"
        onClick={() => {
          haptic('tap');
          onCopyLink();
        }}
        disabled={disabled}
        aria-label={linkCopied ? 'Skopiowano link' : 'Kopiuj link do tego widoku'}
        title={linkCopied ? 'Skopiowano link' : 'Kopiuj link'}
        className="pressable relative hidden h-9 w-9 shrink-0 items-center justify-center rounded-[10px] text-[var(--color-text-body)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-strong)] disabled:opacity-40 sm:flex"
      >
        <Check
          className={`icon-swap-item absolute h-4 w-4 text-[var(--color-success-text)] ${
            linkCopied ? 'icon-swap-visible' : 'icon-swap-hidden'
          }`}
          strokeWidth={2.2}
          aria-hidden="true"
        />
        <Link2
          className={`icon-swap-item absolute h-4 w-4 ${
            linkCopied ? 'icon-swap-hidden' : 'icon-swap-visible'
          }`}
          strokeWidth={1.75}
          aria-hidden="true"
        />
      </button>
    </div>
  );
}
