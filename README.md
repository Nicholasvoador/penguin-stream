<p align="center">
  <img src="docs/assets/banner.svg" alt="Penguin Stream: low-latency remote desktop for Windows and Linux. No port forwarding. Works behind CGNAT." width="100%">
</p>

<p align="center">
  <a href="https://github.com/Nicholasvoador/penguin-stream/releases/latest"><img src="https://img.shields.io/github/v/release/Nicholasvoador/penguin-stream?style=for-the-badge&label=latest&color=38bdf8&logo=github" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/Windows-10%20%2F%2011-6366f1?style=for-the-badge&logo=windows" alt="Windows 10/11">
  <img src="https://img.shields.io/badge/Fedora-x86__64-3b82f6?style=for-the-badge&logo=fedora&logoColor=white" alt="Fedora">
  <img src="https://img.shields.io/badge/Ubuntu%20%2F%20Debian-amd64-e95420?style=for-the-badge&logo=ubuntu&logoColor=white" alt="Ubuntu / Debian">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-7c3aed?style=for-the-badge" alt="MIT license"></a>
</p>

<p align="center"><b>Install, click <i>Share this screen</i>, send the invitation. That's the whole setup.</b></p>

<p align="center">
  <img src="docs/assets/features.svg" alt="Direct P2P · CGNAT-ready · Keyboard, mouse and controllers you can toggle live · Discord-safe audio" width="100%">
</p>

<img src="docs/assets/h-download.svg" alt="Download" width="100%">

