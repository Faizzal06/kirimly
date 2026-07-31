# Kirimly Android App — Design Spec

**Date:** 2026-07-31
**Status:** Draft (pending user review)
**Target stack:** React Native + react-native-webrtc, Node-like signaling via native Android module, mDNS for LAN discovery
**Scope:** Android-only MVP. iOS deferred.

---

## 1. Purpose

Add a native Android client to the Kirimly P2P file/text sharing system that:

- Transfers files & text to other Android users when offline (no internet, same WiFi only).
- Transfers files & text to Android users AND web users when online via the existing `kirimly.my.id` signaling server.
- Reuses the existing WebRTC peer-to-peer data channel protocol so cross-platform compatibility is automatic.

Non-goals for v1: iOS, background persistent host mode, group transfer, persistent transfer history, in-app previewing, multi-language.

---

## 2. Background — Current Web System

The existing `kirimly-ejs` repo (`server/index.js`, `public/js/*`):

- Signaling server: Express 5 + `ws` WebSocket on `/ws` + `peer` (PeerServer) on `/peerjs`.
- Discovery: clients register via WS with `{type:'register', peerId, deviceName, browser, os, model}` and the server fans out a `peer-list` message. Network grouping is done by hashing the IP.
- File transfer: WebRTC data channel, chunked 256 KB, ACK-based, resumable, batched with per-file accept/reject.
- Text transfer: direct via WebSocket (`text-send` / `text-incoming`) — NOT over WebRTC.
- ICE servers: Cloudflare STUNs + `openrelay.metered.ca` TURN.
- Client identity: random `peerId`, persistent `deviceName` in `localStorage`, model override via UA Client Hints.

This spec re-uses the same wire protocol verbatim. The Android client registers with the same WS messages, uses the same chunk format, and joins the same peer list.

---

## 3. High-Level Architecture

```
kirimly-ejs/
├── server/                    # unchanged
├── public/                    # unchanged
├── packages/
│   └── protocol/              # NEW: shared TypeScript types
└── mobile/                    # NEW: React Native app
    ├── package.json           # RN + react-native-webrtc + react-native-document-picker + react-native-fs + react-native-mdns
    ├── android/               # native Android project
    │   └── app/src/main/java/com/kirimly/app/signaling/
    │       ├── SignalingServerModule.java   # RN bridge module entry
    │       └── SignalingServer.java         # OkHttp WebSocketServer
    └── src/
        ├── core/
        │   ├── ModeDetector.ts
        │   ├── LANDiscovery.ts
        │   ├── RemoteSignaling.ts
        │   ├── LocalSignalingClient.ts
        │   ├── PeerManager.ts
        │   ├── FileTransfer.ts
        │   └── TextChannel.ts
        ├── screens/
        │   ├── HomeScreen.tsx
        │   ├── TransferScreen.tsx
        │   └── SettingsScreen.tsx
        └── store/
            └── AppState.ts    # lightweight redux/zustand
```

The signaling server code (`server/index.js`) is NOT modified. The Android mini-host module reimplements the small subset of WS message handling needed for peer discovery and file/text relay.

---

## 4. Component Responsibilities

### 4.1 `ModeDetector.ts`

Decides whether the app is in `online` or `offline` mode.

- Probe: `GET https://kirimly.my.id/healthz` with 3s timeout.
- If 200 within 3s → `online`.
- If timeout, DNS error, or 5xx → `offline`.
- Re-probe every 30s while app is foregrounded. Three consecutive failures in `online` state → switch to `offline`.
- Single consecutive success in `offline` state → switch to `online`.
- Exposes `getMode(): 'online' | 'offline'` and a `subscribe(cb)` for screen-level updates.

### 4.2 `LANDiscovery.ts`

Local discovery via Android Network Service Discovery (NSD) — i.e. mDNS/DNS-SD.

- Service type: `_kirimly._tcp.`
- Port: `8765` (assigned — see Network Ports section).
- Two functions:
  - `browse(onPeer)`: registers an NSD discovery listener. Yields `{name, host, port}` for each `_kirimly._tcp` instance on the LAN.
  - `advertise(name)`: registers an NSD service with the local SignalingServer's port.
