# Built by scripts/build-desktop.sh from the electron-builder unpacked app.
# Not a from-source spec: SOURCES/linux-unpacked is the prebuilt app.

%global debug_package %{nil}
%global __strip /bin/true
%global _build_id_links none
# Electron bundles its own libffmpeg/EGL/Vulkan/SwiftShader: never export
# them to the system, never require them from it.
%global __provides_exclude_from ^/opt/penguin-stream/.*$
%global __requires_exclude ^(libffmpeg|libEGL|libGLESv2|libvk_swiftshader|libvulkan)\\.so.*$

Name:           penguin-stream
Version:        %{ps_version}
Release:        1%{?dist}
Summary:        Low-latency remote desktop that works behind CGNAT
License:        MIT
URL:            https://github.com/Nicholasvoador/penguin-stream
ExclusiveArch:  x86_64

# The media engine links FFmpeg by soname, so rpmbuild derives the actual
# requires from the built binary: libavcodec.so.63 / libswscale.so.10 on Fedora
# 45, .62 / .9 on Fedora 44. Either Fedora's ffmpeg-free libraries or RPM
# Fusion's (adding NVENC/VA-API H.264) satisfy them. Because those sonames
# change with FFmpeg's major version, build the RPM on the same Fedora release
# that will install it (scripts/build-desktop.sh refuses a stale engine).
Requires:       xdg-desktop-portal
Recommends:     polkit
Recommends:     (xdg-desktop-portal-kde or xdg-desktop-portal-gnome)
Recommends:     pipewire

%description
Penguin Stream shares a desktop between Windows and Linux with hardware
H.264, direct peer-to-peer UDP (also behind CGNAT) with optional relay
fallback, end-to-end encryption and keyboard, mouse and controller input
that each side can switch on and off live.

%install
mkdir -p %{buildroot}/opt/penguin-stream %{buildroot}%{_bindir} \
         %{buildroot}%{_datadir}/applications %{buildroot}%{_datadir}/icons/hicolor/512x512/apps
cp -a %{_sourcedir}/linux-unpacked/. %{buildroot}/opt/penguin-stream/
chmod 4755 %{buildroot}/opt/penguin-stream/chrome-sandbox
# In-app updates: root helper (started through pkexec) and its polkit prompt.
install -m755 %{_sourcedir}/ps-update %{buildroot}/opt/penguin-stream/resources/bin/ps-update
install -Dm644 %{_sourcedir}/io.github.nicholasvoador.penguinstream.policy \
  %{buildroot}%{_datadir}/polkit-1/actions/io.github.nicholasvoador.penguinstream.policy
ln -s /opt/penguin-stream/penguin-stream %{buildroot}%{_bindir}/penguin-stream
install -m644 %{_sourcedir}/icon.png %{buildroot}%{_datadir}/icons/hicolor/512x512/apps/penguin-stream.png
cat > %{buildroot}%{_datadir}/applications/penguin-stream.desktop <<'EOF'
[Desktop Entry]
Name=Penguin Stream
GenericName=Remote Desktop
Comment=Share or control a desktop over the Internet with low latency
Exec=/opt/penguin-stream/penguin-stream %U
Icon=penguin-stream
Terminal=false
Type=Application
Categories=Network;RemoteAccess;
Keywords=remote;desktop;stream;screen;share;
StartupWMClass=Penguin Stream
EOF

%files
/opt/penguin-stream
%{_bindir}/penguin-stream
%{_datadir}/applications/penguin-stream.desktop
%{_datadir}/polkit-1/actions/io.github.nicholasvoador.penguinstream.policy
%{_datadir}/icons/hicolor/512x512/apps/penguin-stream.png

%changelog
* Mon Nov 30 2026 Penguin Stream contributors <noreply@github.com> - 1.5.0-1
- Unattended remote access (off by default)
- Rebuilt against the target release's own FFmpeg (Fedora 45 ships FFmpeg 9,
  whose libavcodec.so.63/libswscale.so.10 the 1.5.0 fc44 package did not require)

* Mon Sep 28 2026 Penguin Stream contributors <noreply@github.com> - 1.4.0-1
- Ubuntu/Debian packages, lower latency, new mascot and icons, bug fixes

* Sat Sep 26 2026 Penguin Stream contributors <noreply@github.com> - 1.3.1-1
- Zero-copy capture paths, intra-refresh loss recovery, stream overlay, logbook

* Sat Sep 26 2026 Penguin Stream contributors <noreply@github.com> - 1.2.0-1
- One monitor by default, stream resolution, latency meter, adaptive bitrate

* Fri Sep 25 2026 Penguin Stream contributors <noreply@github.com> - 1.1.0-1
- Windows audio, native audio player, voice-chat apps kept out of the stream

* Fri Sep 25 2026 Penguin Stream contributors <noreply@github.com> - 1.0.0-1
- First stable release: desktop app, relay setup, network check, NVENC RGB input
