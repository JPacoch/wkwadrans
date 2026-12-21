import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Bike,
  Clock,
  Film,
  Footprints,
  GitCommitHorizontal,
  Loader2,
  MapPin,
  Search,
  Trees,
  X,
} from 'lucide-react';
import { memo, useCallback, useEffect, useId, useRef, useState } from 'react';
import { BUILD_INFO } from '../config/buildInfo';
import { useAddressSearch } from '../hooks/useAddressSearch';
import { searchLocalPlaces } from '../services/geocoder';
import type { CityConfig, CityId, DistrictCentroid, StreetRecord, TravelMode } from '../types/geo';
import { haptic } from '../utils/haptics';
import { BrandBadge, BrandLockup } from './BrandLogo';
import { CitySwitcher } from './CitySwitcher';

interface WelcomeViewProps {
  isOpen: boolean;
  city: CityConfig;
  streets: readonly StreetRecord[];
  districts: readonly DistrictCentroid[];
  mode: TravelMode;
  isReady: boolean;
  onChangeCity: (cityId: CityId) => void;
  onChangeMode: (mode: TravelMode) => void;
  onExploreMap: () => void;
  onSelectLocation: (lon: number, lat: number, label: string) => void;
}

function GitHubIcon({ className = 'h-3.5 w-3.5 shrink-0' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
    </svg>
  );
}