- Uses the platform native `NsdManager` via a thin RN module or `react-native-mdns` if it matures enough at implementation time; otherwise a custom Kotlin module wrapping `NsdManager`. Falls back to a UDP broadcast on `255.255.255.255:8766` if mDNS does not surface within 2s (common Android brand ROMs restrict multicast).
- Conflict resolution: if multiple `_kirimly._tcp` instances are seen, the **first** to respond becomes the host — others become clients. Clients connect to the first-reported host only.

### 4.3 `RemoteSignaling.ts`

Used in `online` mode. Wraps the existing `wss://kirimly.my.id/ws` protocol.

- On open: send `{type:'register', peerId, deviceName, browser, os, model: 'Android'}`. `browser` field set to empty string for Android clients (web schema has `browser` as required string — passing empty is acceptable).
- Reconnect with exponential backoff (1s, 2s, 4s, max 30s).
- Surfaces events: `peer-list`, `peer-joined`, `peer-left`, `file-request`, `file-response`, `text-incoming`.
- Exposes `sendFileRequest`, `sendFileResponse`, `sendText`.

### 4.4 `LocalSignalingClient.ts`

Used in `offline` mode when this device is a **client**. Connects to the host discovered by `LANDiscovery`.

- WS URL: `ws://<discovered-host>:8765`.
- Same message schema as `RemoteSignaling` but pointed at the local host.

### 4.5 Native `SignalingServer.java` + `SignalingServerModule.java`

Used in `offline` mode when this device becomes a **host**. Pure Java implementation inside Android (no Node.js bundle required), using OkHttp's `WebSocketServer` capability (OkHttp 4.x ships `MockWebServer` — for production-grade embedded WS we use `org.eclipse.jetty.websocket:websocket-server` via a built-in Jetty server started in-process).

Wire-message handling (subset of `server/index.js`):
- On `register`: store `{ws, peerId, deviceName, networkId}`, broadcast updated `peer-list`.
- On `peer-joined`: forwarded (locally redundant; ignored).
- On `file-request`: forward to target peer.
- On `file-response`: forward to originating peer (filter by `acceptedTransferIds`).
- On `text-send`: forward to target peer.
- On disconnect: remove from map, re-broadcast `peer-list`.

Network IP advertising: on startup the module reads the device's WiFi IP (`NetworkInterface.getNetworkInterfaces()` filtered for `wlan0`), prints to log, and includes it in `peer-list` so other devices can use it for WebRTC.

Foreground only: the host server lives as long as the app activity is in the foreground. When the app is backgrounded the server is paused; clients on other devices see host dropout and UI prompts them to bring the host back. This matches the v1 trade-off (no foreground service).

### 4.6 `PeerManager.ts`

Wraps `react-native-webrtc` `RTCPeerConnection` + `RTCDataChannel`.

- Mirrors `public/js/peer-client.js` semantics:
  - `connect(targetPeerId)`: create `RTCPeerConnection` with ICE servers fetched from `https://kirimly.my.id/api/ice-servers` (online) or hardcoded Cloudflare STUN + `openrelay.metered.ca` TURN (offline).
  - Uses server-relayed SDP exchange via `signaling.sendSignal({type:'webrtc-signal', targetPeerId, fromPeerId, data})` (NEW message type — added below).
  - Bidirectional label: `kirimly-files` (binary), `kirimly-text` (string).
- Exposes `sendFile`, `onFileChunk`, `sendText`, `onText`.

### 4.7 `FileTransfer.ts`

Same chunk protocol as `public/js/file-transfer.js`.

- Chunk size: 256 KB.
- Per chunk: `{transferId, chunkIndex, totalChunks, bytes}` JSON header + raw bytes via `RTCDataChannel.send(blob)` (on RN, use `dataChannel.send({arrayBuffer})`).
- Receiver ACKs every chunk; sender advances; pause on `bufferedAmount > 4MB`.
- Resume: receiver tracks missing chunk indices, sender is prompted to retransmit on demand.
- Batch: `file-request` message contains `files[]` with `transferId, fileName, fileSize, fileType, lastModified`; receiver answers with per-file accept/reject.
- Persistence: incoming files go to `RNFS.DownloadDirectoryPath`/Kirimly/. Outgoing files picked via `react-native-document-picker`.

