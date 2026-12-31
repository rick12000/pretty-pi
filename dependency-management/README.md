# Dependency & License Management

This directory holds repeatable, zero-external-dependency scripts for keeping **Pretty Pi**'s pinned dependencies, license compatibility checks, and third-party notices in sync.

## Two-Tier Licensing Policy

Pretty Pi is licensed under the **[MIT License](../LICENSE)** and distinguishes two dependency tiers:

| Tier | Scope | Policy | Output Location |
| --- | --- | --- | --- |
| **Tier 1 — Bundled & Distributed** | Everything embedded in the repository, Vite client bundle (`dist/`), or Node.js runtime (`dependencies`, fonts, icons, media) | **Strictly permissive open source** (`MIT`, `Apache-2.0`, `BSD-2/3-Clause`, `ISC`, `0BSD`, `BlueOak-1.0.0`, `Unlicense`, `CC0-1.0`) plus `OFL-1.1` for bundled web fonts. Zero copyleft or incompatible licenses allowed. | `notices/assets/`, `notices/npm-production/`, `notices/NOTICE.txt` |
| **Tier 2 — Referenced, Build & Docs (Not Bundled)** | `devDependencies`, Python/Sphinx docs toolchain (`docs/requirements.txt`), and external runtime tools/optional Pi packages referenced by name | Permissive preferred; small deviations (e.g., `MPL-2.0` build tools or `docutils` in Sphinx docs) may be permitted only when not bundled into runtime output and explicitly recorded in `check-licenses.mjs` and `notices/NOTICE.txt`. | `notices/npm-dev/`, `notices/python-docs/`, `notices/NOTICE.txt` |

---

## Scripts Overview

| Script | Command | Purpose |
| --- | --- | --- |
| `verify-pins.mjs` | `npm run deps:verify-pins` | Fails if any entry in `package.json` (`dependencies`, `devDependencies`, `overrides`) or `docs/requirements.txt` uses an unpinned range (`^`, `~`, `>=`, `*`) or disagrees with `package-lock.json`. |
| `extract-python-licenses.py` | `.venv/bin/python` (macOS/Linux) or `.venv\Scripts\python.exe` (Windows) + `dependency-management/extract-python-licenses.py` | Uses Python's stdlib `importlib.metadata` to extract exact versions and verbatim `.dist-info` license files from the docs virtualenv into `notices/python-docs/LICENSES.txt` and `manifest.json`. |
| `generate-notices.mjs` | `npm run licenses:generate` | Extracts verbatim `LICENSE*`, `NOTICE*`, `CopyrightNotice*`, `ThirdPartyNotice*`, and nested `LICENSES/*` files from `node_modules` into consolidated per-stack `LICENSES.txt` + `manifest.json` files under `notices/npm-production/` and `notices/npm-dev/`, populates `notices/assets/`, incorporates `notices/python-docs/manifest.json`, and regenerates `notices/NOTICE.txt`. |
| `check-licenses.mjs` | `npm run licenses:check` | Enforces the Tier 1 license allowlist, checks Tier 2 deviations against the audited exception list, and verifies `notices/NOTICE.txt` and every per-stack `LICENSES.txt` & `manifest.json` is in sync with `package-lock.json`. |

---

## End-to-End Update Workflow

### Adding or Upgrading an npm Dependency

1. Install the exact version with `--save-exact` (never `^` or `~`):
   ```bash
   npm install --save-exact <package>@<version>
   # or for build/test tooling:
   npm install --save-dev --save-exact <package>@<version>
   ```
2. Verify all pins and lockfile integrity:
   ```bash
   npm run deps:verify-pins
   ```
3. Regenerate all notices and per-stack extracted license files:
   ```bash
   npm run licenses:generate
   ```
4. Run license compliance, security audit, typecheck, tests, and build:
   ```bash
   npm run licenses:check
   npm audit
   npm run typecheck
   npm test
   npm run build
   ```
5. Commit `package.json`, `package-lock.json`, and the updated `notices/` files together.

### Updating Python Documentation Dependencies

1. Update exact `==` pins in `docs/requirements.txt` and install into `.venv`:
   ```bash
   # macOS / Linux
   .venv/bin/python -m pip install -r docs/requirements.txt

   # Windows (PowerShell)
   .venv\Scripts\python.exe -m pip install -r docs/requirements.txt
   ```
2. Re-extract Python documentation licenses and regenerate `notices/NOTICE.txt`:
   ```bash
   # macOS / Linux
   .venv/bin/python dependency-management/extract-python-licenses.py

   # Windows (PowerShell)
   .venv\Scripts\python.exe dependency-management/extract-python-licenses.py

   npm run licenses:generate
   npm run deps:verify-pins
   npm run licenses:check
   ```

---

## Manual Verification Steps (Not Automated)

Automated scripts read package manifests and lockfiles, but several compliance checks **must be performed manually** whenever relevant files change:

1. **Binary & Media Assets (`src/assets/`, `public/`, `src/pet/assets/`):**
   - Whenever adding or replacing images, icons, audio, or sprites, verify provenance and license terms manually.
   - Update the asset inventory in `generate-notices.mjs` (`generateAssetsFolder`) and add any third-party license file to `notices/assets/`.
2. **Embedded Sub-Assets Inside npm Packages (e.g., Fonts inside Libraries):**
   - Some npm packages declare a single license in `package.json` while bundling sub-assets under another license (for example, `katex` declares `MIT` for its JS/CSS code while bundling math web fonts under `OFL-1.1`).
   - Whenever adding a UI, math, diagram, or font-bearing package, inspect its installed `dist/` or `fonts/` directory for embedded fonts, icons, or vendored code and document them in `notices/assets/` if needed.
3. **Packages Whose npm Tarballs Omit a `LICENSE` File:**
   - `generate-notices.mjs` flags these with `licenseSource: "synthesized-from-spdx"` and attaches the canonical SPDX text matching `package.json`.
   - On major version bumps of those packages, spot-check their upstream GitHub repository to confirm the declared SPDX license has not changed.
4. **Referenced External Runtimes & Optional Pi Integrations:**
   - If Pretty Pi adds code referencing a new external CLI tool, inference server, or optional Pi extension/package by name, manually update Section `2.3` in `generate-notices.mjs` and regenerate `notices/NOTICE.txt`.
5. **Tier 2 License Exceptions:**
   - If `npm run licenses:check` fails on a newly introduced non-permissive license in `devDependencies` or `docs/requirements.txt`, confirm the package is strictly non-bundled (never shipped in `dist/` or `dist-server/`) before deciding whether to replace it or add an audited entry to `TIER2_NPM_EXCEPTIONS` / `TIER2_PYTHON_EXCEPTIONS` in `check-licenses.mjs` and Section `2.4` of `generate-notices.mjs`.
6. **Reproducible Install Discipline:**
   - Always build and test releases from a clean `npm ci` install so `node_modules/` matches `package-lock.json` and `notices/NOTICE.txt` byte-for-byte.
