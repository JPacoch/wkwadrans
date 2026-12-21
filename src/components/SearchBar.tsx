import { ArrowLeft, Loader2, MapPin, Navigation, Search, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { CITIES_LIST } from '../config/city';
import { useAddressSearch } from '../hooks/useAddressSearch';
import { searchLocalPlaces } from '../services/geocoder';
import type { CityConfig, CityId, DistrictCentroid, StreetRecord } from '../types/geo';
import { haptic } from '../utils/haptics';
import { BrandLockup, BrandMark } from './BrandLogo';

interface SearchBarProps {
  city: CityConfig;
  streets: readonly StreetRecord[];
  districts: readonly DistrictCentroid[];
  disabled: boolean;
  /** Optional compact trailing action inside the mobile search pill (e.g. map style picker) */
  mobileTrailing?: React.ReactNode;
  onChangeCity?: (cityId: CityId) => void;
  onSelectLocation: (lon: number, lat: number, label: string, presetId: string | null) => void;
  onOpenWelcome: () => void;
}

export function SearchBar({
  city,
  streets,
  districts,
  disabled,
  mobileTrailing,
  onChangeCity,
  onSelectLocation,
  onOpenWelcome,
}: SearchBarProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [mobileModalOpen, setMobileModalOpen] = useState(false);
  const [citySwitchTick, setCitySwitchTick] = useState(0);
  const prevCityIdRef = useRef<CityId>(city.id);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const mobileInputRef = useRef<HTMLInputElement | null>(null);
  const listboxId = useId();
  const inputId = useId();

  const { results, searching, photonAvailable, activeIndex, setActiveIndex, clearResults } =
    useAddressSearch(query, city, streets, districts);

  useEffect(() => {
    if (prevCityIdRef.current !== city.id) {
      prevCityIdRef.current = city.id;
      setCitySwitchTick((t) => t + 1);
      setQuery('');
      clearResults();
      setOpen(false);
    }
  }, [city.id, clearResults]);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  useEffect(() => {
    if (mobileModalOpen) {
      window.requestAnimationFrame(() => mobileInputRef.current?.focus());
    }
  }, [mobileModalOpen]);

  const choose = (lon: number, lat: number, label: string, presetId: string | null) => {
    haptic('select');
    onSelectLocation(lon, lat, label, presetId);
    setQuery('');
    clearResults();
    setOpen(false);
    setMobileModalOpen(false);
    inputRef.current?.blur();
  };

  const presets = city.presets;
  const trimmed = query.trim();
  const showingPresets = (open || mobileModalOpen) && trimmed.length < 2;
  const showingResults = (open || mobileModalOpen) && trimmed.length >= 2;
  const optionCount = showingPresets ? presets.length : results.length;

  const handleKeyDown = (ev: React.KeyboardEvent<HTMLInputElement>) => {
    if (ev.key === 'Escape') {
      setOpen(false);
      setMobileModalOpen(false);
      setActiveIndex(-1);
      return;
    }
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      setOpen(true);
      if (optionCount > 0) setActiveIndex((i) => (i + 1) % optionCount);
      return;
    }
    if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (optionCount > 0) setActiveIndex((i) => (i <= 0 ? optionCount - 1 : i - 1));
      return;
    }
    if (ev.key === 'Enter') {
      ev.preventDefault();
      if (showingPresets && activeIndex >= 0 && presets[activeIndex]) {
        const p = presets[activeIndex]!;
        choose(p.lon, p.lat, p.name, p.id);
      } else if (showingResults && results.length > 0) {
        const idx = activeIndex >= 0 ? activeIndex : 0;
        const item = results[idx]!;
        choose(item.lon, item.lat, item.label, null);
      } else if (trimmed.length >= 2) {
        const quick = searchLocalPlaces(trimmed, streets, districts, 1, city);
        if (quick[0]) choose(quick[0].lon, quick[0].lat, quick[0].label, null);
      }
    }
  };

  const renderResultsList = (isMobile: boolean) => {
    const rowPad = isMobile ? 'min-h-[54px] px-4 py-3' : 'px-3 py-2';
    return (
      <>
        {showingPresets && (
          <>
            <p
              className={`${
                isMobile ? 'px-4 pb-2 pt-3' : 'px-3 pb-1.5 pt-2'
              } text-[0.75rem] font-semibold uppercase tracking-[0.05em] text-[var(--color-text-secondary)]`}
            >
              Popularne {city.locative}
            </p>
            <ul id={listboxId} role="listbox" aria-label={`Popularne miejsca ${city.locative}`}>
              {presets.map((preset, idx) => (
                <li
                  key={preset.id}
                  id={`${listboxId}-opt-${idx}`}
                  role="option"
                  aria-selected={activeIndex === idx}
                >
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => choose(preset.lon, preset.lat, preset.name, preset.id)}
                    className={`flex w-full items-center gap-3 rounded-[12px] text-start text-sm transition-colors duration-150 ${rowPad} ${
                      activeIndex === idx
                        ? 'bg-[var(--color-surface-hover)] text-[var(--color-text-strong)]'
                        : 'text-[var(--color-text-body)] hover:bg-[var(--color-surface-hover)]'
                    }`}
                  >
                    <Navigation
                      className="h-4 w-4 shrink-0 text-[var(--color-text-secondary)]"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1 truncate font-medium text-[var(--color-text-strong)]">
                      {preset.name}
                    </span>
                    <span className="shrink-0 text-[0.75rem] text-[var(--color-text-secondary)]">
                      {city.name}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}

        {showingResults && (
          <>
            {results.length === 0 && !searching ? (
              <div className={isMobile ? 'px-4 py-6 text-start' : 'px-3 py-4 text-start'}>
                <p className="text-sm text-[var(--color-text-body)]">
                  Brak wyników dla „{trimmed}” {city.locative}.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    clearResults();
                    (isMobile ? mobileInputRef : inputRef).current?.focus();
                  }}
                  className="mt-2 text-sm font-semibold text-[var(--color-accent-text)] underline"
                >
                  Wyczyść szukanie
                </button>
              </div>
            ) : (
              <ul id={listboxId} role="listbox" aria-label="Wyniki wyszukiwania adresów">
                {results.map((item, idx) => (
                  <li
                    key={`${item.label}-${item.subtitle}-${idx}`}
                    id={`${listboxId}-opt-${idx}`}
                    role="option"
                    aria-selected={activeIndex === idx}
                  >
                    <button
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => choose(item.lon, item.lat, item.label, null)}
                      className={`flex w-full items-center gap-3 rounded-[12px] text-start transition-colors duration-150 ${rowPad} ${
                        activeIndex === idx
                          ? 'bg-[var(--color-surface-hover)]'
                          : 'hover:bg-[var(--color-surface-hover)]'
                      }`}
                    >
                      <MapPin
                        className="h-4.5 w-4.5 shrink-0 text-[var(--color-accent-text)]"
                        strokeWidth={1.85}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[0.9375rem] font-medium text-[var(--color-text-strong)] md:text-sm">
                          {item.label}
                        </span>
                        <span className="block truncate text-[0.8125rem] text-[var(--color-text-secondary)]">
                          {item.subtitle}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {!photonAvailable && (
              <p
                className={`mt-1 border-t border-[var(--color-border-subtle)] text-[0.75rem] text-[var(--color-text-secondary)] ${
                  isMobile ? 'px-4 py-3' : 'px-3 pb-1 pt-2'
                }`}
              >
                Wyszukiwanie lokalne - nazwy ulic i dzielnic {city.genitive}
              </p>
            )}
          </>
        )}
      </>
    );
  };

  return (
    <div ref={wrapRef} className="relative w-full md:max-w-[420px]">
      <div className="surface-floating flex min-h-[48px] items-center gap-1 rounded-full p-1.5 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-[var(--color-focus)] md:min-h-[50px] md:gap-1.5 md:rounded-[18px]">
        <button
          type="button"
          onClick={() => {
            haptic('tap');
            onOpenWelcome();
          }}
          title="Ekran powitalny i informacje"
          aria-label="w kwadrans - otwórz ekran powitalny"
          className="pressable flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--color-accent-solid)] hover:bg-[var(--color-surface-hover)] md:h-auto md:min-h-[38px] md:w-auto md:rounded-[12px] md:px-2"
        >
          <span className="md:hidden">
            <BrandMark className="h-5.5 w-5.5" />
          </span>
          <span className="hidden md:inline-flex">
            <BrandLockup size="sm" />
          </span>
        </button>

        <span className="hidden h-5 w-px shrink-0 bg-[var(--color-border-subtle)] md:inline-block" aria-hidden="true" />

        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            haptic('tap');
            setMobileModalOpen(true);
          }}
          className="flex min-h-[36px] min-w-0 flex-1 items-center gap-2 rounded-full px-1.5 text-start text-[0.9375rem] text-[var(--color-text-secondary)] md:hidden"
        >
          <span
            key={citySwitchTick > 0 ? city.id : 'initial'}
            className={`truncate ${citySwitchTick > 0 ? 'animate-city-text' : ''}`}
          >
            Szukaj adresu {city.locative}…
          </span>
        </button>

        {mobileTrailing && <div className="shrink-0 md:hidden">{mobileTrailing}</div>}

        <div className="relative hidden min-w-0 flex-1 items-center md:flex">
          <label htmlFor={inputId} className="sr-only">
            Wpisz adres lub miejsce {city.locative}
          </label>
          <Search
            className="pointer-events-none ms-1.5 h-4 w-4 shrink-0 text-[var(--color-text-secondary)]"
            strokeWidth={1.85}
            aria-hidden="true"
          />
          <div className="relative min-w-0 flex-1">
            {query.length === 0 && (
              <span
                key={citySwitchTick > 0 ? city.id : 'initial'}
                aria-hidden="true"
                className={`pointer-events-none absolute inset-y-0 inset-x-0 flex items-center truncate px-2 text-sm font-normal leading-snug text-[var(--color-text-secondary)] select-none ${
                  citySwitchTick > 0 ? 'animate-city-text' : ''
                }`}
              >
                {city.placeholder}
              </span>
            )}
            <input
              ref={inputRef}
              id={inputId}
              name="address"
              type="text"
              inputMode="search"
              autoComplete="off"
              spellCheck={false}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={open}
              aria-controls={listboxId}
              aria-activedescendant={
                open && activeIndex >= 0 ? `${listboxId}-opt-${activeIndex}` : undefined
              }
              disabled={disabled}
              value={query}
              onFocus={() => setOpen(true)}
              onChange={(e) => {
                setQuery(e.target.value);
                setOpen(true);
              }}
              onKeyDown={handleKeyDown}
              placeholder={city.placeholder}
              className="relative z-10 w-full min-w-0 bg-transparent px-2 py-1.5 text-sm font-normal leading-snug text-[var(--color-text-strong)] placeholder:text-transparent focus-visible:outline-none"
            />
          </div>
          {searching ? (
            <Loader2
              className="me-1.5 h-4 w-4 shrink-0 animate-spin text-[var(--color-text-secondary)]"
              strokeWidth={1.85}
              aria-hidden="true"
            />
          ) : (
            query.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  clearResults();
                  inputRef.current?.focus();
                }}
                aria-label="Wyczyść szukanie"
                className="pressable me-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-strong)]"
              >
                <X className="h-4 w-4" strokeWidth={1.85} aria-hidden="true" />
              </button>
            )
          )}
        </div>
      </div>

      {open && (showingPresets || showingResults) && (
        <div className="surface-floating animate-popover scroll-contain absolute start-0 end-0 top-full z-40 mt-2 hidden max-h-[min(60dvh,380px)] overflow-y-auto rounded-[18px] p-1.5 md:block">
          {renderResultsList(false)}
        </div>
      )}

      {mobileModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Szukaj adresu ${city.locative}`}
          className="fixed inset-0 z-50 flex flex-col bg-[var(--color-surface)] md:hidden"
          style={{
            paddingTop: 'max(10px, env(safe-area-inset-top))',
            paddingBottom: 'env(safe-area-inset-bottom)',
          }}
        >
          <div className="flex items-center gap-1.5 border-b border-[var(--color-border-subtle)] px-2 pb-2.5 pt-1">
            <button
              type="button"
              onClick={() => {
                haptic('tap');
                setMobileModalOpen(false);
              }}
              aria-label="Wróć do mapy"
              className="pressable flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--color-text-strong)] hover:bg-[var(--color-surface-hover)]"
            >
              <ArrowLeft className="h-5 w-5" strokeWidth={1.85} aria-hidden="true" />
            </button>
            <input
              ref={mobileInputRef}
              type="text"
              inputMode="search"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={city.placeholder}
              aria-label={`Wpisz adres ${city.locative}`}
              className="min-w-0 flex-1 bg-transparent py-2 text-base font-normal text-[var(--color-text-strong)] placeholder:text-[var(--color-text-secondary)] focus-visible:outline-none"
            />
            {searching ? (
              <Loader2
                className="me-3 h-4.5 w-4.5 shrink-0 animate-spin text-[var(--color-text-secondary)]"
                strokeWidth={1.85}
                aria-hidden="true"
              />
            ) : (
              query.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    clearResults();
                    mobileInputRef.current?.focus();
                  }}
                  aria-label="Wyczyść szukanie"
                  className="pressable flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)]"
                >
                  <X className="h-5 w-5" strokeWidth={1.85} aria-hidden="true" />
                </button>
              )
            )}
          </div>
          <div className="scroll-contain flex-1 overflow-y-auto px-1 pb-6">
            {onChangeCity && trimmed.length < 2 && (
              <div className="border-b border-[var(--color-border-subtle)] px-3 pb-3 pt-2.5">
                <p className="mb-2 text-[0.75rem] font-semibold uppercase tracking-[0.05em] text-[var(--color-text-secondary)]">
                  Miasto
                </p>
                <div className="chip-rail flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  {CITIES_LIST.map((item) => {
                    const active = item.id === city.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          haptic('select');
                          setMobileModalOpen(false);
                          if (item.id !== city.id) onChangeCity(item.id);
                        }}
                        className={`pressable min-h-[34px] shrink-0 whitespace-nowrap rounded-full px-3 text-[0.8125rem] font-medium ${
                          active
                            ? 'bg-[var(--color-accent-subtle)] font-semibold text-[var(--color-accent-text)] shadow-[0_0_0_1px_var(--color-accent-solid)]'
                            : 'bg-[var(--color-surface-muted)] text-[var(--color-text-strong)]'
                        }`}
                      >
                        {item.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {renderResultsList(true)}
          </div>
        </div>
      )}
    </div>
  );
}