### 4.8 `TextChannel.ts`

Outgoing and incoming text via the same messages as `text-send` / `text-incoming`. No buffering — show toast on receive, allow copy from history.

---

## 5. Wire Protocol Changes

To support cross-runtime signaling server (web → existing, Android-host → native Jetty), the following message is **added** to the existing protocol — the existing server must accept it as a passthrough:

```ts
type Signal =
  | { type: 'webrtc-signal'; fromPeerId: string; targetPeerId: string; data: any };
```

The Android client's existing `SignalingServer` and the production server's `WebSocketServer` both treat this as opaque relay: parse, forward to `targetPeerId`'s socket, otherwise drop. No change to `register`, `peer-list`, `file-request`, `file-response`, `text-send`, `text-incoming`.

This keeps the existing web client untouched. It only learns how to forward `webrtc-signal` messages (a one-line `default` case handler in `server/index.js`).

---

## 6. Network Ports

| Service                    | Port |
|----------------------------|------|
| Kirimly signaling WS (web) | 5500 |
| Android mini-host signaling WS | 8765 |
| Android mDNS / UDP broadcast fallback | 8766 |

These are the only ports the app opens on the LAN.

---

## 7. Mode Flow

### 7.1 Online mode

1. App starts, ModeDetector probes `/healthz` → online.
2. RemoteSignaling registers as Android device on the public server.
3. Peer list merges web users + Android users.
4. P2P uses WebRTC as usual.
5. ModeDetector continues to probe every 30s. Three failures → fallback to offline (drops WS, triggers LANDiscovery).

### 7.2 Offline mode (no server reachable)

1. ModeDetector → offline.
2. LANDiscovery.browse starts.
3. If a `_kirimly._tcp` instance is discovered within 5s → become client.
4. Else → become host:
   1. Start native `SignalingServer` on `:8765`.
   2. LANDiscovery.advertise. UDP broadcast advertised as fallback.
   3. UI shows "You are the host. {IP}:8765".
5. On new client connection: register, broadcast peer list.
6. WebRTC P2P between host and clients.
7. ModeDetector continues probing; switch to online mode if it comes back.

### 7.3 Mixed-mode scenario

Online and offline modes do not coexist. The most-recent-mode-wins policy applies. Re-probing handles transitions in the foreground.

---

## 8. UI / Screens

### 8.1 HomeScreen

Top: editable device name + mode indicator (`Online · kirimly.my.id` / `Offline · LAN` / `Offline · Hosting as 192.168.x.x`).

Body: peer grid (filter tabs: `All`, `LAN`, `Online`). Cards show deviceName, OS icon, online dot, network badge (LAN/Internet). Tap → multi-select picker dialog → choose files via `react-native-document-picker` → sends `file-request`.

FAB: scan QR (future — out of scope v1; v1 uses tap-to-pick), toggle "Host on this device" (visible only when offline and no host discovered).

Empty states:
- Online, no peers: "No one online. Open `kirimly.my.id/app` on another device."
- Offline, no host, no client: "You're the host. Other devices can join."
- Offline, host found: "Connected to host {name}."

### 8.2 TransferScreen

Tabs: `Incoming`, `Outgoing`, `Done`.

- Each row: fileName, transferred/total bytes, progress bar, speed/ETA, cancel/retry.
- Batch view: per-file accept/reject dialogs (chunked per-file prompts in a single bottom sheet).

### 8.3 SettingsScreen

- Device name editor (persisted via `@react-native-async-storage`).
- Signaling URL override (default: `wss://kirimly.my.id/ws`).
- ICE servers URL override (default: `https://kirimly.my.id/api/ice-servers`).
- Host port (default: 8765, advanced).
- Clear local cache, app version, open-source links.

---

## 9. Error Handling