Get the installers from the **[latest release](https://github.com/Nicholasvoador/penguin-stream/releases/latest)**.

| System | File | How |
|---|---|---|
| **Windows 10/11 x64** | `PenguinStream-<version>-Setup.exe` | Installer (per-user, no admin needed) |
| | `PenguinStream-<version>-Portable.exe` | Runs without installing |
| **Fedora 44** | `penguin-stream-<version>-1.fc44.x86_64.rpm` | `sudo dnf install ./penguin-stream-*.x86_64.rpm` |
| **Fedora 45** | `penguin-stream-<version>-1.fc45.x86_64.rpm` | `sudo dnf install ./penguin-stream-*.x86_64.rpm` |
| **Ubuntu 24.04 LTS** | `penguin-stream_<version>.ubuntu24.04_amd64.deb` | `sudo apt install ./penguin-stream_*.ubuntu24.04_amd64.deb` |
| **Ubuntu 26.04 LTS** | `penguin-stream_<version>.ubuntu26.04_amd64.deb` | `sudo apt install ./penguin-stream_*.ubuntu26.04_amd64.deb` |
| **Debian 13** | `penguin-stream_<version>.debian13_amd64.deb` | `sudo apt install ./penguin-stream_*.debian13_amd64.deb` |

`SHA256SUMS.txt` in each release lists the checksums. After that, Penguin Stream **updates itself**: it tells you when there is
a new version and installs it when you click. Recent versions can connect to each other, but the friends list works only
when both sides have it, so keep both up to date.

> [!NOTE]
> **Windows SmartScreen:** the builds aren't code-signed yet, so Windows may say "unrecognized app". Choose *More info → Run anyway*.
>
> **Fedora codecs:** the RPM works with Fedora's stock FFmpeg libraries, NVENC included. AMD/Intel GPU encoding
> (VA-API H.264) needs RPM Fusion's Mesa drivers. See [docs/FEDORA.md](docs/FEDORA.md).
>
> **Fedora release:** pick the RPM for your Fedora version. The engine links FFmpeg by soname, and
> FFmpeg's major bumps its sonames (Fedora 44 has `libavcodec.so.62`, Fedora 45 has `.63`), so an RPM built
> for one release won't install on another — `dnf` reports `nothing provides libavcodec.so.62`.
>
> **Ubuntu/Debian:** pick the `.deb` for your release. Each is built against that release's own FFmpeg, PipeWire and SDL,
> and `apt` pulls in everything it needs. Use `apt install ./file.deb` (with the `./`), not `dpkg -i`, so dependencies are installed.

<img src="docs/assets/h-use.svg" alt="How to use it" width="100%">

1. **Host** (the computer being shared): open Penguin Stream → **Share this screen**. On Wayland, pick the screen in the
   system dialog (and allow *remote control* if you want the other person to use your keyboard/mouse).
2. Send the **invitation** privately (chat/DM). It stays the same every time you share, so your friend can keep it and
   reuse it. **New code** replaces it only when you ask, e.g. if it reached the wrong person.
3. **Viewer:** open Penguin Stream → **Connect to a screen** → paste → **Connect**.
4. Both sides see **four verification words**. The host clicks **Allow** only if they match.
5. **Save each other** when Penguin Stream offers it. From then on, open **Friends** and click **Ask to connect** or **Show my
   screen**; the other person just accepts. No invitation, no words, and it keeps working when either of you changes network.

If the connection drops, nobody has to start over: the host keeps sharing on the same invitation, and the viewer
reconnects by itself and gets straight back in without a new approval. Only **Stop sharing** or **Disconnect** ends it.

The stream opens in its own window. During a session either side can switch control on or off instantly:

| | Keyboard & mouse | Controllers | Game mode (mouse lock) |
|---|---|---|---|
| **Host** (Live session page) | allow / revoke | allow / revoke | — |
| **Viewer** (Live session page) | send / stop | send / stop | on / off |
| **Viewer** (stream window) | <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> | …+<kbd>G</kbd> | …+<kbd>Z</kbd> |

<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd> toggles fullscreen, …+<kbd>Q</kbd> disconnects. Controllers appear on a Linux
host through uinput and on a Windows host as virtual Xbox 360 pads (needs the free [ViGEmBus](https://github.com/nefarius/ViGEmBus/releases) driver).

<img src="docs/assets/h-remote.svg" alt="Reach your own PC from anywhere" width="100%">

**Remote access** works like AnyDesk's unattended access, but only for **your own** computer: switch it on once and use
the PC from another device with nobody there to click *Allow*. It is **off until you turn it on**.

1. **On the PC you want to reach:** Home → **Remote access to this PC** → switch on (you confirm first) → **Copy access
   code**. Access codes start with `PA-`.
   - **Wayland (KDE, GNOME):** if the card shows *One-time setup*, click **Allow screen access**, pick the screen and keep
     *Allow restoring* / *Remember* ticked. Later sessions then start without a prompt.
   - Optional: **Start Penguin Stream when I log in** (it starts in the tray, no window). **Keep this PC awake** is on by default.
2. **On the other device:** **Connect to a screen** → paste the access code → **Connect**. Tick *Remember this PC on this
   device* if you want one-click access next time.

Both devices need Penguin Stream 1.5.0 or newer for this: a 1.4.x device only understands invitations, not access codes.

What keeps it safe:

- The access code is 160 random bits, separate from your invitations, and never chosen by you. Without it a device can't
  find the PC, let alone complete the encrypted handshake, so it never gets as far as asking. Keep it private, like a
  password. **New code** retires the old one at once and ends any session that was using it.
- The PC always shows that someone is connected: a banner with **End session**, a desktop notification, the device's
  fingerprint and an entry in **Activity**.
- While remote access is on, closing the window leaves Penguin Stream in the tray. **Turn off remote access**, in the app
  or the tray menu, stops listening immediately.
- While the PC is in another live session (sharing with a friend, or viewing someone), remote access pauses and resumes when
  that session ends. If a friend is only *waiting* on your invitation, the remote session takes the screen first and the
  invitation works again afterwards.
- It can't reach a PC that is asleep, switched off, or not logged in: Penguin Stream runs inside your desktop session. Windows'
  lock screen and UAC prompts run on a protected desktop it can't capture or control.

<img src="docs/assets/h-audio.svg" alt="Audio without the echo" width="100%">

The host's desktop audio streams to the viewer on both Windows and Linux. If you're in the same **Discord call** while
sharing, you don't want your friend hearing everyone twice (themselves included). So by default Penguin Stream **leaves
voice-chat apps out of the streamed audio**: Discord, TeamSpeak, Zoom, Teams, Mumble and others. You still hear the call
normally. You can also leave out other apps, or stream only one app (just the game). See [docs/AUDIO.md](docs/AUDIO.md).

<img src="docs/assets/h-network.svg" alt="Connectivity and CGNAT" width="100%">

- **Pairing** travels end-to-end encrypted over public Nostr relays, so there's no server to run and no port to open.
- **Media** goes **directly peer-to-peer over UDP** (ICE hole punching). That works behind most CGNATs, which use
  endpoint-independent mapping. The app's **Network** page measures your NAT type and tells you what to expect.
- If both sides are behind *strict (symmetric)* NATs, traffic falls back to a **TURN relay**. **Only one side needs a relay
  configured.** ICE pairs the other side's normal address with your relayed one, so you set it up once and the people you invite
  install and configure nothing. Options in **Settings → Relay**:
  - **Cloudflare (free, 1,000 GB/month):** anycast, so it relays through the city nearest you. Paste a TURN key ID + API token;
    only 24-hour credentials are ever used on the wire.
  - **Credentials URL:** any HTTPS endpoint returning ICE servers (e.g. Metered).
  - **Your own TURN server:** coturn on a cheap VPS; see [docs/RELAY.md](docs/RELAY.md).

  **Save & test relay** performs a real TURN allocation, so "configured" means "proven working".

<img src="docs/assets/h-latency.svg" alt="Built for low latency" width="100%">

Every stage is chosen for latency first:

- **Capture:** DXGI Desktop Duplication (Windows) or the PipeWire screencast portal (Wayland), plus X11. One monitor by
  default, and each new desktop frame goes to the encoder the moment it arrives.
- **Encode:** hardware H.264 (NVENC `p1`+`ull`, AMF ultra-low-latency, Quick Sync `low_delay_brc`, VA-API depth 1),
  no B-frames, zero lookahead, **single-frame VBV** so no frame takes longer than one frame interval to send. On NVIDIA the GPU does
  the BGRA→YUV conversion (about 3 ms/frame less CPU work at 1440p).
- **Transport:** an unordered, zero-retransmit DTLS/SCTP data channel. A late frame is dropped rather than delayed, and the host skips
  non-keyframes when the send queue backs up. Loss triggers an immediate keyframe request (< 100 ms recovery).
- **Encryption:** AES-256-GCM, hardware-accelerated by AES-NI on every x86-64 CPU.
- **Display:** decoded with slice threads (no frame-threading delay) in a native SDL window, not a browser. By default each frame is
  presented the moment it's decoded (no V-Sync wait).
- **Input** runs on its own path, and relative mouse motion is coalesced per frame.
- **Adaptive bitrate:** the host lowers the bitrate as soon as video starts queueing and restores it when the connection is
  clean, so a busy upload doesn't turn into seconds of delay.
- **See it:** the live page measures every stage in milliseconds (capture → encode → network → decode → display) and tells
  you which setting would help. Profiles switch between setups in one click.

<img src="docs/assets/h-security.svg" alt="Security" width="100%">

End-to-end encryption uses a Noise XX handshake (`Noise_XX_25519_AESGCM_SHA256`) over DTLS, with 160-bit invitations, four-word
verification, and explicit host approval for every new device. **Remote access** is the one exception, and only once you
switch it on: there, holding your PC's private 160-bit access code replaces the prompt. Relay operators and Nostr relays see only ciphertext. The local control
UI is loopback-only and token-protected. Read [SECURITY.md](SECURITY.md) for the threat model and what has *not* been independently audited.

<img src="docs/assets/h-build.svg" alt="Build from source" width="100%">

Needs Node.js ≥ 20, CMake ≥ 3.20, a C++17 compiler, FFmpeg/SDL2/PipeWire/GLib development packages.

```sh
npm ci
cmake -S media -B media/build && cmake --build media/build -j
npm run app                 # run the desktop app from source
npm test                    # full suite, incl. crypto inside the Electron runtime and a real PipeWire audio session
npm run dist:linux          # -> dist/penguin-stream-<version>-1.fc<N>.x86_64.rpm (needs rpmbuild)
npm run dist:deb            # -> dist/penguin-stream_<version>.<distro>_amd64.deb (needs podman; run dist:linux first)
npm run dist:win            # -> dist/PenguinStream-<version>-Setup.exe + Portable.exe (needs podman)
```

The Windows build cross-compiles the media engine with MinGW in a Fedora container and packages it in
electron-builder's Wine container. The Ubuntu/Debian packages build the engine inside each release's own container. Nothing gets
installed on the build machine. The CLI (`node node/src/cli.mjs host|connect|doctor`)
is still available for headless use and scripting.

See [LIMITATIONS.md](LIMITATIONS.md) for exactly what has and hasn't been verified, and [CHANGELOG.md](CHANGELOG.md) for what changed in each release.

MIT licensed. Third-party components: [THIRD-PARTY.md](THIRD-PARTY.md).

<p align="center">
  <img src="docs/assets/footer.svg" alt="A penguin waddling across the ice" width="100%">
</p>
