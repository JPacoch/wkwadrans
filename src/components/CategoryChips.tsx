import { ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CATEGORIES, CATEGORY_MAP } from '../config/categories';
import type { CategoryId } from '../types/geo';
import { formatNumberPl } from '../utils/format';
import { haptic } from '../utils/haptics';
import { CategoryIcon } from './CategoryIcon';

interface CategoryChipsProps {
  activeCategory: CategoryId;
  totals: readonly number[];
  hasRoute: boolean;
  onSelect: (id: CategoryId) => void;
}

export function CategoryChips({ activeCategory, totals, hasRoute, onSelect }: CategoryChipsProps) {
  const railRef = useRef<HTMLDivElement | null>(null);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateScrollCue = useCallback(() => {
    const el = railRef.current;
    if (!el) return;
    setCanScrollRight(el.scrollWidth - el.scrollLeft - el.clientWidth > 14);
  }, []);

  useEffect(() => {
    const el = railRef.current;
    if (!el) return;
    updateScrollCue();
    const ro = new ResizeObserver(updateScrollCue);
    ro.observe(el);
    return () => ro.disconnect();
  }, [updateScrollCue, hasRoute]);

  const handleNudgeRight = () => {
    const el = railRef.current;
    if (!el) return;
    haptic('tick');
    el.scrollBy({ left: 190, behavior: 'smooth' });
  };

  return (
    <div className="relative flex min-w-0 items-center">
      <div
        ref={railRef}
        onScroll={updateScrollCue}
        role="group"
        aria-label="Kategorie miejsc"
        className={`chip-rail flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-1 ps-0.5 ${
          canScrollRight ? 'chip-rail-fade pe-10' : 'pe-2'
        }`}
      >
        {CATEGORIES.map((cat) => {
          const active = cat.id === activeCategory;
          const count = hasRoute && cat.index >= 0 ? totals[cat.index] : undefined;
          return (
            <button
              key={cat.id}
              type="button"
              aria-pressed={active}
              title={cat.label}
              onClick={() => {
                haptic('select');
                onSelect(cat.id);
              }}
              style={
                active
                  ? {
                      backgroundColor: cat.bg,
                      borderColor: cat.border,
                      color: cat.ink,
                    }
                  : undefined
              }
              className={`pressable flex min-h-[36px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full pe-3 ps-2.5 text-[0.8125rem] font-medium leading-[1.2] md:min-h-[38px] ${
                active
                  ? 'border shadow-xs'
                  : 'surface-control text-[var(--color-text-strong)] hover:bg-[var(--color-surface-subtle)]'
              }`}
            >
              <span style={{ color: cat.ink }} className="flex shrink-0 items-center">
                <CategoryIcon id={cat.id} className="h-3.5 w-3.5" strokeWidth={1.9} />
              </span>
              <span>{cat.shortLabel}</span>
              {count !== undefined && (
                <span
                  className={`tabular-nums text-[0.75rem] font-semibold ${
                    active ? 'opacity-90' : 'text-[var(--color-text-secondary)]'
                  }`}
                >
                  {formatNumberPl(count)}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {canScrollRight && (
        <button
          type="button"
          onClick={handleNudgeRight}
          aria-label="Przewiń kategorie w prawo"
          className="surface-control pressable absolute right-0 top-1/2 z-10 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-[var(--color-text-body)]"
        >
          <ChevronRight className="h-4 w-4" strokeWidth={2.2} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

interface CompareBadgeProps {
  panelLabel: string;
  value: CategoryId;
  liveCount: number;
  hasRoute: boolean;
  onChange: (id: CategoryId) => void;
}

export function ComparePanelBadge({
  panelLabel,
  value,
  liveCount,
  hasRoute,
  onChange,
}: CompareBadgeProps) {
  const meta = CATEGORY_MAP[value];
  return (
    <div className="surface-control inline-flex min-w-0 max-w-[240px] items-center gap-2 rounded-full py-1 pe-3 ps-1.5">
      <span
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[0.75rem] font-semibold"
        style={{ backgroundColor: meta.bg, color: meta.ink }}
      >
        <CategoryIcon id={value} className="h-3.5 w-3.5" strokeWidth={2} />
      </span>
      <div className="min-w-0 flex-1">
        <label className="sr-only" htmlFor={`compare-select-${panelLabel}`}>
          Kategoria dla panelu {panelLabel}
        </label>
        <select
          id={`compare-select-${panelLabel}`}
          value={value}
          onChange={(e) => {
            haptic('select');
            onChange(e.target.value as CategoryId);
          }}
          className="w-full min-w-0 cursor-pointer truncate bg-transparent text-[0.8125rem] font-semibold leading-snug text-[var(--color-text-strong)]"
        >
          {CATEGORIES.map((c) => (
            <option key={c.id} value={c.id}>
              {c.shortLabel}
            </option>
          ))}
        </select>
      </div>
      {hasRoute && meta.index >= 0 && (
        <span
          style={{ color: meta.ink }}
          className="shrink-0 text-[1rem] font-bold leading-none tracking-[-0.02em] tabular-nums"
        >
          {formatNumberPl(liveCount)}
        </span>
      )}
    </div>
  );
}
