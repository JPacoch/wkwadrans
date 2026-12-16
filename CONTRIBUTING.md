# Współpraca przy projekcie „w kwadrans”

Dziękujemy za zainteresowanie projektem! Każda pomoc - od zgłoszenia błędu, przez pomysł na ulepszenie, aż po gotowy Pull Request - jest mile widziana.

## Jak możesz pomóc?

- **Zgłaszanie błędów:** jeśli coś nie działa tak, jak powinno, otwórz zgłoszenie przez szablon [Zgłoszenie błędu](.github/ISSUE_TEMPLATE/bug_report.md).
- **Pomysły na funkcje i kolejne miasta:** opisz swój pomysł w zakładce [Issues](.github/ISSUE_TEMPLATE/feature_request.md).
- **Poprawki i nowe funkcje w kodzie:** utwórz fork repozytorium, wprowadź zmiany na osobnej gałęzi i otwórz Pull Request.

## Uruchomienie lokalne

Projekt korzysta z [Bun](https://bun.sh/) (aplikacja webowa) oraz [uv](https://docs.astral.sh/uv/) (skrypt odświeżający dane OpenStreetMap).

```bash
# 1. Instalacja zależności
bun install

# 2. Uruchomienie serwera deweloperskiego
bun run dev

# 3. Testy i sprawdzenie typów przed wysłaniem zmian
bun run test
bun run build
```

Jeśli chcesz wygenerować na nowo dane mapy Bydgoszczy z OpenStreetMap:

```bash
bun run data:build
```

## Wdrożenia i wydania

- Aplikacja jest wdrażana automatycznie na **Vercel** (konfiguracja w `vercel.json`).
- Nowe wydania na GitHubie tworzą się automatycznie po wypchnięciu taga w formacie `vX.Y.Z` (np. `git tag v1.0.0 && git push origin v1.0.0`). Numer wydania i hash commita wyświetlają się automatycznie w stopce aplikacji.

## Zasady

- Pisz zwięzłe, czytelne commity.
- Dbaj o to, by wszystkie teksty widoczne dla użytkownika były w naturalnym języku polskim.
- Przed otwarciem Pull Requesta upewnij się, że `bun run test` i `bun run build` przechodzą bez błędów.
