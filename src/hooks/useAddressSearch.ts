import { useEffect, useState } from 'react';
import { searchAddress, searchLocalPlaces } from '../services/geocoder';
import type { CityConfig, DistrictCentroid, GeocoderResult, StreetRecord } from '../types/geo';

export function useAddressSearch(
  query: string,
  city: CityConfig,
  streets: readonly StreetRecord[],
  districts: readonly DistrictCentroid[],
) {
  const [results, setResults] = useState<GeocoderResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [photonAvailable, setPhotonAvailable] = useState(true);
  const [activeIndex, setActiveIndex] = useState(-1);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setSearching(false);
      setActiveIndex(-1);
      return;
    }

    const localNow = searchLocalPlaces(trimmed, streets, districts, 6, city);
    setResults(localNow);
    setActiveIndex(localNow.length > 0 ? 0 : -1);

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const res = await searchAddress(trimmed, city, streets, districts, controller.signal);
        if (!controller.signal.aborted) {
          setResults(res.results);
          setPhotonAvailable(res.photonAvailable);
          setActiveIndex(res.results.length > 0 ? 0 : -1);
        }
      } catch (err) {
        if (!(err instanceof DOMException && err.name === 'AbortError')) {
          setPhotonAvailable(false);
        }
      } finally {
        if (!controller.signal.aborted) {
          setSearching(false);
        }
      }
    }, 220);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, city, streets, districts]);

  return {
    results,
    searching,
    photonAvailable,
    activeIndex,
    setActiveIndex,
    clearResults: () => {
      setResults([]);
      setActiveIndex(-1);
    },
  };
}
