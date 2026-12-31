#!/usr/bin/env python3
"""
Extract exact versions, license metadata, and verbatim LICENSE/NOTICE files
from the local Python documentation environment (.venv) into notices/python-docs/:
  - notices/python-docs/manifest.json
  - notices/python-docs/LICENSES.txt

Uses only the Python standard library (importlib.metadata) so no extra packages
are required. Run with the docs virtualenv interpreter:

    .venv/bin/python dependency-management/extract-python-licenses.py          # macOS / Linux
    .venv\\Scripts\\python.exe dependency-management/extract-python-licenses.py  # Windows
"""

from __future__ import annotations

import importlib.metadata as md
import json
import re
import shutil
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT_DIR / "notices" / "python-docs"
DOCS_REQ = ROOT_DIR / "docs" / "requirements.txt"

LICENSE_FILE_RE = re.compile(
    r"^(licen[cs]e|copying|notice|unlicense|authors|third[-_ ]?party)",
    re.IGNORECASE,
)


def parse_direct_requirements() -> set[str]:
    direct: set[str] = set()
    if not DOCS_REQ.exists():
        return direct
    for raw in DOCS_REQ.read_text(encoding="utf-8").splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        match = re.match(r"^([A-Za-z0-9._-]+)", line)
        if match:
            direct.add(match.group(1).lower().replace("_", "-"))
    return direct


def detect_license_label(dist: md.Distribution) -> str:
    meta = dist.metadata
    expr = (meta.get("License-Expression") or "").strip()
    if expr:
        return expr

    classifiers = [
        c.replace("License :: OSI Approved :: ", "").replace("License :: ", "").strip()
        for c in (meta.get_all("Classifier") or [])
        if c.startswith("License ::")
    ]
    if classifiers:
        unique = list(dict.fromkeys(classifiers))
        return " ; ".join(unique)

    raw_lic = (meta.get("License") or "").strip()
    if raw_lic:
        first_line = raw_lic.splitlines()[0].strip()
        if len(first_line) <= 120:
            return first_line
        return "CUSTOM (see extracted license text)"

    return "UNKNOWN"


def extract_license_texts(dist: md.Distribution) -> list[tuple[str, str]]:
    found: list[tuple[str, str]] = []
    seen_paths: set[str] = set()

    for rel in dist.files or []:
        rel_str = str(rel).replace("\\", "/")
        parts = rel_str.split("/")
        base = parts[-1]
        in_dist_info = any(p.endswith(".dist-info") for p in parts)
        if not in_dist_info:
            continue
        if not (LICENSE_FILE_RE.match(base) or "licenses" in [p.lower() for p in parts]):
            continue
        full = Path(dist.locate_file(rel))
        if not full.is_file() or str(full) in seen_paths:
            continue
        seen_paths.add(str(full))
        try:
            text = full.read_text(encoding="utf-8", errors="replace").strip()
            if text:
                found.append((rel_str, text))
        except OSError:
            pass

    if not found:
        raw_lic = (dist.metadata.get("License") or "").strip()
        if len(raw_lic.splitlines()) > 1:
            found.append(("METADATA:License", raw_lic))

    return found


def main() -> int:
    direct_reqs = parse_direct_requirements()

    if OUT_DIR.exists():
        shutil.rmtree(OUT_DIR)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    by_name: dict[str, md.Distribution] = {}
    for dist in md.distributions():
        name = dist.metadata.get("Name") or ""
        if not name:
            continue
        norm = name.lower().replace("_", "-")
        if norm in {"pip", "setuptools", "wheel"} and norm not in direct_reqs:
            continue
        by_name[norm] = dist

    entries = []
    license_blocks: list[str] = [
        "=" * 80,
        "PRETTY PI - TIER 2 PYTHON DOCUMENTATION TOOLCHAIN LICENSES (NOT BUNDLED)",
        "=" * 80,
        "",
        f"Python Environment: {sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
        "Direct requirements are pinned in docs/requirements.txt.",
        "Note: Platform-specific transitive packages (e.g. colorama on Windows) appear",
        "only on the OS where the local virtualenv was created.",
        "",
    ]

    for norm in sorted(by_name.keys()):
        dist = by_name[norm]
        meta = dist.metadata
        name = meta["Name"]
        version = dist.version
        lic = detect_license_label(dist)
        author = (meta.get("Author") or meta.get("Author-email") or "").strip()
        homepage = (meta.get("Home-page") or "").strip()
        if not homepage:
            for url_entry in meta.get_all("Project-URL") or []:
                if "," in url_entry:
                    homepage = url_entry.split(",", 1)[1].strip()
                    break

        texts = extract_license_texts(dist)
        has_verbatim = bool(texts)

        license_blocks.extend(
            [
                "=" * 80,
                f"PACKAGE: {name}=={version}",
                f"LICENSE: {lic}",
                f"SCOPE:   {'direct' if norm in direct_reqs else 'transitive'}",
                f"AUTHOR:  {author or 'N/A'}",
                f"URL:     {homepage or 'N/A'}",
                "-" * 80,
            ]
        )
        if texts:
            for src_path, content in texts:
                license_blocks.append(f"[Source: {src_path}]")
                license_blocks.append(content)
                license_blocks.append("")
        else:
            license_blocks.append(
                "No verbatim LICENSE file was shipped in this wheel's .dist-info metadata."
            )
            license_blocks.append("")

        entries.append(
            {
                "name": name,
                "version": version,
                "direct": norm in direct_reqs,
                "license": lic,
                "author": author or None,
                "url": homepage or None,
                "licenseFile": "notices/python-docs/LICENSES.txt",
                "hasVerbatimLicense": has_verbatim,
            }
        )

    (OUT_DIR / "LICENSES.txt").write_text("\n".join(license_blocks).rstrip() + "\n", encoding="utf-8")

    manifest = {
        "schemaVersion": 2,
        "pythonVersion": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
        "packageCount": len(entries),
        "licensesFile": "notices/python-docs/LICENSES.txt",
        "packages": entries,
    }
    (OUT_DIR / "manifest.json").write_text(
        json.dumps(manifest, indent=2) + "\n",
        encoding="utf-8",
    )

    print(
        f"[extract-python-licenses] Extracted {len(entries)} Python docs packages "
        f"(Python {manifest['pythonVersion']}) into notices/python-docs/."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
