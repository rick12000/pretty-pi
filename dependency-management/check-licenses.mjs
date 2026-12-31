#!/usr/bin/env node
/**
 * Enforces Pretty Pi's two-tier license compliance policy and verifies that
 * `notices/` is strictly in sync with `package-lock.json` and on-disk files.
 *
 * Usage:
 *   node dependency-management/check-licenses.mjs
 */

import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");

// Tier 1 (Bundled / Production): strictly permissive open-source + OFL-1.1 fonts only.
const TIER1_ALLOWED_LICENSES = new Set([
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "0BSD",
  "BlueOak-1.0.0",
  "OFL-1.1",
  "Unlicense",
  "CC0-1.0",
]);

// Tier 2 (Dev / Build / Docs): permissive licenses + explicitly audited build/docs exceptions.
const TIER2_NPM_EXCEPTIONS = new Map([
  ["caniuse-lite", new Set(["CC-BY-4.0"])],
  ["lightningcss", new Set(["MPL-2.0"])],
  ["lightningcss-android-arm64", new Set(["MPL-2.0"])],
  ["lightningcss-darwin-arm64", new Set(["MPL-2.0"])],
  ["lightningcss-darwin-x64", new Set(["MPL-2.0"])],
  ["lightningcss-freebsd-x64", new Set(["MPL-2.0"])],
  ["lightningcss-linux-arm-gnueabihf", new Set(["MPL-2.0"])],
  ["lightningcss-linux-arm64-gnu", new Set(["MPL-2.0"])],
  ["lightningcss-linux-arm64-musl", new Set(["MPL-2.0"])],
  ["lightningcss-linux-x64-gnu", new Set(["MPL-2.0"])],
  ["lightningcss-linux-x64-musl", new Set(["MPL-2.0"])],
  ["lightningcss-win32-arm64-msvc", new Set(["MPL-2.0"])],
  ["lightningcss-win32-x64-msvc", new Set(["MPL-2.0"])],
]);

const TIER2_PYTHON_PERMISSIVE_RE =
  /^(MIT|MIT License|BSD|BSD License|BSD-2-Clause|BSD-3-Clause|Apache-2\.0|Apache Software License|ISC|0BSD|CC0-1\.0|Public Domain|Apache-2\.0 OR BSD-2-Clause|0BSD OR CC0-1\.0)$/i;

const TIER2_PYTHON_EXCEPTIONS = new Set(["certifi", "docutils"]);

const errors = [];
const warnings = [];

function readJson(relPath) {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) {
    errors.push(`Missing required file: ${relPath}`);
    return null;
  }
  return JSON.parse(fs.readFileSync(full, "utf8"));
}

function readText(relPath) {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) {
    errors.push(`Missing required file: ${relPath}`);
    return null;
  }
  return fs.readFileSync(full, "utf8");
}

if (!fs.existsSync(path.join(ROOT, "LICENSE"))) {
  errors.push("Missing root LICENSE file.");
}
const noticeText = readText("notices/NOTICE.txt");
const lock = readJson("package-lock.json");
const prodManifest = readJson("notices/npm-production/manifest.json");
const devManifest = readJson("notices/npm-dev/manifest.json");
const assetsManifest = readJson("notices/assets/manifest.json");
const prodLicensesText = readText("notices/npm-production/LICENSES.txt");
const devLicensesText = readText("notices/npm-dev/LICENSES.txt");
const pythonManifest = fs.existsSync(path.join(ROOT, "notices/python-docs/manifest.json"))
  ? readJson("notices/python-docs/manifest.json")
  : null;
const pythonLicensesText = pythonManifest ? readText("notices/python-docs/LICENSES.txt") : null;

