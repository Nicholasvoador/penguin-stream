# Packaging status

`cmake --install media/build --prefix <project-staging-directory>` stages ps-media; set `PS_MEDIA_BIN` to that executable when running the Node CLI outside its default build path. This must not target system directories without separate approval.

A complete offline bundle must include the Node runtime (or a documented compatible prerequisite), production `npm ci --omit=dev` dependencies including the platform/architecture-specific node-datachannel addon, `node/`, `turn/` (CLI imports it even when unused), and ps-media with its FFmpeg/SDL runtime libraries. Audio additionally requires FFmpeg/FFplay and Linux pactl. Do not copy Linux binaries/node_modules to Windows. Review FFmpeg codec configuration and linked-library licenses before redistribution; the package's MIT field does not supersede third-party licenses.

Windows: see WINDOWS.md for untested vcpkg/MSVC instructions. Packaging must include DLL resolution testing, code signing, uninstall behavior and installer permissions. Fedora: RPM/Flatpak integration and application portal identity/desktop entry remain future work. No firewall/service configuration, autostart, elevation, public deployment, or Sunshine configuration belongs in installation without explicit operator approval.

Release gates: real Windows↔Fedora desktop/video/audio/input tests, permission cancellation/revocation and lock/unlock, malicious media/control tests, reviewed cryptography, maintained coturn deployment and public CGNAT measurement, clean-machine install/uninstall, license inventory, reproducible checksums/signatures. None is implied by a successful local source build.

## Per-release native packages

Native packages link the distribution's own FFmpeg, PipeWire and SDL, and their sonames change when those
libraries bump majors. So build each package on the distribution release it targets, and rebuild (don't patch)
when that release moves: the `.deb`s already build inside per-release containers, and the `.rpm` must be built on
the target Fedora (its `Requires` are computed from the engine binary). `scripts/build-desktop.sh` refuses to
package an engine whose libraries are missing on the build host, which is exactly the state that produces an
uninstallable RPM.

## Release steps

Run the builds one after another; container builds relabel the repo and break each other when run in parallel.

1. `npm run dist:linux` (RPM for this Fedora release), then `scripts/build-rpm.sh <other release>`, `npm run dist:deb`,
   `npm run dist:win`.
2. `scripts/test-deb.sh`.
3. `node scripts/release-manifest.mjs` **last**: it signs `update.json` and writes `SHA256SUMS.txt`. Any rebuild afterwards
   invalidates it. The key is at `~/.config/penguin-stream-release/ed25519.pem` (keep a backup; without it installed copies
   can no longer update themselves).
4. Upload every package together with `update.json` and `SHA256SUMS.txt`, and mark the release as *latest*: the app reads
   `releases/latest/download/update.json`. Keep the file names as built, because `update.json` refers to them.

## Local allowlisted archive

Run `python3 scripts/package.py`. The deterministic uncompressed TAR includes
original source, documentation/tests, package lock and the local Linux engine
(if built), plus a per-file SHA-256 manifest. Dependencies/shared libraries are
not bundled; this is not a signed or self-contained installer. The script excludes
artifacts, captured media, node_modules, credentials and Git history by allowlist.
Review THIRD-PARTY.md before any distribution. No archive is uploaded automatically.