| Failure                         | Behavior |
|---------------------------------|----------|
| `/healthz` probe timeout        | Continue as offline; toast once. |
| `ws://` close, online mode      | Auto-reconnect with exponential backoff (1/2/4/8/16/30s). |
| LANDiscovery finds no host      | Become host, advertise mDNS/UDP broadcast. |
| WebRTC ICE failure              | Automatic TURN (`openrelay.metered.ca`); toast on permanent failure. |
| Mini-host port `:8765` busy     | Increment to `:8767`, `:8768` until free; advertise chosen port. |
| Native SignalingServer crash    | Java `UncaughtExceptionHandler` in module restarts server in 2s. |
| File > 2 GB                     | Reject with toast, suggest web client. |
| Permission denied (storage)     | Block file picker, show rationale screen linking to Settings. |
| App backgrounded in host mode   | Pause native server; clients see host leave; UI on client re-discovers on resume. |

---

## 10. Permissions

`AndroidManifest.xml`:

```xml
<uses-permission android:name="android.permission.INTERNET" />
<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
<uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />
<uses-permission android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE" />
<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE"
                 android:maxSdkVersion="32" />
<uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />
<uses-permission android:name="android.permission.READ_MEDIA_VIDEO" />
<uses-permission android:name="android.permission.READ_MEDIA_AUDIO" />
<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
```

No foreground service permission required for v1 (host mode is foreground-only by design).

---

## 11. Testing Strategy

- **Unit (Jest):**
  - `ModeDetector`: probe success/fail, transition logic.
  - `FileTransfer`: chunk encoding, ACK handling, resume state machine.
  - Wire message builders/parsers (`@kirimly/protocol` package).
- **Integration:**
  - Two Android emulators on a host-only network simulate LAN; verify mini-host + client signaling.
  - Headless Chrome via Puppeteer on the same host joins online mode; cross-platform peer discovery.
- **Manual:**
  - 2 physical devices on same WiFi (no internet): offline LAN transfer.
  - 2 physical devices, one on cellular, one on WiFi: online transfer via `kirimly.my.id`.
  - Cross-test: Android ↔ web browser through public server.

CI is out of scope for this spec; manual test plan is the gate.

---

## 12. Dependencies

Added in `mobile/package.json`:

- `react-native` (~0.74)
- `react-native-webrtc` (^118)
- `react-native-document-picker` (^9)
- `react-native-fs` (^2.20)
- `@react-native-async-storage/async-storage` (^1.23)
- `zustand` (^4) — lightweight state
- `react-native-mdns` OR a custom Kotlin module wrapping `NsdManager` (decision deferred to implementation based on package maturity)

Added in `mobile/android/app/build.gradle`:
- `org.eclipse.jetty.websocket:websocket-jetty-server:11.0.x`
- `com.squareup.okhttp3:okhttp:4.12.x`

`packages/protocol/package.json`:
- `typescript` (dev)
- output: ESM + declarations only

---

## 13. Open Risks

- **jetty-websocket-on-Android:** Jetty 11 is a hefty dependency for an Android app (~3 MB APK impact). Mitigation: evaluate `org.java-websocket:Java-WebSocket` (~250 KB) first; if it supports a server mode with the same WebSocket API surface, prefer it.
- **mDNS on Android:** Many OEM ROMs (Xiaomi, Huawei, Samsung in some configurations) suppress multicast. Fallback to UDP broadcast is mandatory.
- **Foreground-only host:** UX cost when the host user swipes away the app. Acceptable for v1; v2 may add a foreground service.
- **Cross-mode hand-off:** File transfer in flight when mode switches abruptly ends the transfer. v2 may persist queue.

---

## 14. Out of Scope (v1)

iOS app, persistent transfer queue, in-app image preview, QR pairing, TURN URL customization in settings UI, multi-file drag-and-drop, foreground service host mode, group chat, history feed, push notifications for incoming transfers when app is closed.

---

## 15. Acceptance Criteria

1. Two Android phones on the same offline WiFi can transfer a file with no internet.
2. Two Android phones on different networks, both with internet, can transfer a file through `kirimly.my.id`.
3. An Android phone and a desktop browser on different networks can transfer a file through `kirimly.my.id`.
4. Chunked 256 KB protocol is identical to the web client implementation; reverse-engineering a flow with one Android + web yields the same bytes wire format.
5. APK size delta ≤ 8 MB relative to a minimal RN shell.
6. App launches cold in ≤ 2s on a 2019-era Android 10 device (Pixel 3a class).
7. No crash on airplane-mode toggle during a transfer (transfer ends cleanly; reconnect button works when re-connected).
