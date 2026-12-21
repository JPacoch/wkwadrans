## Summary
Briefly describe what this Pull Request changes and why.

## Component
- [ ] Web App (`apps/web`)
- [ ] Rust Core (`crates/wkwadrans-core`)
- [ ] Python Package (`packages/python`)
- [ ] Docs / CI

## Related Issue
Closes #

## Checklist
- [ ] Web changes: `cd apps/web && bun run test && bun run build` pass (Polish UI copy verified on desktop & mobile)
- [ ] Rust changes: `cargo test --manifest-path crates/wkwadrans-core/Cargo.toml --release` passes
- [ ] Python changes: `uv run --directory packages/python --no-sync pytest -v` passes
