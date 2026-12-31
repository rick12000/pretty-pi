# Scope & Threat Model

This document defines the foundational operating assumptions for **Pretty Pi**. Future features, refactors, and security reviews should treat these principles as explicit design boundaries so we do not over-engineer complexity for problems outside the application's scope.

## Core Principles

### 1. Strictly Local-Only & Offline
- Pretty Pi is a **local-only** browser workspace bound exclusively to loopback (`127.0.0.1`).
- The application makes **zero external network requests** — no CDNs, no telemetry, no update checks, and no remote asset loads. All fonts, styles, scripts, and syntax grammars are bundled locally.
- Pretty Pi **does not leverage any external or cloud AI models**. Model inference is restricted strictly to local loopback providers configured in `~/.pi/agent/models.json`.

### 2. Single-User Machine Assumption
- Pretty Pi is designed exclusively for a **single-user personal machine**, where the user takes responsibility for ensuring they are the only user of that machine from a physical and OS-account standpoint.
- Pretty Pi is **not** a multi-user server, **not** meant to be exposed on a LAN or the public internet, and **not** meant to be shared across untrusted OS accounts or port-forwarded to untrusted networks.
- Because the local OS user already has full shell access on their own machine, Pretty Pi intentionally does **not** add login screens, passwords, or per-launch terminal tokens for loopback access.

## What We *Do* Defend Against

Even on a single-user local machine, the user's web browser visits untrusted external websites and the agent may inspect untrusted local repositories or documents. Accordingly, Pretty Pi enforces:
- **Browser-origin isolation:** Strict loopback binding (`127.0.0.1`), `Host` header validation (DNS rebinding protection), `Origin` / `Sec-Fetch-Site` / simple-form `Content-Type` checks on `/api/*`, Fetch Metadata checks on static subresources, and `X-Frame-Options: DENY` / `frame-ancestors 'none'`.
- **Offline & content containment:** Strict `default-src 'self'` CSP, raster-only image allowlist (no SVG, no arbitrary Markdown `<img>` URLs), and lexical-first canonical path containment that blocks traversal, NTFS alternate data streams, and Windows UNC/device paths before touching the filesystem.
- **Project trust gating:** Untrusted repositories with project-local `.pi/` extensions or settings remain disabled until explicitly trusted via Pi's `ProjectTrustStore`.