export const WelcomeView = memo(function WelcomeView({
  isOpen,
  city,
  streets,
  districts,
  mode,
  isReady,
  onChangeCity,
  onChangeMode,
  onExploreMap,
  onSelectLocation,
}: WelcomeViewProps) {
  const [query, setQuery] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [arcRotation, setArcRotation] = useState(-90);
  const [pulseKey, setPulseKey] = useState(0);
  const [citySwitchTick, setCitySwitchTick] = useState(0);
  const prevCityIdRef = useRef<CityId>(city.id);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const mobileInputRef = useRef<HTMLInputElement | null>(null);
  const inputId = useId();
  const mobileInputId = useId();
  const listboxId = useId();

  const { results, searching, photonAvailable, activeIndex, setActiveIndex, clearResults } =
    useAddressSearch(query, city, streets, districts);

  // Smoothly animate city-specific copy, placeholder, presets & logo quarter-turn on city switch
  useEffect(() => {
    if (prevCityIdRef.current !== city.id) {
      prevCityIdRef.current = city.id;
      setCitySwitchTick((t) => t + 1);
      setQuery('');
      clearResults();
      setDropdownOpen(false);
      setArcRotation((deg) => deg + 90);
    }
  }, [city.id, clearResults]);

  // Sync native `inert` attribute so keyboard & assistive tech skip the overlay while hidden
  useEffect(() => {
    const el = overlayRef.current;
    if (!el) return;
    if (isOpen) {
      el.removeAttribute('inert');
      const id = window.requestAnimationFrame(() => setArcRotation(0));
      return () => window.cancelAnimationFrame(id);
    } else {
      el.setAttribute('inert', '');
      setDropdownOpen(false);
      setMobileSearchOpen(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!mobileSearchOpen) return;
    const id = window.requestAnimationFrame(() => mobileInputRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [mobileSearchOpen]);

  const tickKwadrans = useCallback((withHaptic: boolean) => {
    if (withHaptic) haptic('tick');
    setArcRotation((deg) => deg + 90);
    setPulseKey((k) => k + 1);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (mobileSearchOpen) {
          setMobileSearchOpen(false);
        } else if (dropdownOpen) {
          setDropdownOpen(false);
        } else {
          onExploreMap();
        }
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [isOpen, dropdownOpen, mobileSearchOpen, onExploreMap]);

  const trimmed = query.trim();
  const showDesktopList = isOpen && dropdownOpen && trimmed.length >= 2;

  const commitLocation = (lon: number, lat: number, label: string) => {
    haptic('select');
    setQuery('');
    clearResults();
    setDropdownOpen(false);
    setMobileSearchOpen(false);
    onSelectLocation(lon, lat, label);
  };

  const handlePrimarySubmit = () => {
    if (trimmed.length >= 2) {
      if (results.length > 0) {
        const idx = activeIndex >= 0 ? activeIndex : 0;
        const item = results[idx]!;
        commitLocation(item.lon, item.lat, item.label);
        return;
      }
      const quick = searchLocalPlaces(trimmed, streets, districts, 1, city);
      if (quick[0]) {
        commitLocation(quick[0].lon, quick[0].lat, quick[0].label);
        return;
      }
    }
    haptic('tap');
    setMobileSearchOpen(false);
    onExploreMap();
  };

  const handleKeyDown = (ev: React.KeyboardEvent<HTMLInputElement>) => {
    if (ev.key === 'ArrowDown' && results.length > 0) {
      ev.preventDefault();
      setDropdownOpen(true);
      setActiveIndex((i) => (i + 1) % results.length);
    } else if (ev.key === 'ArrowUp' && results.length > 0) {
      ev.preventDefault();
      setActiveIndex((i) => (i <= 0 ? results.length - 1 : i - 1));
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      handlePrimarySubmit();
    }
  };

  const currentYear = new Date().getFullYear();
  const releaseTooltip = BUILD_INFO.hasReleaseTag
    ? `Wydanie ${BUILD_INFO.releaseTag} - zobacz listę zmian na GitHubie`
    : `Wersja ${BUILD_INFO.releaseTag} - wydania na GitHubie`;
  const commitTooltip = BUILD_INFO.hasCommit
    ? `Commit ${BUILD_INFO.commitShort} (${BUILD_INFO.buildDate}) - zobacz na GitHubie`
    : `Wersja deweloperska (${BUILD_INFO.buildDate}) - repozytorium na GitHubie`;

  return (
    <>
      <div
        ref={overlayRef}
        role="region"
        aria-label="Powitanie w aplikacji w kwadrans"
        data-open={isOpen ? 'true' : 'false'}
        className="welcome-overlay scroll-contain fixed inset-0 z-40 overflow-y-auto bg-[var(--color-canvas)]/[0.97] sm:bg-[var(--color-canvas)]/86 sm:backdrop-blur-md"
      >
        <div
          className="welcome-content flex min-h-full w-full flex-col"
          style={{
            paddingLeft: 'max(16px, env(safe-area-inset-left))',
            paddingRight: 'max(16px, env(safe-area-inset-right))',
            paddingBottom: 'max(22px, env(safe-area-inset-bottom))',
          }}
        >
          {/* Above-the-fold first screen: on mobile fills 100svh cleanly ending right after Szybki start */}
          <section
            className="flex min-h-[100svh] w-full flex-col sm:min-h-0 sm:flex-1"
            style={{ paddingTop: 'max(14px, env(safe-area-inset-top))' }}
          >
            <header className="relative z-10 mx-auto flex w-full max-w-5xl shrink-0 items-center justify-between gap-2 py-1">
              <span className="sm:hidden">
                <BrandLockup size="sm" />
              </span>
              <span className="hidden sm:inline-flex">
                <BrandLockup size="md" />
              </span>

              <div className="flex shrink-0 items-center gap-2">
                <CitySwitcher city={city} onChange={onChangeCity} />
                <button
                  type="button"
                  onClick={() => {
                    haptic('tap');
                    onExploreMap();
                  }}
                  className="group surface-control pressable inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[0.8125rem] font-semibold text-[var(--color-text-strong)] hover:bg-[var(--color-surface-subtle)]"
                >
                  <span className="max-[420px]:hidden">Przejdź do mapy</span>
                  <span className="hidden max-[420px]:inline">Mapa</span>
                  <ArrowRight
                    className="h-3.5 w-3.5 shrink-0 transition-transform duration-150 ease-out group-hover:translate-x-[2.5px] motion-reduce:transform-none"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                </button>
              </div>
            </header>

            <div className="mx-auto flex w-full max-w-[660px] flex-1 flex-col items-center justify-center py-6 text-center sm:py-12">
              <div className="animate-hero-1 relative z-10 mb-4 sm:mb-5">
                <button
                  type="button"
                  onClick={() => tickKwadrans(true)}
                  aria-label="Obróć wskazówkę logo o kwadrans"
                  className="pressable rounded-[20px]"
                >
                  <BrandBadge size="lg" arcRotationDeg={arcRotation} />
                </button>
              </div>

              <h1 className="animate-hero-2 relative z-10 text-[clamp(1.75rem,6.4vw,3.35rem)] font-bold leading-[1.12] tracking-[-0.03em] text-[var(--color-text-strong)]">
                <span className="whitespace-nowrap">Sprawdź, co masz</span>
                <br />
                <button
                  type="button"
                  onClick={() => tickKwadrans(true)}
                  onMouseEnter={() => tickKwadrans(false)}
                  data-pulse={pulseKey > 0 ? 'true' : undefined}
                  className="kwadrans-phrase"
                  aria-label="w kwadrans"
                >
                  <span className="kwadrans-text">w&nbsp;kwadrans</span>
                  <svg
                    key={pulseKey}
                    viewBox="0 0 240 16"
                    preserveAspectRatio="none"
                    className="kwadrans-underline"
                    aria-hidden="true"
                  >
                    <path
                      d="M3 12.5C58 4.5 162 2.5 237 10.5"
                      fill="none"
                      strokeWidth="4.2"
                      strokeLinecap="round"
                      className="kwadrans-underline-path"
                    />
                  </svg>
                </button>
              </h1>

              <p className="animate-hero-2 relative z-10 mt-3.5 max-w-[44ch] text-[0.9375rem] leading-[1.52] text-[var(--color-text-secondary)] [text-wrap:pretty] sm:mt-4 sm:text-[1.0625rem]">
                Wpisz adres{' '}
                <span
                  key={citySwitchTick > 0 ? city.id : 'initial'}
                  className={
                    citySwitchTick > 0
                      ? 'animate-city-text inline-block font-medium text-[var(--color-text-strong)]'
                      : 'inline-block font-medium text-[var(--color-text-strong)]'
                  }
                >
                  {city.locative}
                </span>{' '}
                i&nbsp;zobacz, dokąd dotrzesz w&nbsp;15&nbsp;minut pieszo lub rowerem.
              </p>

              <div ref={wrapRef} className="animate-hero-3 relative z-30 mt-6 w-full text-start sm:mt-7">
                <div className="surface-floating rounded-[22px] p-2 sm:rounded-[24px] sm:p-2.5">
                  <div className="relative mb-2 grid w-full grid-cols-2 rounded-[14px] bg-[var(--color-surface-muted)] p-1 sm:inline-grid sm:w-auto">
                    <span
                      aria-hidden="true"
                      className="surface-segment pointer-events-none absolute bottom-1 left-1 top-1 w-[calc(50%-4px)] rounded-[10px] transition-transform duration-250 ease-[var(--ease-spring)]"
                      style={{ transform: mode === 'bike' ? 'translateX(100%)' : 'translateX(0%)' }}
                    />
                    <button
                      type="button"
                      aria-pressed={mode === 'walk'}
                      onClick={() => {
                        haptic('tick');
                        onChangeMode('walk');
                      }}
                      className={`relative z-10 flex min-h-[40px] items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] px-3 text-[0.8125rem] font-semibold transition-colors duration-150 sm:min-h-[38px] sm:px-4 ${
                        mode === 'walk'
                          ? 'text-[var(--color-text-strong)]'
                          : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-strong)]'
                      }`}
                    >
                      <Footprints className="h-4 w-4 shrink-0" strokeWidth={1.85} aria-hidden="true" />
                      <span>Pieszo</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={mode === 'bike'}
                      onClick={() => {
                        haptic('tick');
                        onChangeMode('bike');
                      }}
                      className={`relative z-10 flex min-h-[40px] items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] px-3 text-[0.8125rem] font-semibold transition-colors duration-150 sm:min-h-[38px] sm:px-4 ${
                        mode === 'bike'
                          ? 'text-[var(--color-text-strong)]'
                          : 'text-[var(--color-text-secondary)] hover:text-[var(--color-text-strong)]'
                      }`}
                    >
                      <Bike className="h-4 w-4 shrink-0" strokeWidth={1.85} aria-hidden="true" />
                      <span>Rower</span>
                    </button>
                  </div>

                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    {/* Mobile opens a top-pinned full-screen search sheet so suggestions stay above the virtual keyboard */}
                    <button
                      type="button"
                      onClick={() => {
                        haptic('tap');
                        setMobileSearchOpen(true);
                      }}
                      className="pressable flex min-h-[48px] w-full items-center gap-2.5 rounded-[14px] border border-[var(--color-border-subtle)] bg-[var(--color-surface-subtle)] px-3 text-start sm:hidden"
                    >
                      <Search
                        className="h-4.5 w-4.5 shrink-0 text-[var(--color-text-secondary)]"
                        strokeWidth={1.85}
                        aria-hidden="true"
                      />
                      <span
                        key={citySwitchTick > 0 && !trimmed ? city.id : 'static'}
                        className={`min-w-0 flex-1 truncate text-base text-[var(--color-text-secondary)] ${
                          citySwitchTick > 0 && !trimmed ? 'animate-city-text' : ''
                        }`}
                      >
                        {trimmed || city.placeholder}
                      </span>
                    </button>

                    <div className="hidden min-h-[48px] min-w-0 flex-1 items-center rounded-[14px] border border-[var(--color-border-subtle)] bg-[var(--color-surface-subtle)] px-3 has-[input:focus-visible]:border-[var(--color-focus)] has-[input:focus-visible]:bg-[var(--color-surface)] has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-[var(--color-focus)] sm:flex">
                      <label htmlFor={inputId} className="sr-only">
                        Wpisz adres startowy {city.locative}
                      </label>
                      <Search
                        className="h-4.5 w-4.5 shrink-0 text-[var(--color-text-secondary)]"
                        strokeWidth={1.85}
                        aria-hidden="true"
                      />
                      <div className="relative min-w-0 flex-1">
                        {query.length === 0 && (
                          <span
                            key={citySwitchTick > 0 ? city.id : 'initial'}
                            aria-hidden="true"
                            className={`pointer-events-none absolute inset-y-0 inset-x-0 flex items-center truncate px-2.5 text-base font-normal text-[var(--color-text-secondary)] select-none ${
                              citySwitchTick > 0 ? 'animate-city-text' : ''
                            }`}
                          >
                            {city.placeholder}
                          </span>
                        )}
                        <input
                          ref={inputRef}
                          id={inputId}
                          type="text"
                          inputMode="search"
                          autoComplete="off"
                          spellCheck={false}
                          role="combobox"
                          aria-autocomplete="list"
                          aria-expanded={showDesktopList}
                          aria-controls={listboxId}
                          aria-activedescendant={
                            showDesktopList && activeIndex >= 0
                              ? `${listboxId}-opt-${activeIndex}`
                              : undefined
                          }
                          value={query}
                          onFocus={() => setDropdownOpen(true)}
                          onChange={(e) => {
                            setQuery(e.target.value);
                            setDropdownOpen(true);
                          }}
                          onKeyDown={handleKeyDown}
                          placeholder={city.placeholder}
                          className="relative z-10 w-full min-w-0 bg-transparent px-2.5 py-2 text-base font-normal text-[var(--color-text-strong)] placeholder:text-transparent focus-visible:outline-none"
                        />
                      </div>
                      {searching ? (
                        <Loader2
                          className="h-4 w-4 shrink-0 animate-spin text-[var(--color-text-secondary)]"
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
                            aria-label="Wyczyść adres"
                            className="pressable flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-strong)]"
                          >
                            <X className="h-4 w-4" strokeWidth={1.85} aria-hidden="true" />
                          </button>
                        )
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={!isReady}
                      onClick={handlePrimarySubmit}
                      className="group pressable flex min-h-[48px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-[14px] bg-[var(--color-accent-solid)] px-5 text-[0.9375rem] font-semibold text-[var(--color-text-inverse)] hover:bg-[var(--color-accent-solid-hover)] disabled:opacity-60"
                    >
                      {!isReady ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} aria-hidden="true" />
                          <span>Ładowanie…</span>
                        </>
                      ) : (
                        <>
                          <span>{trimmed.length >= 2 ? 'Sprawdź zasięg' : 'Otwórz mapę'}</span>
                          <ArrowRight
                            className="h-4 w-4 shrink-0 transition-transform duration-150 ease-out group-hover:translate-x-[2.5px] motion-reduce:transform-none"
                            strokeWidth={2}
                            aria-hidden="true"
                          />
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {showDesktopList && (
                  <div className="surface-dialog animate-popover scroll-contain absolute inset-x-0 top-full z-40 mt-2 hidden max-h-[min(46dvh,296px)] overflow-y-auto rounded-[18px] p-1.5 sm:block">
                    {results.length === 0 && !searching ? (
                      <div className="px-3 py-3 text-sm text-[var(--color-text-body)]">
                        Brak wyników dla „{trimmed}” {city.locative}.{' '}
                        <button
                          type="button"
                          onClick={() => {
                            setQuery('');
                            clearResults();
                            inputRef.current?.focus();
                          }}
                          className="font-semibold text-[var(--color-accent-text)] underline"
                        >
                          Wyczyść szukanie
                        </button>
                      </div>
                    ) : (
                      <ul id={listboxId} role="listbox" aria-label="Podpowiedzi adresów">
                        {results.map((item, idx) => (
                          <li
                            key={`${item.label}-${idx}`}
                            id={`${listboxId}-opt-${idx}`}
                            role="option"
                            aria-selected={activeIndex === idx}
                          >
                            <button
                              type="button"
                              onMouseEnter={() => setActiveIndex(idx)}
                              onClick={() => commitLocation(item.lon, item.lat, item.label)}
                              className={`flex min-h-[48px] w-full items-center gap-2.5 rounded-[12px] px-3 py-2 text-start transition-colors duration-150 ${
                                activeIndex === idx
                                  ? 'bg-[var(--color-surface-hover)]'
                                  : 'hover:bg-[var(--color-surface-hover)]'
                              }`}
                            >
                              <MapPin
                                className="h-4 w-4 shrink-0 text-[var(--color-accent-text)]"
                                strokeWidth={1.85}
                                aria-hidden="true"
                              />
                              <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm font-semibold text-[var(--color-text-strong)]">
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
                      <p className="mt-1 border-t border-[var(--color-border-subtle)] px-3 pb-1 pt-2 text-[0.75rem] text-[var(--color-text-secondary)]">
                        Wyszukiwanie lokalne - nazwy ulic i&nbsp;dzielnic {city.genitive}
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div className="animate-hero-4 relative z-10 mt-6 flex w-full flex-wrap items-center justify-center gap-1.5 sm:mt-7">
                <span className="mb-0.5 w-full text-center text-[0.75rem] font-medium text-[var(--color-text-secondary)] sm:mb-0 sm:me-1 sm:w-auto sm:text-[0.8125rem]">
                  Szybki start:
                </span>
                {city.presets.map((preset, idx) => (
                  <button
                    key={`${city.id}-${preset.id}`}
                    type="button"
                    disabled={!isReady}
                    onClick={() => commitLocation(preset.lon, preset.lat, preset.name)}
                    style={
                      citySwitchTick > 0
                        ? { animationDelay: `${idx * 24}ms` }
                        : undefined
                    }
                    className={`surface-control pressable inline-flex min-h-[38px] items-center whitespace-nowrap rounded-full px-3.5 text-[0.8125rem] font-medium text-[var(--color-text-strong)] hover:bg-[var(--color-surface-subtle)] disabled:opacity-80 ${
                      citySwitchTick > 0 ? 'animate-city-chip' : ''
                    }`}
                  >
                    {preset.shortLabel}
                  </button>
                ))}
              </div>
            </div>
          </section>

          {/* Below-the-fold highlights on mobile; flows cleanly below presets on desktop */}
          <div className="mx-auto w-full max-w-[660px] pb-8 pt-2 sm:pb-10 sm:pt-0">
            <ul className="animate-hero-4 relative z-10 grid w-full grid-cols-1 gap-4 border-t border-[var(--color-border-subtle)] pt-7 text-start sm:grid-cols-3 sm:gap-6 sm:pt-6">
              <li className="flex items-start gap-3 sm:flex-col sm:gap-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-accent-subtle)] text-[var(--color-accent-text)]">
                  <Clock className="h-4 w-4" strokeWidth={1.85} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-[0.875rem] font-semibold leading-snug text-[var(--color-text-strong)]">
                    Realna sieć ulic
                  </p>
                  <p className="mt-0.5 text-[0.8125rem] leading-[1.45] text-[var(--color-text-secondary)] [text-wrap:pretty]">
                    Chodniki, drogi rowerowe, schody i&nbsp;ulice jednokierunkowe.
                  </p>
                </div>
              </li>
              <li className="flex items-start gap-3 sm:flex-col sm:gap-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-accent-subtle)] text-[var(--color-accent-text)]">
                  <Trees className="h-4 w-4" strokeWidth={1.85} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-[0.875rem] font-semibold leading-snug text-[var(--color-text-strong)]">
                    8 kategorii miejsc
                  </p>
                  <p className="mt-0.5 text-[0.8125rem] leading-[1.45] text-[var(--color-text-secondary)] [text-wrap:pretty]">
                    Przystanki, parki, sklepy, kawiarnie i&nbsp;porównania obok siebie.
                  </p>
                </div>
              </li>
              <li className="flex items-start gap-3 sm:flex-col sm:gap-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--color-accent-subtle)] text-[var(--color-accent-text)]">
                  <Film className="h-4 w-4" strokeWidth={1.85} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="text-[0.875rem] font-semibold leading-snug text-[var(--color-text-strong)]">
                    Eksport MP4 i&nbsp;GIF
                  </p>
                  <p className="mt-0.5 text-[0.8125rem] leading-[1.45] text-[var(--color-text-secondary)] [text-wrap:pretty]">
                    Zapisz animację w&nbsp;16:9, 1:1 lub 9:16.
                  </p>
                </div>
              </li>
            </ul>
          </div>

          <footer className="relative z-10 mx-auto mt-auto w-full max-w-5xl shrink-0 border-t border-[var(--color-border-subtle)] pt-6 md:pt-5">
            <div className="flex flex-col items-center gap-5 md:flex-row md:items-center md:justify-between md:gap-4">
              <div className="flex flex-col items-center gap-1.5 text-center md:flex-row md:gap-3 md:text-start">
                <BrandLockup size="md" />
                <span className="text-[0.875rem] text-[var(--color-text-secondary)]">
                  © {currentYear}{' '}
                  <a
                    href={BUILD_INFO.authorUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium text-[var(--color-text-body)] hover:text-[var(--color-text-strong)] hover:underline"
                  >
                    {BUILD_INFO.authorName}
                  </a>
                </span>
              </div>

              <nav
                aria-label="Linki i źródła danych"
                className="grid w-full max-w-[360px] grid-cols-2 gap-2 text-[0.8125rem] font-medium text-[var(--color-text-secondary)] md:flex md:w-auto md:max-w-none md:flex-wrap md:items-center md:gap-x-4 md:gap-y-2"
              >
                <a
                  href={BUILD_INFO.authorUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="pressable inline-flex min-h-[42px] items-center justify-center gap-1 rounded-[12px] bg-[var(--color-surface)]/80 px-3 text-[var(--color-text-body)] shadow-[0_0_0_1px_var(--color-border-subtle)] transition-colors duration-150 hover:text-[var(--color-text-strong)] md:min-h-[32px] md:rounded-none md:bg-transparent md:px-0 md:text-[var(--color-text-secondary)] md:shadow-none md:hover:underline"
                >
                  <span>jakubpacocha.com</span>
                  <ArrowUpRight className="h-3.5 w-3.5 shrink-0 opacity-70" strokeWidth={1.85} aria-hidden="true" />
                </a>
                <a
                  href={BUILD_INFO.repoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="pressable inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-[12px] bg-[var(--color-surface)]/80 px-3 text-[var(--color-text-body)] shadow-[0_0_0_1px_var(--color-border-subtle)] transition-colors duration-150 hover:text-[var(--color-text-strong)] md:min-h-[32px] md:rounded-none md:bg-transparent md:px-0 md:text-[var(--color-text-secondary)] md:shadow-none md:hover:underline"
                >
                  <GitHubIcon className="h-3.5 w-3.5 shrink-0" />
                  <span>GitHub</span>
                </a>
                <a
                  href="https://www.openstreetmap.org/copyright"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="pressable inline-flex min-h-[42px] items-center justify-center rounded-[12px] bg-[var(--color-surface)]/80 px-3 text-[var(--color-text-body)] shadow-[0_0_0_1px_var(--color-border-subtle)] transition-colors duration-150 hover:text-[var(--color-text-strong)] md:min-h-[32px] md:rounded-none md:bg-transparent md:px-0 md:text-[var(--color-text-secondary)] md:shadow-none md:hover:underline"
                >
                  © OpenStreetMap
                </a>
                <a
                  href="https://photon.komoot.io/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="pressable inline-flex min-h-[42px] items-center justify-center rounded-[12px] bg-[var(--color-surface)]/80 px-3 text-[var(--color-text-body)] shadow-[0_0_0_1px_var(--color-border-subtle)] transition-colors duration-150 hover:text-[var(--color-text-strong)] md:min-h-[32px] md:rounded-none md:bg-transparent md:px-0 md:text-[var(--color-text-secondary)] md:shadow-none md:hover:underline"
                >
                  Photon
                </a>
              </nav>

              <div className="surface-control inline-flex items-center overflow-hidden rounded-full text-[0.75rem] font-medium tabular-nums text-[var(--color-text-secondary)]">
                <a
                  href={BUILD_INFO.releaseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={releaseTooltip}
                  aria-label={releaseTooltip}
                  className="inline-flex min-h-[34px] items-center whitespace-nowrap pl-3.5 pr-2.5 font-semibold text-[var(--color-text-body)] transition-colors duration-150 hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-text-strong)] md:min-h-[32px] md:pl-3 md:pr-2"
                >
                  {BUILD_INFO.releaseTag}
                </a>
                <span className="h-3.5 w-px bg-[var(--color-border-subtle)]" aria-hidden="true" />
                <a
                  href={BUILD_INFO.commitUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={commitTooltip}
                  aria-label={commitTooltip}
                  className="inline-flex min-h-[34px] items-center gap-1.5 whitespace-nowrap pl-2.5 pr-3.5 transition-colors duration-150 hover:bg-[var(--color-surface-subtle)] hover:text-[var(--color-text-strong)] md:min-h-[32px] md:pl-2 md:pr-3"
                >
                  <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0" strokeWidth={1.85} aria-hidden="true" />
                  <span>{BUILD_INFO.commitShort}</span>
                </a>
              </div>
            </div>
          </footer>
        </div>
      </div>

      {/* Top-pinned native mobile search sheet: keeps input and suggestions cleanly above the virtual keyboard */}
      {isOpen && mobileSearchOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Wyszukaj adres ${city.locative}`}
          className="animate-mode-swap fixed inset-0 z-50 flex h-[100dvh] flex-col bg-[var(--color-surface)] sm:hidden"
          style={{
            paddingTop: 'max(10px, env(safe-area-inset-top))',
            paddingBottom: 'max(10px, env(safe-area-inset-bottom))',
          }}
        >
          <div className="flex items-center gap-2 border-b border-[var(--color-border-subtle)] px-3 pb-2.5">
            <button
              type="button"
              onClick={() => {
                haptic('tap');
                setMobileSearchOpen(false);
              }}
              aria-label="Zamknij wyszukiwanie"
              className="pressable flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--color-text-body)] active:bg-[var(--color-surface-hover)]"
            >
              <ArrowLeft className="h-5 w-5" strokeWidth={1.9} aria-hidden="true" />
            </button>

            <div className="flex min-h-[44px] min-w-0 flex-1 items-center rounded-full bg-[var(--color-surface-muted)] px-3.5">
              <label htmlFor={mobileInputId} className="sr-only">
                Wpisz adres startowy {city.locative}
              </label>
              <input
                ref={mobileInputRef}
                id={mobileInputId}
                type="text"
                inputMode="search"
                autoComplete="off"
                spellCheck={false}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Wpisz ulicę lub osiedle…"
                className="min-w-0 flex-1 bg-transparent py-2 text-base font-normal text-[var(--color-text-strong)] placeholder:text-[var(--color-text-secondary)] focus-visible:outline-none"
              />
              {searching ? (
                <Loader2
                  className="h-4 w-4 shrink-0 animate-spin text-[var(--color-text-secondary)]"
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
                    aria-label="Wyczyść adres"
                    className="pressable flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--color-text-secondary)]"
                  >
                    <X className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
                  </button>
                )
              )}
            </div>
          </div>

          <div className="scroll-contain flex-1 overflow-y-auto px-3 py-2.5">
            {trimmed.length >= 2 ? (
              results.length === 0 && !searching ? (
                <div className="rounded-[16px] bg-[var(--color-surface-subtle)] px-4 py-4 text-sm text-[var(--color-text-body)]">
                  Brak wyników dla „{trimmed}” {city.locative}.{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      clearResults();
                      mobileInputRef.current?.focus();
                    }}
                    className="font-semibold text-[var(--color-accent-text)] underline"
                  >
                    Wyczyść
                  </button>
                </div>
              ) : (
                <ul role="listbox" aria-label="Podpowiedzi adresów" className="divide-y divide-[var(--color-border-subtle)]">
                  {results.map((item, idx) => (
                    <li key={`${item.label}-${idx}`} role="option" aria-selected={activeIndex === idx}>
                      <button
                        type="button"
                        onClick={() => commitLocation(item.lon, item.lat, item.label)}
                        className="pressable flex min-h-[54px] w-full items-center gap-3 px-2 py-2.5 text-start active:bg-[var(--color-surface-hover)]"
                      >
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-subtle)] text-[var(--color-accent-text)]">
                          <MapPin className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[0.9375rem] font-semibold text-[var(--color-text-strong)]">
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
              )
            ) : (
              <div>
                <p className="px-2 pb-2 text-[0.75rem] font-semibold uppercase tracking-[0.04em] text-[var(--color-text-secondary)]">
                  Szybki start {city.locative}
                </p>
                <div className="divide-y divide-[var(--color-border-subtle)]">
                  {city.presets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={!isReady}
                      onClick={() => commitLocation(preset.lon, preset.lat, preset.name)}
                      className="pressable flex min-h-[52px] w-full items-center gap-3 px-2 py-2 text-start active:bg-[var(--color-surface-hover)] disabled:opacity-50"
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--color-surface-muted)] text-[var(--color-text-body)]">
                        <MapPin className="h-4 w-4" strokeWidth={1.85} aria-hidden="true" />
                      </span>
                      <span className="text-[0.9375rem] font-medium text-[var(--color-text-strong)]">
                        {preset.name}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {trimmed.length >= 2 && !photonAvailable && (
              <p className="mt-2 border-t border-[var(--color-border-subtle)] px-2 pt-2.5 text-[0.75rem] text-[var(--color-text-secondary)]">
                Wyszukiwanie lokalne - nazwy ulic i&nbsp;dzielnic {city.genitive}
              </p>
            )}
          </div>
        </div>
      )}
    </>
  );
});
