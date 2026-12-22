<div align="center">
  <br />
  <img src="apps/web/public/readme-logo.svg" alt="w kwadrans" height="72" />
  <p><strong>Sprawdź, dokąd dotrzesz w 15 minut pieszo lub rowerem w 10 polskich miastach - albo policz dostępność dla dowolnego miejsca na świecie w Pythonie, R, QGIS i Ruście.</strong></p>

  <p>
    <a href="README.md">English</a> &nbsp;·&nbsp; <strong>Polski</strong>
  </p>

  <p>
    <a href="https://wkwadrans.jakubpacocha.com">
      <img src="https://img.shields.io/badge/aplikacja-wkwadrans.jakubpacocha.com-1A59D4" alt="Otwórz aplikację" />
    </a>
    <a href="https://pypi.org/project/wkwadrans/">
      <img src="https://img.shields.io/pypi/v/wkwadrans?label=PyPI&color=1A59D4" alt="Wersja na PyPI" />
    </a>
    <a href="https://jpacoch.r-universe.dev/wkwadrans">
      <img src="https://jpacoch.r-universe.dev/badges/wkwadrans" alt="Wersja na r-universe" />
    </a>
    <a href="https://github.com/JPacoch/wkwadrans/releases">
      <img src="https://img.shields.io/github/v/release/JPacoch/wkwadrans?display_name=tag&label=wydanie&color=1A59D4" alt="Najnowsze wydanie" />
    </a>
    <a href="LICENSE">
      <img src="https://img.shields.io/github/license/JPacoch/wkwadrans?label=licencja&color=158638" alt="Licencja MIT" />
    </a>
  </p>
</div>

---

## O aplikacji webowej

**w kwadrans** to interaktywna mapa miasta 15-minutowego obejmująca **10 polskich miast**: Bydgoszcz, Warszawę, Kraków, Wrocław, Poznań, Trójmiasto (Gdańsk, Sopot, Gdynia), Łódź, Szczecin, Lublin i Białystok. Wpisz adres albo kliknij dowolny punkt na mapie, aby zobaczyć, jak zasięg spaceru lub jazdy rowerem rozchodzi się po prawdziwych ulicach, chodnikach, ścieżkach i kładkach.

W kilka sekund sprawdzisz, ile przystanków, parków, sklepów, aptek czy kawiarni masz w zasięgu kwadransa od domu, pracy lub nowego mieszkania.

### Co potrafi aplikacja

- Przełączaj się jednym kliknięciem między 10 polskimi miastami (z bezpośrednimi adresami `/warszawa`, `/krakow`, `/trojmiasto` itd.).
- Wybierz dowolną ulicę, plac lub dzielnicę, kliknij prosto na mapę albo skorzystaj z gotowych punktów startowych.
- Przełączaj się między spacerem a jazdą rowerem.
- Przeglądaj 8 kategorii miejsc (przystanki, parki i zieleń, sklepy spożywcze, apteki, kawiarnie, restauracje, place zabaw, piekarnie) lub tryb **Bez punktów**, rysujący wyłącznie sieć dostępnych ulic.
- Włącz tryb **Porównaj**, aby zestawić dwie kategorie obok siebie, na przykład *Przystanki* i *Parki*.
- Wybierz jeden z trzech stylów mapy: *Jasna*, *Minimal* lub *Ciemna*.
- Pobierz animację jako **MP4** lub **GIF** w formacie `16:9`, `1:1` albo `9:16`, lub skopiuj link ze swoim widokiem.

### Prywatność i hosting

Całość działa w przeglądarce na telefonie i komputerze, bez zakładania konta i bez śledzenia lokalizacji. Aplikacja jest hostowana na platformie **Vercel** i aktualizuje się automatycznie przy nowych zmianach w repozytorium.

---

## Narzędzia GIS (Python, R, QGIS, Rust)

W tym samym repozytorium rozwijamy otwarty ekosystem dla specjalistów GIS i urbanistów oparty na wspólnym formacie binarnym [`WKWG`](docs/format-wkwg.md):

- **Pakiet Python (`wkwadrans` na [PyPI](https://pypi.org/project/wkwadrans/))** - [`packages/python/README.md`](packages/python/README.md): `pip install wkwadrans` - izochrony, zasięgi sieciowe, równoległy scoring tysięcy punktów, własne warstwy POI, macierze czasów przejścia i eksport do GeoPackage (`.gpkg`) dla **dowolnego miasta lub pliku SHP/GPKG na świecie**.
- **Pakiet R (`wkwadrans` na [r-universe](https://jpacoch.r-universe.dev/wkwadrans))** - [`packages/r/README.md`](packages/r/README.md): symetryczne API dla użytkowników R i `sf` z gotowymi binarkami (Windows, macOS, Linux) oraz przygotowane pod CRAN.
- **Wtyczka QGIS (`w kwadrans` dla QGIS 3.28+ i 4.0+)** - [`packages/qgis/README.md`](packages/qgis/README.md): 4 algorytmy Processing Toolbox, interaktywny panel klikania na mapie, automatyczne stylowanie i animacja Temporal Controller, działająca od razu bez zależności (z automatycznym przyspieszeniem Rust).
- **Rdzeń Rust (`wkwadrans-core`)** - [`crates/wkwadrans-core/README.md`](crates/wkwadrans-core/README.md): szybki silnik trasowania CSR + natywny parser `.osm.pbf`.

---

## Źródła danych

- Mapa, sieć ulic i miejsca: [OpenStreetMap](https://www.openstreetmap.org/copyright) (licencja ODbL).
- Wyszukiwarka adresów w aplikacji: [Photon](https://photon.komoot.io/) wspomagany lokalną bazą ulic i dzielnic każdego miasta.

## Współpraca

Zauważyłeś błąd, masz pomysł na ulepszenie albo chcesz dodać kolejne miasto? Zajrzyj do [CONTRIBUTING.md](CONTRIBUTING.md) lub otwórz zgłoszenie w zakładce [Issues](https://github.com/JPacoch/wkwadrans/issues). W repozytorium obowiązuje [Kodeks postępowania](CODE_OF_CONDUCT.md).

## Licencja i autor

Projekt dostępny jest na licencji [MIT](LICENSE). Autor: [Jakub Pacocha](https://www.jakubpacocha.com/).