if (lock && prodManifest && devManifest) {
  const expectedProd = new Set();
  const expectedDev = new Set();
  for (const [pkgPath, meta] of Object.entries(lock.packages ?? {})) {
    if (!pkgPath) continue;
    const fullDir = path.join(ROOT, pkgPath);
    let name = pkgPath.replace(/^.*node_modules\//, "");
    if (fs.existsSync(path.join(fullDir, "package.json"))) {
      try {
        name = JSON.parse(fs.readFileSync(path.join(fullDir, "package.json"), "utf8")).name || name;
      } catch {
        // fallback
      }
    }
    const key = `${name}@${meta.version}`;
    if (meta.dev) expectedDev.add(key);
    else expectedProd.add(key);
  }

  // Verify Tier 1 (npm production)
  const seenProd = new Set();
  for (const pkg of prodManifest.packages) {
    const key = `${pkg.name}@${pkg.version}`;
    seenProd.add(key);
    if (!TIER1_ALLOWED_LICENSES.has(pkg.license)) {
      errors.push(`Tier 1 policy violation: ${key} has disallowed license "${pkg.license}"`);
    }
    if (prodLicensesText && !prodLicensesText.includes(key)) {
      errors.push(`notices/npm-production/LICENSES.txt is missing entry for ${key}`);
    }
    if (noticeText && !noticeText.includes(key)) {
      errors.push(`notices/NOTICE.txt is missing Tier 1 entry for ${key}`);
    }
  }
  for (const key of expectedProd) {
    if (!seenProd.has(key)) {
      errors.push(`Out-of-date notices/npm-production: missing ${key} from package-lock.json`);
    }
  }
  for (const key of seenProd) {
    if (!expectedProd.has(key)) {
      errors.push(`Out-of-date notices/npm-production: stale ${key} not in package-lock.json`);
    }
  }

  // Verify Tier 2 (npm dev)
  const seenDev = new Set();
  for (const pkg of devManifest.packages) {
    const key = `${pkg.name}@${pkg.version}`;
    seenDev.add(key);
    const allowedByBase = TIER1_ALLOWED_LICENSES.has(pkg.license);
    const allowedByException = TIER2_NPM_EXCEPTIONS.get(pkg.name)?.has(pkg.license) ?? false;
    if (!allowedByBase && !allowedByException) {
      errors.push(
        `Tier 2 unaudited dev license: ${key} has "${pkg.license}" (not in permissive set or TIER2_NPM_EXCEPTIONS)`,
      );
    } else if (!allowedByBase && allowedByException) {
      warnings.push(`Tier 2 audited dev deviation: ${key} (${pkg.license})`);
    }
    if (devLicensesText && !devLicensesText.includes(key)) {
      errors.push(`notices/npm-dev/LICENSES.txt is missing entry for ${key}`);
    }
  }
  for (const key of expectedDev) {
    if (!seenDev.has(key)) {
      errors.push(`Out-of-date notices/npm-dev: missing ${key} from package-lock.json`);
    }
  }
  for (const key of seenDev) {
    if (!expectedDev.has(key)) {
      errors.push(`Out-of-date notices/npm-dev: stale ${key} not in package-lock.json`);
    }
  }
}

if (assetsManifest) {
  for (const asset of assetsManifest.assets) {
    if (!fs.existsSync(path.join(ROOT, asset.licenseFile))) {
      errors.push(`Missing asset license file for "${asset.name}": ${asset.licenseFile}`);
    }
  }
}

if (pythonManifest) {
  for (const pkg of pythonManifest.packages) {
    const isPermissive = TIER2_PYTHON_PERMISSIVE_RE.test(pkg.license);
    const isException = TIER2_PYTHON_EXCEPTIONS.has(pkg.name.toLowerCase());
    if (!isPermissive && !isException) {
      errors.push(
        `Tier 2 unaudited Python docs license: ${pkg.name}==${pkg.version} has "${pkg.license}"`,
      );
    } else if (!isPermissive && isException) {
      warnings.push(`Tier 2 audited Python docs deviation: ${pkg.name}==${pkg.version} (${pkg.license})`);
    }
    const marker = `${pkg.name}==${pkg.version}`;
    if (pythonLicensesText && !pythonLicensesText.includes(marker)) {
      errors.push(`notices/python-docs/LICENSES.txt is missing entry for ${marker}`);
    }
  }
}

if (errors.length > 0) {
  console.error("[check-licenses] FAILED:");
  for (const err of errors) console.error(`  ERROR: ${err}`);
  process.exit(1);
}

console.log(
  `[check-licenses] OK: Tier 1 (${prodManifest.packageCount} prod npm + ${assetsManifest.assets.length} asset groups) 100% compliant & synced with lockfile.`,
);
if (warnings.length > 0) {
  console.log(`[check-licenses] Documented Tier 2 deviations (${warnings.length}):`);
  for (const w of warnings) console.log(`  - ${w}`);
}
