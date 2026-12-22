#!/usr/bin/env bash
# Builds the RPM for a Fedora release other than this machine's. The engine
# links FFmpeg by soname, so it is compiled inside that release's container.
#
#   scripts/build-rpm.sh 44      -> dist/penguin-stream-<v>-1.fc44.x86_64.rpm
#
# Needs podman and dist/linux-unpacked (from: scripts/build-desktop.sh linux).
# Do not run it at the same time as another container build: both relabel the repo.
set -euo pipefail
REL="${1:?usage: build-rpm.sh <fedora release>}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="$(node -p "require('$ROOT/package.json').version")"
test -x "$ROOT/dist/linux-unpacked/penguin-stream" || {
  echo "dist/linux-unpacked missing: run scripts/build-desktop.sh linux first" >&2; exit 1; }

podman run --rm -e PS_VERSION="$VERSION" \
  -v "$ROOT:/src:ro,Z" -v "$ROOT/dist/linux-unpacked:/app:ro,Z" -v "$ROOT/dist:/out:Z" \
  "registry.fedoraproject.org/fedora:$REL" bash -euo pipefail -c '
    dnf -y -q install gcc-c++ cmake ninja-build pkgconf-pkg-config rpm-build binutils \
      ffmpeg-free-devel pipewire-devel glib2-devel SDL2-devel libX11-devel >/tmp/dnf.log 2>&1 || { tail -30 /tmp/dnf.log; exit 1; }
    cmake -S /src/media -B /tmp/engine -G Ninja -DCMAKE_BUILD_TYPE=Release >/tmp/cmake.log 2>&1 || { tail -30 /tmp/cmake.log; exit 1; }
    cmake --build /tmp/engine 2>&1 | tail -3
    /tmp/engine/ps-media selftest --frames 30 | tee /tmp/selftest.json
    grep -q "\"ok\":true" /tmp/selftest.json
    TOP=/tmp/rpm; mkdir -p $TOP/{SOURCES,SPECS,BUILD,RPMS,SRPMS,BUILDROOT}
    cp -a /app $TOP/SOURCES/linux-unpacked
    install -m755 /tmp/engine/ps-media $TOP/SOURCES/linux-unpacked/resources/bin/ps-media
    strip $TOP/SOURCES/linux-unpacked/resources/bin/ps-media
    cp /src/desktop/build/icon.png /src/packaging/linux/ps-update /src/packaging/linux/io.github.nicholasvoador.penguinstream.policy $TOP/SOURCES/
    rpmbuild -bb --quiet --define "_topdir $TOP" --define "ps_version $PS_VERSION" /src/packaging/fedora/penguin-stream.spec
    cp $TOP/RPMS/x86_64/penguin-stream-"$PS_VERSION"-*.rpm /out/'
ls -la "$ROOT/dist/" | grep "$VERSION.*fc$REL"
