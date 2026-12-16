import { Check, Layers } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { MAP_THEME_LIST } from '../config/theme';
import type { MapStyleId } from '../types/geo';
import { haptic } from '../utils/haptics';

interface MapStylePickerProps {
  value: MapStyleId;
  onChange: (style: MapStyleId) => void;
  /** `floating` is the standalone desktop map button; `inline` nests inside the mobile search pill */
  variant?: 'floating' | 'inline';
}

export function MapStylePicker({ value, onChange, variant = 'floating' }: MapStylePickerProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const isInline = variant === 'inline';

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Zmień styl mapy"
        title="Styl mapy"
        onClick={() => {
          haptic('tap');
          setOpen((v) => !v);
        }}
        className={
          isInline
            ? `pressable flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
                open
                  ? 'bg-[var(--color-accent-subtle)] text-[var(--color-accent-text)]'
                  : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-strong)]'
              }`
            : `surface-floating pressable flex h-10 w-10 items-center justify-center rounded-[14px] ${
                open
                  ? 'text-[var(--color-accent-text)]'
                  : 'text-[var(--color-text-strong)] hover:bg-[var(--color-surface-subtle)]'
              }`
        }
      >
        <Layers className="h-4.5 w-4.5" strokeWidth={1.8} aria-hidden="true" />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Styl mapy"
          style={{ transformOrigin: isInline ? 'top right' : 'bottom right' }}
          className={`surface-dialog animate-popover absolute z-40 flex items-center gap-1.5 rounded-[18px] p-1.5 ${
            isInline ? 'end-0 top-full mt-2.5' : 'bottom-0 end-full me-2'
          }`}
        >
          {MAP_THEME_LIST.map((theme) => {
            const active = theme.id === value;
            return (
              <button
                key={theme.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => {
                  haptic('select');
                  onChange(theme.id);
                  setOpen(false);
                }}
                className={`pressable flex min-w-[66px] flex-col items-center gap-1.5 rounded-[12px] p-1.5 text-[0.75rem] font-semibold ${
                  active
                    ? 'bg-[var(--color-accent-subtle)] text-[var(--color-accent-text)]'
                    : 'text-[var(--color-text-body)] hover:bg-[var(--color-surface-hover)]'
                }`}
              >
                <span
                  className="relative h-10 w-12 overflow-hidden rounded-[8px] border border-[var(--color-border-subtle)]"
                  style={{ backgroundColor: theme.swatchBg }}
                  aria-hidden="true"
                >
                  <span
                    className="absolute -bottom-1 -start-1 h-5 w-7 rounded-tr-lg"
                    style={{ backgroundColor: theme.swatchPark }}
                  />
                  <span
                    className="absolute inset-x-0 top-3.5 h-2.5 -rotate-12"
                    style={{ backgroundColor: theme.swatchWater }}
                  />
                  {active && (
                    <span className="absolute end-1 top-1 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--color-accent-solid)] text-[var(--color-text-inverse)]">
                      <Check className="h-2.5 w-2.5" strokeWidth={3} />
                    </span>
                  )}
                </span>
                <span>{theme.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
