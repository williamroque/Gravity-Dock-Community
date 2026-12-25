# Contributing to Gravity Dock Community

All submissions go through automated schema and safety validation before merge.

## Themes (`themes/<id>/theme.json`)
- Folder name must match `id` (`^[a-z0-9-]+$`).
- Use declarative CSS custom properties (`--*`) only; no `url()`, `@import`, `expression()`, `;`, `{`, or `}`.
- Include 4 valid hex colors in `previewSwatches`.

## Snippet Packs (`snippets/<id>/pack.json`)
- Must conform to `gravity-dock-snippet-pack` schema v1.
- Static snippets (`templateType: "static"`) are fast-tracked once CI passes.
- Script snippets (`templateType: "script"`) require manual maintainer review.

## Stamp Packs (`stamps/<id>/`)
- Folder name must match `manifest.json`'s `id`.
- SVGs must be `<= 512 KB` and `<= 2000` elements with no `<script>`, `<foreignObject>`, `<iframe>`, `<animate*>`, `on*` attributes, or external URLs.

## Packages (`packages/<id>.json`)
- Packages stay in their own open-source GitHub repositories and must declare an SPDX license (`MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, or `MPL-2.0`).
- Pointer files must pin a 40-character `commit` SHA and list all required `permissions[]`.
- CI builds `.gdpkg` reproducibly from source, audits dependencies, and scans `window.gravityDock.*` calls against declared permissions.
- All PRs touching `packages/` require maintainer approval.
