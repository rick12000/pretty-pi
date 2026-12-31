<div align="center">
  <img src="src/assets/logo-full.png" alt="Pretty Pi" width="360" />
</div>

<p align="center">
  <strong>A clean, modern agentic UI for your Pi coding agent.</strong>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> ·
  <a href="#os-support">OS Support</a> ·
  <a href="#uninstall">Uninstall</a>
</p>

<div align="center">
  <img src="docs/_static/ui-preview.jpg" alt="Pretty Pi workspace interface" width="900" />
</div>

## Why Pretty Pi

- **100% Local and Private:** Runs strictly on `127.0.0.1` with bundled fonts and assets, zero cloud models, zero telemetry, and zero external requests.
- **Resilient Multi-Tab Sessions:** Close or refresh your browser or open multiple tabs without stopping active runs or corrupting session state.
- **Pi-Native Controls:** Supports queueing, steering, branching from any turn, and ephemeral chats that never write to disk.
- **Pi Ecosystem Support:** Shares your existing `~/.pi/agent/` sessions, models, slash commands, and extensions, with out-of-the-box support for `@juicesharp/rpiv-todo`, `pi-web-access`, and `pi-subagents`.
- **Focused UI:** Collapses thinking and tool cards by default while keeping full detail expandable on click, alongside model favorites and conversation search.

## Quick Start

> [!WARNING]
> Before running the commands below, make sure you have the following installed:
> - Node.js 22.19 or newer.
> - Pi installed and configured with a local model under `~/.pi/agent/`.

Clone the repository, install the locked dependencies, build the app, and start the local server:

```bash
git clone https://github.com/rick12000/pretty-pi.git
cd pretty-pi
npm ci
npm run build
npm start
```

Open `http://127.0.0.1:31415` in your browser. Set `PRETTY_PI_PORT` if you need a different port.

## OS Support

The table below summarizes current platform support:

| Platform | Status | Notes |
| --- | --- | --- |
| Windows | Supported and Tested | Primary development and verification platform. |
| macOS | Experimental | Cross-platform Node.js and lockfile support, not explicitly tested. |
| Linux | Experimental | Cross-platform Node.js and lockfile support, not explicitly tested. |

The extracted third-party license disclosures in [`notices/NOTICE.txt`](notices/NOTICE.txt) pertain to Windows utilization.

## Uninstall

Pretty Pi installs no global binaries, background services, daemons, or registry entries. Removing it leaves your native Pi config, models, and sessions untouched.

1. Stop Pretty Pi with `Ctrl+C` in its terminal.
2. Delete the repository folder and Pretty Pi's UI preferences file.

Windows (PowerShell):

```powershell
Remove-Item -Recurse -Force C:\path\to\pretty-pi
Remove-Item -Force "$HOME\.pi\agent\pretty-pi-ui.json" -ErrorAction SilentlyContinue
```

macOS and Linux:

```bash
rm -rf /path/to/pretty-pi ~/.pi/agent/pretty-pi-ui.json
```

3. Optionally clear browser site data for `http://127.0.0.1:31415` to remove `pretty-pi:*` local storage entries.

## Documentation and Resources

Technical documentation and project governance live in the following files:

- [Documentation Home](docs/index.md): Architecture, session lifecycle, streaming, extensions, storage, and security.
- [Design Principles](design-principles/scope-and-threat-model.md): Local-only, single-user scope and threat model.
- [Dependency and License Tooling](dependency-management/README.md): Reproducible dependency pinning and license checks.

## License

Licensed under the [MIT License](LICENSE). Third-party license disclosures are maintained in [`notices/NOTICE.txt`](notices/NOTICE.txt).
