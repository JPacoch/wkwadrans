import { Check, ChevronDown, MapPin, X } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CITIES_LIST } from '../config/city';
import type { CityConfig, CityId } from '../types/geo';
import { haptic } from '../utils/haptics';

interface CitySwitcherProps {
  city: CityConfig;
  onChange: (cityId: CityId) => void;
  variant?: 'pill' | 'compact';
  align?: 'left' | 'right';
}

interface PopoverCoords {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  origin: string;
}

const MOBILE_QUERY = '(max-width: 639px)';
const VIEWPORT_PAD = 12;
const POPOVER_MAX_WIDTH = 304;
const ESTIMATED_POPOVER_HEIGHT = 276;

function useIsMobileViewport(): boolean {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia(MOBILE_QUERY).matches : false,
  );
  useEffect(() => {
    const mq = window.matchMedia(MOBILE_QUERY);
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    setIsMobile(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return isMobile;
}

export function CitySwitcher({
  city,
  onChange,
  variant = 'pill',
  align = 'right',
}: CitySwitcherProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);
  const [changeTick, setChangeTick] = useState(0);
  const prevCityIdRef = useRef<CityId>(city.id);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();
  const sheetTitleId = useId();
  const isMobile = useIsMobileViewport();

  useEffect(() => {
    if (prevCityIdRef.current !== city.id) {
      prevCityIdRef.current = city.id;
      setChangeTick((t) => t + 1);
    }
  }, [city.id]);

  const updatePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(vw - VIEWPORT_PAD * 2, POPOVER_MAX_WIDTH);
    const rawLeft = align === 'left' ? rect.left : rect.right - width;
    const left = Math.max(VIEWPORT_PAD, Math.min(rawLeft, vw - width - VIEWPORT_PAD));

    const spaceBelow = vh - rect.bottom - VIEWPORT_PAD;
    const openUpward = spaceBelow < ESTIMATED_POPOVER_HEIGHT && rect.top > spaceBelow;
    const triggerCenterX = rect.left + rect.width * 0.5;
    const originX = Math.max(20, Math.min(width - 20, Math.round(triggerCenterX - left)));

    if (openUpward) {
      setCoords({
        bottom: Math.max(VIEWPORT_PAD, vh - rect.top + 8),
        left,
        width,
        origin: `${originX}px bottom`,
      });
    } else {
      setCoords({
        top: Math.max(VIEWPORT_PAD, rect.bottom + 8),
        left,
        width,
        origin: `${originX}px top`,
      });
    }
  }, [align]);

  useLayoutEffect(() => {
    if (!open || isMobile) {
      setCoords(null);
      return;
    }
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, isMobile, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const handleSelect = (id: CityId) => {
    haptic('select');
    setOpen(false);
    if (id !== city.id) {
      onChange(id);
    }
  };

  const renderCityGrid = (mobileSheet: boolean) => (
    <div className={mobileSheet ? 'grid grid-cols-2 gap-1.5' : 'grid grid-cols-2 gap-1'}>
      {CITIES_LIST.map((item) => {
        const active = item.id === city.id;
        return (
          <button
            key={item.id}
            type="button"
            role="option"
            aria-selected={active}
            onClick={() => handleSelect(item.id)}
            className={`pressable flex items-center justify-between gap-1.5 text-start font-medium transition-colors duration-150 ${
              mobileSheet
                ? 'min-h-[46px] rounded-[14px] px-3.5 text-[0.9375rem]'
                : 'min-h-[40px] rounded-[12px] px-2.5 text-[0.8125rem]'
            } ${
              active
                ? 'bg-[var(--color-accent-subtle)] font-semibold text-[var(--color-accent-text)] shadow-[0_0_0_1px_var(--color-accent-muted)]'
                : mobileSheet
                  ? 'bg-[var(--color-surface-subtle)] text-[var(--color-text-strong)] active:bg-[var(--color-surface-hover)]'
                  : 'text-[var(--color-text-strong)] hover:bg-[var(--color-surface-hover)]'
            }`}
          >
            <span className="truncate">{item.name}</span>
            {active && (
              <Check className="h-4 w-4 shrink-0" strokeWidth={2.4} aria-hidden="true" />
            )}
          </button>
        );
      })}
    </div>
  );

  const portalContent =
    open && typeof document !== 'undefined'
      ? isMobile
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby={sheetTitleId}
              className="fixed inset-0 z-[90] flex flex-col justify-end"
            >
              <div
                aria-hidden="true"
                onClick={() => {
                  haptic('tap');
                  setOpen(false);
                }}
                className="animate-backdrop fixed inset-0 bg-[var(--color-surface-inverse)]/35"
              />
              <div
                ref={menuRef}
                id={menuId}
                role="listbox"
                aria-label="Wybierz miasto"
                className="surface-sheet animate-city-sheet relative z-10 w-full rounded-t-[24px] px-4 pt-2.5"
                style={{
                  paddingBottom: 'max(20px, env(safe-area-inset-bottom))',
                  paddingLeft: 'max(16px, env(safe-area-inset-left))',
                  paddingRight: 'max(16px, env(safe-area-inset-right))',
                }}
              >
                <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-[var(--color-border-strong)]" aria-hidden="true" />
                <div className="mb-3 flex items-center justify-between gap-2 px-0.5">
                  <div className="flex items-center gap-2">
                    <MapPin
                      className="h-4 w-4 shrink-0 text-[var(--color-accent-text)]"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                    <h2
                      id={sheetTitleId}
                      className="text-[1rem] font-semibold tracking-[-0.015em] text-[var(--color-text-strong)]"
                    >
                      Wybierz miasto
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      haptic('tap');
                      setOpen(false);
                    }}
                    aria-label="Zamknij wybór miasta"
                    className="pressable -me-1 flex h-9 w-9 items-center justify-center rounded-full text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)]"
                  >
                    <X className="h-4.5 w-4.5" strokeWidth={2} aria-hidden="true" />
                  </button>
                </div>
                {renderCityGrid(true)}
              </div>
            </div>,
            document.body,
          )
        : coords
          ? createPortal(
              <div
                ref={menuRef}
                id={menuId}
                role="listbox"
                aria-label="Wybierz miasto"
                className="surface-dialog animate-popover fixed z-[90] rounded-[18px] p-1.5"
                style={{
                  top: coords.top,
                  bottom: coords.bottom,
                  left: coords.left,
                  width: coords.width,
                  transformOrigin: coords.origin,
                }}
              >
                <p className="px-2.5 pb-1.5 pt-1 text-[0.6875rem] font-semibold uppercase tracking-[0.05em] text-[var(--color-text-secondary)]">
                  Miasta w Polsce
                </p>
                {renderCityGrid(false)}
              </div>,
              document.body,
            )
          : null
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Wybierz miasto, obecnie ${city.name}`}
        onClick={() => {
          haptic('tick');
          setOpen((v) => !v);
        }}
        className={
          variant === 'compact'
            ? 'surface-control pressable inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[0.8125rem] font-semibold text-[var(--color-text-strong)] hover:bg-[var(--color-surface-subtle)] md:min-h-[44px] md:px-3.5'
            : 'surface-control pressable inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[0.8125rem] font-semibold text-[var(--color-text-strong)] hover:bg-[var(--color-surface-subtle)]'
        }
      >
        <MapPin
          className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent-text)]"
          strokeWidth={2}
          aria-hidden="true"
        />
        <span
          key={changeTick > 0 ? city.id : 'initial'}
          className={changeTick > 0 ? 'animate-city-text inline-block' : 'inline-block'}
        >
          {city.name}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[var(--color-text-secondary)] transition-transform duration-200 ${
            open ? 'rotate-180' : 'rotate-0'
          }`}
          strokeWidth={2}
          aria-hidden="true"
        />
      </button>

      {portalContent}
    </>
  );
}
