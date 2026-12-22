# w kwadrans - Web App

Interactive 15-minute city accessibility web app covering 10 Polish cities, running 100% client-side with Vite, React 19, TypeScript, Tailwind CSS, Canvas 2D, and Web Workers.

Live deployment: [wkwadrans.jakubpacocha.com](https://wkwadrans.jakubpacocha.com)

## Local Development

Requires [Bun](https://bun.sh/).

```bash
cd apps/web
bun install
bun run dev
```

## Testing & Production Build

```bash
cd apps/web
bun run typecheck
bun run test
bun run build
```

## Rebuilding City Datasets (OpenStreetMap)

The offline pipeline [`scripts/build_data.py`](scripts/build_data.py) uses PEP 723 inline dependencies - run it directly with [uv](https://docs.astral.sh/uv/) (no separate virtual environment needed):

```bash
cd apps/web
uv run scripts/build_data.py --city bydgoszcz
uv run scripts/build_data.py --city warszawa,krakow
uv run scripts/build_data.py --city all
```

Generated assets are written to `apps/web/public/data/<city>/` (`graph-walk.bin.gz`, `graph-bike.bin.gz`, `pois.json`, `basemap.json`, `streets.json`).

## Deployment (Vercel)

Deployed automatically via [`vercel.json`](vercel.json) with Vercel **Root Directory** set to `apps/web`. Web releases are tagged as `vX.Y.Z` (e.g. `v0.2.0`), triggering [`.github/workflows/release.yml`](../../.github/workflows/release.yml) and updating the version badge in the footer.
