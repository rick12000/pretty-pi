#!/usr/bin/env node
/**
 * Verifies that all direct npm dependencies, devDependencies, overrides, and
 * Python documentation requirements use exact pinned versions matching lockfiles.
 *
 * Usage:
 *   node dependency-management/verify-pins.mjs
 */

import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const EXACT_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const errors = [];

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));

function checkSection(sectionName, map, { allowRef = false } = {}) {
  for (const [name, spec] of Object.entries(map ?? {})) {
    if (allowRef && typeof spec === "string" && spec.startsWith("$")) {
      continue;
    }
    if (typeof spec !== "string" || !EXACT_SEMVER_RE.test(spec)) {
      errors.push(`package.json ${sectionName}.${name} is not an exact pin: "${spec}"`);
      continue;
    }
    if (sectionName === "dependencies" || sectionName === "devDependencies") {
      const locked = lock.packages?.[`node_modules/${name}`]?.version;
      if (locked !== spec) {
        errors.push(
          `package.json ${sectionName}.${name} (${spec}) disagrees with package-lock.json (${locked ?? "missing"})`,
        );
      }
    }
  }
}

checkSection("dependencies", pkg.dependencies);
checkSection("devDependencies", pkg.devDependencies);
checkSection("overrides", pkg.overrides, { allowRef: true });

// Verify docs/requirements.txt uses exact == pins
const reqPath = path.join(ROOT, "docs", "requirements.txt");
if (fs.existsSync(reqPath)) {
  const lines = fs.readFileSync(reqPath, "utf8").split(/\r?\n/);
  lines.forEach((raw, idx) => {
    const line = raw.split("#", 1)[0].trim();
    if (!line) return;
    if (!/^[A-Za-z0-9._-]+==[0-9A-Za-z._-]+$/.test(line)) {
      errors.push(`docs/requirements.txt:${idx + 1} is not an exact == pin: "${line}"`);
    }
  });
}

if (errors.length > 0) {
  console.error("[verify-pins] FAILED:");
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

const depCount = Object.keys(pkg.dependencies ?? {}).length;
const devCount = Object.keys(pkg.devDependencies ?? {}).length;
const overrideCount = Object.keys(pkg.overrides ?? {}).length;
console.log(
  `[verify-pins] OK: ${depCount} dependencies, ${devCount} devDependencies, ${overrideCount} overrides, and docs/requirements.txt are strictly pinned.`,
);
