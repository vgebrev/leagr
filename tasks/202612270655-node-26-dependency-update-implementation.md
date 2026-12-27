# Node 26 and dependency update - December 2026

## Overview

Node 24 went into maintenance in October 2026 and Node 26 became LTS. This pass moves every
runtime to 26, takes all available dependency updates except TypeScript 7, and closes a set of
Baileys advisories that `npm audit` does not report.

## What changed

1. **Baileys 7.0.1 → 7.2.4** (exact pin). 7.0.2 fixed three High advisories: forged server
   certificates accepted (GHSA-xq6x-f65q-gm4j), received messages re-sent as our own
   (GHSA-mchp-4q3r-rw7m), remote crashes (GHSA-mpch-h3qj-2v56). No code change needed.
2. **In-range updates** (`npm update --save`), clearing 10 of 12 audit findings. Svelte 5.63
   deprecates `{@const}` and `class:` in runes mode, and `check:ci` fails on warnings, so all uses
   were converted: `{const x = $derived(...)}` (plain for literals and functions) and
   `class={['...', { name: cond }]}`. Done with position-exact edits from Svelte's own AST, not
   `sv migrate`, which has corrupted files here before.
3. **Prettier reformat** from `prettier-plugin-svelte` 4.2. Formatting only.
4. **Majors:** jsdom 31, @testing-library/jest-dom 8, flowbite 5.
5. **Runtime:** `node:26-alpine` (build), `node:26-trixie-slim` (prod-deps and capture),
   `distroless/nodejs26-debian13:nonroot` (runtime), CI and `engines` on 26, playwright-core
   1.66.1. Distroless has no Node 26 image on Debian 12, hence the Debian 13 move; prod-deps moved
   with it so both stages share a glibc. All 8 entries in `.trivyignore.yaml` were deleted: the
   Debian 13 base has none of those findings.

## Verification

- `check:ci`, lint, tests (1620 backend, 371 frontend) and build on Node 26, from a clean `npm ci`;
  type check repeated without `.env.local`, as in CI.
- App image: Trivy 0.70.0 reports 0 High/Critical with no exceptions; sharp round trip works.
- 15 pages in light and dark, `leagr:2.32.4` against the new image on the same data: identical.
  Static page loads only; menus and dialogs are covered by the frontend tests, not by eye.
- A draw video (38.7 s) and teams image rendered end to end by the new capture container.

## Not verified

- A live WhatsApp connection on Baileys 7.2.4.

## Deferred

- **Baileys 7.3.1** - fixes six further Medium/Low advisories. Held by `min-release-age=5` until
  2026-12-30.
- **TypeScript 7** - peers now allow `^7.1`, but svelte-check needs
  `@sveltejs/ts-content-mapper` (0.2.2), and the check then reports 137 errors.
- **`postcss-selector-parser`** via `@tailwindcss/typography` - 2 moderate, build-time only; npm's
  "fix" is a downgrade.
