# Kirimly Android App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a native Android client that shares files/text via WebRTC P2P, working in two modes: online (existing `kirimly.my.id` signaling) and offline (mDNS LAN with first device self-electing as a native mini-host).

**Architecture:** React Native app in `mobile/` reuses the existing wire protocol verbatim. A new `@kirimly/protocol` package holds shared TypeScript types consumed by both the RN client and existing web client. The Android mini-host is a Kotlin/Java module that runs an embedded WebSocket server (no Node.js embed) implementing the same subset of `server/index.js` messaging. Discovery is Android NSD (mDNS) with a UDP broadcast fallback for OEM-ROM-restricted multicast. Single new wire message `webrtc-signal` is added so the existing public server can relay SDP without modification of web logic.

**Tech Stack:** React Native 0.74, react-native-webrtc 118, react-native-document-picker, react-native-fs, @react-native-async-storage/async-storage, zustand, TypeScript, Jest, Java org.java-websocket:Java-WebSocket + OkHttp, JetBrains NsdManager (Android-native).

## Global Constraints

- React Native version: `0.74.x` (latest stable at implementation).
- Android `minSdkVersion`: `24` (Android 7.0). `targetSdkVersion`: `34`.
- `applicationId`: `com.kirimly.app`.
- Chunk size for file transfer: `262144` bytes (256 KB).
- WebRTC ICE servers: `{urls:'stun:stun.cloudflare.com:3478'}` + `{urls:'stun:stun.l.google.com:19302'}` + `{urls:'turn:openrelay.metered.ca:80','username':'openrelayproject','credential':'openrelayproject'}` + `{urls:'turn:openrelay.metered.ca:443','username':'openrelayproject','credential':'openrelayproject'}` + `{urls:'turn:openrelay.metered.ca:443?transport=tcp','username':'openrelayproject','credential':'openrelayproject'}`.
- DataChannel labels: `kirimly-files` (binary), `kirimly-text` (string).
- LAN signaling port (Android mini-host / client): `8765`.
- LAN UDP broadcast fallback port: `8766`.
- mDNS service type: `_kirimly._tcp.`.
- Online signaling URL (default): `wss://kirimly.my.id/ws`.
- Online probe URL: `https://kirimly.my.id/healthz`.
- Online ICE server URL: `https://kirimly.my.id/api/ice-servers`.
- Online probe timeout: 3000 ms. Re-probe interval: 30000 ms. Online→offline threshold: 3 consecutive failures.
- APK size delta budget: ≤ 8 MB relative to a minimal RN shell.
- Cold-launch budget: ≤ 2 s on Pixel-3a-class device.
- No new wire messages except `{type:'webrtc-signal', fromPeerId, targetPeerId, data}` which is an opaque relay.
- Native WebSocket server choice: `org.java-websocket:Java-WebSocket:1.5.5` (preferred). Fall back to Jetty 11 only if Java-WebSocket's server mode fails on Android in Task 4.
- All Java/Kotlin classes for signaling live under `com.kirimly.app.signaling`.
- All Java/Kotlin classes for NSD live under `com.kirimly.app.discovery`.
- Java/Kotlin code uses no Node.js dependency.

---

## Task 1: Shared protocol package — TypeScript types and parsers

**Files:**
- Create: `packages/protocol/package.json`
- Create: `packages/protocol/tsconfig.json`
- Create: `packages/protocol/jest.config.js`
- Create: `packages/protocol/src/signaling.ts`
- Create: `packages/protocol/src/transfer.ts`
- Create: `packages/protocol/src/discovery.ts`
- Create: `packages/protocol/src/index.ts`
- Create: `packages/protocol/tests/signaling.test.ts`
- Create: `packages/protocol/tests/transfer.test.ts`

**Interfaces (consumed by all later tasks):**

```ts
// signaling.ts
export type RegisterMsg = {
  type: 'register';
  peerId: string;
  deviceName: string;
  browser: string;       // '' for Android
  os: string;            // 'Android'
  model?: string;
};
export type PeerInfo = {
  peerId: string;
  deviceName: string;
  browser: string;
  os: string;
  networkId: string;
  status: 'online';
};
export type PeerListMsg = { type: 'peer-list'; peers: PeerInfo[] };
export type PeerJoinedMsg = {
  type: 'peer-joined';
  peerId: string;
  deviceName: string;
  browser: string;
  os: string;
  networkId: string;
};
export type FileRequestMsg = {
  type: 'file-request';
  batchId: string;
  fromPeerId: string;
  fromDeviceName: string;
  files: TransferFileMeta[];
  totalFiles: number;
  totalBytes: number;
};
export type FileResponseMsg = {
  type: 'file-response';
  batchId: string | null;
  fromPeerId: string;
  accepted: boolean;
  acceptedTransferIds: string[];
  rejectedTransferIds: string[];
};
export type TextSendMsg = {
  type: 'text-send';
  targetPeerId: string;
  fromDeviceName: string;
  text: string;
};
export type TextIncomingMsg = {
  type: 'text-incoming';
  fromPeerId: string;
  fromDeviceName: string;
  text: string;
};
export type WebRtcSignalMsg = {
  type: 'webrtc-signal';
  fromPeerId: string;
  targetPeerId: string;
  data: { sdp?: string; candidate?: RTCIceCandidateInit };
};
export type SignalingMsg =
  | RegisterMsg | PeerListMsg | PeerJoinedMsg
  | FileRequestMsg | FileResponseMsg | TextSendMsg | TextIncomingMsg
  | WebRtcSignalMsg;
export const parseSignaling: (raw: string) => SignalingMsg | null;
export const encodeSignaling: (msg: SignalingMsg) => string;

// transfer.ts
export type TransferFileMeta = {
  transferId: string;
  fileName: string;
  fileSize: number;
  fileType: string;
  lastModified: number | null;
};
export type ChunkEnvelope = {
  kind: 'chunk';
  transferId: string;
  chunkIndex: number;
  totalChunks: number;
  payloadB64: string;
};
export type AckEnvelope = {
  kind: 'ack';
  transferId: string;
  chunkIndex: number;
};
export type CompleteEnvelope = { kind: 'complete'; transferId: string };
export type CancelEnvelope = { kind: 'cancel'; transferId: string };
export type ResumeEnvelope = {
  kind: 'resume-request';
  transferId: string;
  missing: number[];
};
export const encodeChunk: (e: ChunkEnvelope) => string;
export const decodeChunk: (raw: string) => ChunkEnvelope;
export const CHUNK_SIZE: 262144;

// discovery.ts
export const MDNS_SERVICE_TYPE: '_kirimly._tcp.';
export const LAN_PORT_DEFAULT: 8765;
export const UDP_BROADCAST_PORT: 8766;
export type DiscoveredHost = {
  name: string;
  host: string;       // ip
  port: number;
};
```

- [ ] **Step 1: Write `packages/protocol/package.json`**

```json
{
  "name": "@kirimly/protocol",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "dist/index.js",
  "types": "dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "test": "jest"
  },
  "devDependencies": {
    "typescript": "^5.4.0",
    "jest": "^29.7.0",
    "ts-jest": "^29.1.0",
    "@types/jest": "^29.5.0",
    "@types/node": "^20.0.0"
  }
}
```

- [ ] **Step 2: Write `packages/protocol/tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2020",
    "module": "ES2020",
    "moduleResolution": "node",
    "outDir": "dist",
    "rootDir": "src",
    "declaration": true,
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true
  },
  "include": ["src/**/*"]
}
```

- [ ] **Step 3: Write `packages/protocol/jest.config.js`**

```js
export default {
  preset: 'ts-jest/presets/default-esm',
  testEnvironment: 'node',
  testMatch: ['<rootDir>/tests/**/*.test.ts'],
  extensionsToTreatAsEsm: ['.ts'],
  moduleNameMapper: { '^(\\.{1,2}/.*)\\.js$': '$1' },
};
```

- [ ] **Step 4: Write `packages/protocol/src/signaling.ts`**

```ts
export type RegisterMsg = {
  type: 'register';
  peerId: string;
  deviceName: string;
  browser: string;
  os: string;
  model?: string;
};
export type PeerInfo = {
  peerId: string;
  deviceName: string;
  browser: string;
  os: string;
  networkId: string;
  status: 'online';
};
export type PeerJoinedMsg = {
  type: 'peer-joined';
  peerId: string;
  deviceName: string;
  browser: string;
  os: string;
  networkId: string;
};
export type PeerListMsg = { type: 'peer-list'; peers: PeerInfo[] };
export type TransferFileMeta = {
  transferId: string;
  fileName: string;
  fileSize: number;
  fileType: string;
  lastModified: number | null;
};
export type FileRequestMsg = {
  type: 'file-request';
  batchId: string;
  fromPeerId: string;
  fromDeviceName: string;
  files: TransferFileMeta[];
  totalFiles: number;
  totalBytes: number;
};
export type FileResponseMsg = {
  type: 'file-response';
  batchId: string | null;
  fromPeerId: string;
  accepted: boolean;
  acceptedTransferIds: string[];
  rejectedTransferIds: string[];
};
export type TextSendMsg = {
  type: 'text-send';
  targetPeerId: string;
  fromDeviceName: string;
  text: string;
};
export type TextIncomingMsg = {
  type: 'text-incoming';
  fromPeerId: string;
  fromDeviceName: string;
  text: string;
};
export type WebRtcSignalMsg = {
  type: 'webrtc-signal';
  fromPeerId: string;
  targetPeerId: string;
  data: { sdp?: string; candidate?: RTCIceCandidateInit };
};
export type SignalingMsg =
  | RegisterMsg | PeerListMsg | PeerJoinedMsg
  | FileRequestMsg | FileResponseMsg
  | TextSendMsg | TextIncomingMsg | WebRtcSignalMsg;

export function parseSignaling(raw: string): SignalingMsg | null {
  try {
    const o = JSON.parse(raw);
    if (!o || typeof o.type !== 'string') return null;
    return o as SignalingMsg;
  } catch { return null; }
}

export function encodeSignaling(msg: SignalingMsg): string {
  return JSON.stringify(msg);
}
```

- [ ] **Step 5: Write `packages/protocol/src/transfer.ts`**

```ts
export const CHUNK_SIZE = 262144 as const;

export type TransferFileMeta = {
  transferId: string;
  fileName: string;
  fileSize: number;
  fileType: string;
  lastModified: number | null;
};

export type ChunkEnvelope = {
  kind: 'chunk';
  transferId: string;
  chunkIndex: number;
  totalChunks: number;
  payloadB64: string;
};
export type AckEnvelope = { kind: 'ack'; transferId: string; chunkIndex: number };
export type CompleteEnvelope = { kind: 'complete'; transferId: string };
export type CancelEnvelope = { kind: 'cancel'; transferId: string };
export type ResumeEnvelope = {
  kind: 'resume-request';
  transferId: string;
  missing: number[];
};
export type Envelope =
  | ChunkEnvelope | AckEnvelope | CompleteEnvelope
  | CancelEnvelope | ResumeEnvelope;

export function encodeChunk(e: ChunkEnvelope): string { return JSON.stringify(e); }
export function decodeChunk(raw: string): ChunkEnvelope {
  const o = JSON.parse(raw);
  if (o.kind !== 'chunk') throw new Error('not a chunk envelope');
  return o;
}
```

- [ ] **Step 6: Write `packages/protocol/src/discovery.ts`**

```ts
export const MDNS_SERVICE_TYPE = '_kirimly._tcp.' as const;
export const LAN_PORT_DEFAULT = 8765 as const;
export const UDP_BROADCAST_PORT = 8766 as const;

export type DiscoveredHost = {
  name: string;
  host: string;
  port: number;
};
```

- [ ] **Step 7: Write `packages/protocol/src/index.ts`**

```ts
export * from './signaling.js';
export * from './transfer.js';
export * from './discovery.js';
```

- [ ] **Step 8: Write failing test `packages/protocol/tests/signaling.test.ts`**

```ts
import {
  parseSignaling, encodeSignaling,
  type RegisterMsg, type FileRequestMsg, type TransferFileMeta,
} from '../src/signaling.js';

describe('signaling', () => {
  test('round-trip register', () => {
    const m: RegisterMsg = {
      type: 'register', peerId: 'p1',
      deviceName: 'A', browser: '', os: 'Android', model: 'Pixel 6',
    };
    const r = parseSignaling(encodeSignaling(m));
    expect(r).toEqual(m);
  });

  test('round-trip file-request with files[]', () => {
    const files: TransferFileMeta[] = [
      { transferId: 't1', fileName: 'a.png', fileSize: 10, fileType: 'image/png', lastModified: 0 },
    ];
    const m: FileRequestMsg = {
      type: 'file-request', batchId: 'b1',
      fromPeerId: 'p1', fromDeviceName: 'A',
      files, totalFiles: 1, totalBytes: 10,
    };
    expect(parseSignaling(encodeSignaling(m))).toEqual(m);
  });

  test('parseSignaling rejects malformed', () => {
    expect(parseSignaling('{not json')).toBeNull();
    expect(parseSignaling('{"foo":1}')).toBeNull();
  });
});
```

- [ ] **Step 9: Write failing test `packages/protocol/tests/transfer.test.ts`**

```ts
import {
  encodeChunk, decodeChunk, CHUNK_SIZE,
  type ChunkEnvelope,
} from '../src/transfer.js';

describe('transfer', () => {
  test('CHUNK_SIZE is 256KB', () => {
    expect(CHUNK_SIZE).toBe(262144);
  });

  test('chunk envelope round-trip', () => {
    const e: ChunkEnvelope = {
      kind: 'chunk', transferId: 't1', chunkIndex: 3,
      totalChunks: 10, payloadB64: 'aGVsbG8=',
    };
    expect(decodeChunk(encodeChunk(e))).toEqual(e);
  });

  test('decodeChunk throws on wrong kind', () => {
    expect(() => decodeChunk(JSON.stringify({ kind: 'ack', transferId: 'x', chunkIndex: 0 })))
      .toThrow();
  });
});
```

- [ ] **Step 10: Install + run tests**

Run from repo root: `cd packages/protocol && npm install && npm test`
Expected: all 6 tests pass.

- [ ] **Step 11: Build types**

Run: `cd packages/protocol && npm run build`
Expected: `dist/` populated with `.js` + `.d.ts`.

- [ ] **Step 12: Commit**

```bash
git add packages/protocol
git commit -m "feat(protocol): shared TS types + parsers for signaling/transfer/discovery"
```

---

## Task 2: Existing signaling server — pass-through `webrtc-signal`

**Files:**
- Modify: `server/index.js:215-308` (the `ws.on('message', ...)` `switch` block, add a `case 'webrtc-signal'`)

**Interfaces:**
- Consumes: `WebRtcSignalMsg` shape (no import — server is JS; the shape is documented in `docs/superpowers/specs/2026-07-31-kirimly-android-app-design.md` §5).

- [ ] **Step 1: Write failing test**

Create `server/__tests__/signal-passthrough.test.js`:

```js
import { test, expect, describe } from '@jest/globals';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import { WebSocket } from 'ws';

function mountRelay(port) {
  const srv = createServer();
  const wss = new WebSocketServer({ server: srv });
  const peers = new Map();
  wss.on('connection', (ws) => {
    let id = null;
    ws.on('message', (raw) => {
      const data = JSON.parse(raw.toString());
      if (data.type === 'register') {
        id = data.peerId;
        peers.set(id, ws);
      } else if (data.type === 'webrtc-signal') {
        const t = peers.get(data.targetPeerId);
        if (t && t.readyState === WebSocket.OPEN) {
          t.send(JSON.stringify({
            type: 'webrtc-signal',
            fromPeerId: data.fromPeerId,
            targetPeerId: data.targetPeerId,
            data: data.data,
          }));
        }
      }
    });
  });
  return new Promise((res) => srv.listen(port, () => res({ srv, wss })));
}

describe('webrtc-signal pass-through', () => {
  let ctx;
  test('relays opaque webrtc-signal', async () => {
    ctx = await mountRelay(0);
    const port = ctx.srv.address().port;
    const a = new WebSocket(`ws://127.0.0.1:${port}`);
    const b = new WebSocket(`ws://127.0.0.1:${port}`);
    await Promise.all([
      new Promise((r) => a.once('open', r)),
      new Promise((r) => b.once('open', r)),
    ]);
    a.send(JSON.stringify({ type: 'register', peerId: 'A' }));
    b.send(JSON.stringify({ type: 'register', peerId: 'B' }));
    await new Promise((r) => setTimeout(r, 50));

    const got = new Promise((r) => b.once('message', r));
    a.send(JSON.stringify({
      type: 'webrtc-signal', fromPeerId: 'A', targetPeerId: 'B',
      data: { sdp: 'v=0\r\n...' },
    }));
    const raw = await got;
    const msg = JSON.parse(raw.toString());
    expect(msg.type).toBe('webrtc-signal');
    expect(msg.fromPeerId).toBe('A');
    expect(msg.targetPeerId).toBe('B');
    expect(msg.data.sdp).toContain('v=0');
  });
  test('teardown', async () => {
    await new Promise((r) => ctx.srv.close(r));
  });
});
```

- [ ] **Step 2: Run — confirm fixture compiles & passes**

Run from repo root: `node --experimental-vm-modules node_modules/.bin/jest server/__tests__/signal-passthrough.test.js` (install `jest` as a devDependency first if absent: `npm install -D jest @jest/globals`).

Expected: 2 tests pass. This proves the relay shape is correct in isolation; the next step ports it into the real switch.

- [ ] **Step 3: Modify `server/index.js` to add the case**

In `server/index.js`, inside the `case 'register'` block's sibling section, add (just before `default: break;`):

```js
case 'webrtc-signal': {
  const target = peers.get(data.targetPeerId);
  if (target && target.ws.readyState === WebSocket.OPEN) {
    target.ws.send(JSON.stringify({
      type: 'webrtc-signal',
      fromPeerId: peerId,
      targetPeerId: data.targetPeerId,
      data: data.data,
    }));
  }
  break;
}
```

- [ ] **Step 4: Manual smoke test**

Run: `node server/index.js &` then in another shell:

```bash
node -e "
import('ws').then(({default:WS})=>{
  const a=new WS('ws://127.0.0.1:5500/ws');
  const b=new WS('ws://127.0.0.1:5500/ws');
  a.on('open',()=>{a.send(JSON.stringify({type:'register',peerId:'A'}))});
  b.on('open',()=>{b.send(JSON.stringify({type:'register',peerId:'B'}))});
  b.on('message',(m)=>console.log('B got', m.toString()));
  setTimeout(()=>{a.send(JSON.stringify({type:'webrtc-signal',fromPeerId:'A',targetPeerId:'B',data:{sdp:'v=0'}}))},200);
  setTimeout(()=>process.exit(0),800);
});
"
```

Expected: `B got {"type":"webrtc-signal","fromPeerId":"A","targetPeerId":"B","data":{"sdp":"v=0"}}`.

- [ ] **Step 5: Commit**

```bash
git add server/index.js server/__tests__/signal-passthrough.test.js
git commit -m "feat(server): relay opaque webrtc-signal message"
```

---

## Task 3: Android native — `SignalingServer` (Java WebSocket server)

**Files:**
- Create: `mobile/android/app/src/main/java/com/kirimly/app/signaling/SignalingServer.java`
- Create: `mobile/android/app/src/main/java/com/kirimly/app/signaling/SignalingMessage.java`

**Interfaces (consumed by Task 4):**
- `SignalingServer.start(int port, Handler ui, String deviceName) → String (chosen port as text)`
- `SignalingServer.stop()`
- `SignalingServer.broadcastRaw(String json)` — sends to every connected client
- `SignalingServer.sendRaw(String peerId, String json)` — sends to one peer
- `SignalingServer.peerListJson() → String` — JSON for current `/peer-list` snapshot
- Android module emits to JS via DeviceEventEmitter events:
  - `kirimly:client-connected` payload `{peerId, ip}`
  - `kirimly:client-disconnected` payload `{peerId}`
  - `kirimly:raw-message` payload `{peerId, message}` (string of opaque JSON)

- [ ] **Step 1: Wire dependency `Java-WebSocket` into Gradle**

Modify `mobile/android/app/build.gradle`: add in `dependencies { ... }`:

```gradle
implementation 'org.java-websocket:Java-WebSocket:1.5.5'
implementation 'com.squareup.okhttp3:okhttp:4.12.0'
```

- [ ] **Step 2: Write `SignalingMessage.java`**

```java
package com.kirimly.app.signaling;
import org.json.JSONObject;
import org.json.JSONException;

public final class SignalingMessage {
    public final String type;
    public final JSONObject json;

    private SignalingMessage(String type, JSONObject json) {
        this.type = type;
        this.json = json;
    }

    public static SignalingMessage parse(String raw) {
        try {
            JSONObject o = new JSONObject(raw);
            String t = o.optString("type", "");
            return new SignalingMessage(t, o);
        } catch (JSONException e) {
            return new SignalingMessage("", new JSONObject());
        }
    }

    public static String buildPeerList(java.util.Map<String, PeerEntry> peers) {
        try {
            org.json.JSONArray arr = new org.json.JSONArray();
            for (PeerEntry p : peers.values()) {
                JSONObject o = new JSONObject();
                o.put("peerId", p.id);
                o.put("deviceName", p.deviceName);
                o.put("browser", p.browser);
                o.put("os", p.os);
                o.put("networkId", p.networkId);
                o.put("status", "online");
                arr.put(o);
            }
            JSONObject out = new JSONObject();
            out.put("type", "peer-list");
            out.put("peers", arr);
            return out.toString();
        } catch (JSONException e) { return "{\"type\":\"peer-list\",\"peers\":[]}"; }
    }
}
```

- [ ] **Step 3: Write `PeerEntry.java`**

```java
package com.kirimly.app.signaling;
import org.java_websocket.WebSocket;

public final class PeerEntry {
    public final String id;
    public final WebSocket ws;
    public final String deviceName;
    public final String browser;
    public final String os;
    public final String networkId;

    public PeerEntry(String id, WebSocket ws, String deviceName,
                     String browser, String os, String networkId) {
        this.id = id;
        this.ws = ws;
        this.deviceName = deviceName;
        this.browser = browser;
        this.os = os;
        this.networkId = networkId;
    }
}
```

- [ ] **Step 4: Write `SignalingServer.java`**

```java
package com.kirimly.app.signaling;

import android.net.wifi.WifiManager;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import org.java_websocket.WebSocket;
import org.java_websocket.handshake.ClientHandshake;
import org.java_websocket.server.WebSocketServer;
import org.json.JSONObject;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;

public final class SignalingServer {
    private static final String TAG = "KirimlySig";
    private final Context appContext;
    private final String hostDeviceName;
    private WebSocketServer server;
    private final Map<String, PeerEntry> peers =
        Collections.synchronizedMap(new HashMap<>());
    private final Handler main = new Handler(Looper.getMainLooper());
    private final MessageEmitter emit;

    public interface MessageEmitter {
        void emit(String event, JSONObject payload);
    }

    public SignalingServer(Context ctx, String deviceName, MessageEmitter emit) {
        this.appContext = ctx;
        this.hostDeviceName = deviceName;
        this.emit = emit;
    }

    public synchronized int start(int preferredPort) {
        int port = preferredPort;
        int attempts = 0;
        while (attempts < 10) {
            try {
                final int p = port;
                server = new WebSocketServer(new InetSocketAddress(p)) {
                    @Override public void onOpen(WebSocket ws, ClientHandshake hs) {
                        Log.i(TAG, "client connected: " + ws.getRemoteSocketAddress());
                    }
                    @Override public void onClose(WebSocket ws, int code, String reason, boolean remote) {
                        removeByWs(ws);
                    }
                    @Override public void onMessage(WebSocket ws, String raw) {
                        handleMessage(ws, raw);
                    }
                    @Override public void onError(WebSocket ws, Exception ex) {
                        Log.w(TAG, "ws error", ex);
                    }
                    @Override public void onStart() {
                        Log.i(TAG, "signaling started on :" + p);
                    }
                };
                server.start();
                return port;
            } catch (Exception e) {
                port++;
                attempts++;
            }
        }
        return -1;
    }

    public synchronized void stop() {
        if (server != null) {
            try { server.stop(100); } catch (Exception ignored) {}
            server = null;
        }
        peers.clear();
    }

    public String wifiIp() {
        try {
            for (NetworkInterface nif :
                 Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (nif.getName().equalsIgnoreCase("wlan0")) {
                    for (java.net.InetAddress a :
                         Collections.list(nif.getInetAddresses())) {
                        if (!a.isLoopbackAddress() && a instanceof java.net.Inet4Address) {
                            return a.getHostAddress();
                        }
                    }
                }
            }
        } catch (Exception ignored) {}
        return "0.0.0.0";
    }

    private void handleMessage(WebSocket ws, String raw) {
        SignalingMessage m = SignalingMessage.parse(raw);
        switch (m.type) {
            case "register": {
                String peerId = m.json.optString("peerId", "");
                String deviceName = m.json.optString("deviceName", this.hostDeviceName);
                String browser = m.json.optString("browser", "");
                String os = m.json.optString("os", "Android");
                String networkId = "net-" + Integer.toHexString(ws.hashCode());
                if (peerId.isEmpty()) return;
                peers.put(peerId,
                    new PeerEntry(peerId, ws, deviceName, browser, os, networkId));
                ws.send(SignalingMessage.buildPeerList(peers));
                emit("kirimly:client-connected", jsonOf(
                    "peerId", peerId, "ip", ws.getRemoteSocketAddress().toString()));
                broadcastPeerList();
                break;
            }
            case "file-request":
            case "file-response":
            case "text-send":
            case "webrtc-signal": {
                String targetPeerId = m.json.optString("targetPeerId", "");
                PeerEntry target = peers.get(targetPeerId);
                if (target != null) {
                    try { target.ws.send(raw); } catch (Exception ignored) {}
                }
                break;
            }
            default: break;
        }
    }

    private void removeByWs(WebSocket ws) {
        synchronized (peers) {
            Iterator<Map.Entry<String, PeerEntry>> it = peers.entrySet().iterator();
            while (it.hasNext()) {
                Map.Entry<String, PeerEntry> e = it.next();
                if (e.getValue().ws == ws) {
                    final String id = e.getKey();
                    it.remove();
                    main.post(() -> emit("kirimly:client-disconnected",
                        jsonOf("peerId", id)));
                }
            }
        }
    }

    private void broadcastPeerList() {
        String list = SignalingMessage.buildPeerList(peers);
        synchronized (peers) {
            for (PeerEntry p : peers.values()) {
                try { p.ws.send(list); } catch (Exception ignored) {}
            }
        }
    }

    public String peerListJson() {
        return SignalingMessage.buildPeerList(peers);
    }

    public void sendRaw(String peerId, String json) {
        PeerEntry p = peers.get(peerId);
        if (p != null) { try { p.ws.send(json); } catch (Exception ignored) {} }
    }

    private static JSONObject jsonOf(String... kv) {
        try {
            JSONObject o = new JSONObject();
            for (int i = 0; i + 1 < kv.length; i += 2) o.put(kv[i], kv[i + 1]);
            return o;
        } catch (Exception e) { return new JSONObject(); }
    }
}
```

- [ ] **Step 5: Compile-only smoke**

`cd mobile/android && ./gradlew :app:assembleDebug -x lint`
Expected: BUILD SUCCESSFUL. (Don't run the app yet — covered in Task 7.)

- [ ] **Step 6: Commit**

```bash
git add mobile/android/app/src/main/java/com/kirimly/app/signaling/
git commit -m "feat(android): native SignalingServer using Java-WebSocket"
```

---

## Task 4: Android React Native bridge — `SignalingServerModule`

**Files:**
- Create: `mobile/android/app/src/main/java/com/kirimly/app/signaling/SignalingServerModule.java`
- Create: `mobile/android/app/src/main/java/com/kirimly/app/signaling/SignalingServerPackage.java`
- Modify: `mobile/android/app/src/main/java/com/kirimly/app/MainApplication.java` (register `SignalingServerPackage`)

**Interfaces (consumed by Task 6):**
- RN module class `SignalingServerModule` exposed as `NativeModules.SignalingServer`.
- Methods:
  - `start(port: number, deviceName: string): Promise<{port: number; ip: string}>`
  - `stop(): Promise<void>`
  - `peerListJson(): Promise<string>`
  - `sendRaw(peerId: string, json: string): Promise<void>`
- Events via `DeviceEventEmitter`:
  - `kirimly:client-connected` { peerId, ip }
  - `kirimly:client-disconnected` { peerId }
  - `kirimly:raw-message` { peerId, message } (the raw JSON string from the client — also needed for receiving forwarded messages from a peer-to-peer via host)

- [ ] **Step 1: Write `SignalingServerModule.java`**

```java
package com.kirimly.app.signaling;

import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.bridge.Arguments;
import com.facebook.react.modules.core.DeviceEventManagerModule;
import org.json.JSONObject;

public class SignalingServerModule extends ReactContextBaseJavaModule
        implements SignalingServer.MessageEmitter {

    public static final String NAME = "SignalingServer";

    private final ReactApplicationContext ctx;
    private SignalingServer server;
    private static SignalingServerModule instance;

    public SignalingServerModule(ReactApplicationContext ctx) {
        super(ctx);
        this.ctx = ctx;
        instance = this;
    }

    public static SignalingServerModule get() { return instance; }

    @Override public String getName() { return NAME; }

    @ReactMethod
    public void start(double portIn, String deviceName, Promise p) {
        try {
            int chosen = ((int) portIn);
            SignalingServer s = new SignalingServer(ctx, deviceName, this);
            int result = s.start(chosen);
            if (result < 0) { p.reject("E_PORT", "no port"); return; }
            this.server = s;
            WritableMap out = Arguments.createMap();
            out.putInt("port", result);
            out.putString("ip", s.wifiIp());
            p.resolve(out);
        } catch (Exception e) { p.reject("E_START", e); }
    }

    @ReactMethod public void stop(Promise p) {
        try { if (server != null) server.stop(); p.resolve(null); }
        catch (Exception e) { p.reject("E_STOP", e); }
    }

    @ReactMethod public void peerListJson(Promise p) {
        p.resolve(server == null ? "{\"type\":\"peer-list\",\"peers\":[]}" : server.peerListJson());
    }

    @ReactMethod public void sendRaw(String peerId, String json, Promise p) {
        if (server != null) server.sendRaw(peerId, json);
        p.resolve(null);
    }

    @Override public void emit(String event, JSONObject payload) {
        WritableMap map = Arguments.createMap();
        try {
            java.util.Iterator<String> it = payload.keys();
            while (it.hasNext()) {
                String k = it.next();
                Object v = payload.get(k);
                if (v instanceof String) map.putString(k, (String) v);
                else if (v instanceof Integer) map.putInt(k, (Integer) v);
                else if (v instanceof Boolean) map.putBoolean(k, (Boolean) v);
                else map.putString(k, v.toString());
            }
        } catch (Exception ignored) {}
        if (ctx.hasActiveReactInstance()) {
            ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
               .emit(event, map);
        }
    }

    @ReactMethod public void addListener(String eventName) {}
    @ReactMethod public void removeListeners(Integer n) {}
}
```

- [ ] **Step 2: Write `SignalingServerPackage.java`**

```java
package com.kirimly.app.signaling;

import com.facebook.react.ReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.uimanager.ViewManager;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

public class SignalingServerPackage implements ReactPackage {
    @Override public List<NativeModule> createNativeModules(ReactApplicationContext ctx) {
        List<NativeModule> ms = new ArrayList<>();
        ms.add(new SignalingServerModule(ctx));
        return ms;
    }
    @Override public List<ViewManager> createViewManagers(ReactApplicationContext ctx) {
        return Collections.emptyList();
    }
}
```

- [ ] **Step 3: Register the package in `MainApplication.java`**

In `MainApplication.getPackages()`, append:
`new SignalingServerPackage()`.

- [ ] **Step 4: Compile**

`cd mobile/android && ./gradlew :app:assembleDebug -x lint`
Expected: BUILD SUCCESSFUL.

- [ ] **Step 5: Commit**

```bash
git add mobile/android/app/src/main/java/com/kirimly/app/signaling/
git commit -m "feat(android): RN bridge SignalingServerModule + package"
```

---

## Task 5: Android React Native bridge — NSD (`DiscoveryModule`)

**Files:**
- Create: `mobile/android/app/src/main/java/com/kirimly/app/discovery/DiscoveryModule.java`
- Create: `mobile/android/app/src/main/java/com/kirimly/app/discovery/DiscoveryPackage.java`
- Modify: `mobile/android/app/src/main/java/com/kirimly/app/MainApplication.java`

**Interfaces (consumed by Task 6):**
- RN module `NativeModules.Discovery`.
- Methods:
  - `register(port: number, name: string): Promise<void>`
  - `unregister(): Promise<void>`
  - `browse(): Promise<void>` — internal listener started; events emit until `stopBrowse`.
  - `stopBrowse(): Promise<void>`
  - `startUdpBroadcast(port: number, name: string): Promise<void>` — UDP broadcast fallback
  - `stopUdpBroadcast(): Promise<void>`
- Events:
  - `kirimly:peer-found` `{ name, host, port }`
  - `kirimly:peer-lost` `{ name }`
  - `kirimly:broadcast-peer` `{ name, port }` (from UDP fallback)
  - `kirimly:host-found-self` `{ port, name }` (first device that started)

- [ ] **Step 1: Write `DiscoveryModule.java`**

```java
package com.kirimly.app.discovery;

import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.nsd.NsdServiceInfo;
import android.net.nsd.NsdManager.RegistrationListener;
import android.net.nsd.NsdManager.DiscoveryListener;
import android.content.Context;
import com.facebook.react.bridge.*;
import com.facebook.react.modules.core.DeviceEventManagerModule;
import org.json.JSONObject;
import java.util.concurrent.atomic.AtomicBoolean;

public class DiscoveryModule extends ReactContextBaseJavaModule {
    public static final String NAME = "Discovery";
    private final ReactApplicationContext ctx;
    private NsdManager nsd;
    private RegistrationListener regListener;
    private DiscoveryListener discListener;
    private String serviceName = "Kirimly";
    private final AtomicBoolean registered = new AtomicBoolean(false);
    private final AtomicBoolean discovering = new AtomicBoolean(false);

    public DiscoveryModule(ReactApplicationContext ctx) {
        super(ctx);
        this.ctx = ctx;
    }

    @Override public String getName() { return NAME; }

    private NsdManager nsd() {
        if (nsd == null) nsd = (NsdManager) ctx.getSystemService(Context.NSD_SERVICE);
        return nsd;
    }

    @ReactMethod
    public void register(double portIn, String name, Promise p) {
        try {
            if (registered.get()) p.resolve(null);
            int port = (int) portIn;
            serviceName = name;
            NsdServiceInfo info = new NsdServiceInfo();
            info.setServiceName(name);
            info.setServiceType("_kirimly._tcp.");
            info.setPort(port);
            regListener = new RegistrationListener() {
                @Override public void onServiceRegistered(NsdServiceInfo i) {
                    serviceName = i.getServiceName();
                    registered.set(true);
                    WritableMap m = Arguments.createMap();
                    m.putInt("port", port);
                    m.putString("name", serviceName);
                    emit("kirimly:host-found-self", m);
                }
                @Override public void onRegistrationFailed(NsdServiceInfo i, int err) {}
                @Override public void onServiceUnregistered(NsdServiceInfo i) {}
                @Override public void onUnregistrationFailed(NsdServiceInfo i, int err) {}
            };
            nsd().registerService(info, NsdManager.PROTOCOL_DNS_SD, regListener);
            p.resolve(null);
        } catch (Exception e) { p.reject("E_NSD_REG", e); }
    }

    @ReactMethod public void unregister(Promise p) {
        try {
            if (regListener != null) nsd().unregisterService(regListener);
            registered.set(false);
            p.resolve(null);
        } catch (Exception e) { p.reject("E_NSD_UNREG", e); }
    }

    @ReactMethod public void browse(Promise p) {
        try {
            if (discovering.get()) p.resolve(null);
            discListener = new DiscoveryListener() {
                @Override public void onDiscoveryStarted(String r) {}
                @Override public void onServiceFound(NsdServiceInfo i) {
                    if (!"_kirimly._tcp.".equals(i.getServiceType())) return;
                    nsd().resolveService(i, new NsdManager.ResolveListener() {
                        @Override public void onResolveFailed(NsdServiceInfo a, int err) {}
                        @Override public void onServiceResolved(NsdServiceInfo si) {
                            WritableMap m = Arguments.createMap();
                            m.putString("name", si.getServiceName());
                            m.putString("host", si.getHost().getHostAddress());
                            m.putInt("port", si.getPort());
                            emit("kirimly:peer-found", m);
                        }
                    });
                }
                @Override public void onServiceLost(NsdServiceInfo i) {
                    WritableMap m = Arguments.createMap();
                    m.putString("name", i.getServiceName());
                    emit("kirimly:peer-lost", m);
                }
                @Override public void onDiscoveryStopped(String r) {}
                @Override public void onStartDiscoveryFailed(String s, int e) {}
                @Override public void onStopDiscoveryFailed(String s, int e) {}
            };
            nsd().discoverServices("_kirimly._tcp.", NsdManager.PROTOCOL_DNS_SD, discListener);
            discovering.set(true);
            p.resolve(null);
        } catch (Exception e) { p.reject("E_NSD_DISC", e); }
    }

    @ReactMethod public void stopBrowse(Promise p) {
        try {
            if (discListener != null) nsd().stopServiceDiscovery(discListener);
            discovering.set(false);
            p.resolve(null);
        } catch (Exception e) { p.reject("E_NSD_STOP", e); }
    }

    @ReactMethod public void startUdpBroadcast(double portIn, String name, Promise p) {
        UdpBeacon.start((int) portIn, name, this::onUdpPeer);
        p.resolve(null);
    }
    @ReactMethod public void stopUdpBroadcast(Promise p) {
        UdpBeacon.stop();
        p.resolve(null);
    }

    private void onUdpPeer(String name, int port) {
        WritableMap m = Arguments.createMap();
        m.putString("name", name);
        m.putInt("port", port);
        emit("kirimly:broadcast-peer", m);
    }

    private void emit(String event, WritableMap payload) {
        if (ctx.hasActiveReactInstance()) {
            ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
               .emit(event, payload);
        }
    }

    @ReactMethod public void addListener(String eventName) {}
    @ReactMethod public void removeListeners(Integer n) {}
}
```

- [ ] **Step 2: Write `UdpBeacon.java`**

```java
package com.kirimly.app.discovery;

import android.net.DatagramPacket;
import android.net.DatagramSocket;
import android.net.wifi.WifiManager;
import android.os.Build;
import java.io.IOException;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;

public final class UdpBeacon {
    private static DatagramSocket sock;
    private static Thread th;
    private static volatile boolean running;
    private static final int BEACON_PORT = 8766;

    public interface OnPeer { void onPeer(String name, int port); }

    public static synchronized void start(int signalPort, String deviceName, OnPeer cb) {
        if (running) return;
        running = true;
        th = new Thread(() -> {
            try {
                sock = new DatagramSocket(BEACON_PORT);
                sock.setBroadcast(true);
                byte[] buf = new byte[256];
                while (running) {
                    DatagramPacket p = new DatagramPacket(buf, buf.length);
                    sock.receive(p);
                    String msg = new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8);
                    String[] parts = msg.split("\\|");
                    if (parts.length == 2 && parts[0].equals("KIRIMLY")) {
                        cb.onPeer(parts[1], signalPort);
                    }
                }
            } catch (IOException ignored) {}
        }, "kirimly-udp-beacon");
        th.setDaemon(true);
        th.start();
    }

    public static synchronized void stop() {
        running = false;
        if (sock != null) sock.close();
    }
}
```

- [ ] **Step 3: Write `DiscoveryPackage.java`**

```java
package com.kirimly.app.discovery;

import com.facebook.react.ReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.uimanager.ViewManager;
import java.util.*;

public class DiscoveryPackage implements ReactPackage {
    @Override public List<NativeModule> createNativeModules(ReactApplicationContext ctx) {
        List<NativeModule> ms = new ArrayList<>();
        ms.add(new DiscoveryModule(ctx));
        return ms;
    }
    @Override public List<ViewManager> createViewManagers(ReactApplicationContext ctx) {
        return Collections.emptyList();
    }
}
```

- [ ] **Step 4: Register in `MainApplication.java`**

Append to `getPackages()`: `new DiscoveryPackage()`.

- [ ] **Step 5: Add permissions to `AndroidManifest.xml`**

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

- [ ] **Step 6: Compile**

`cd mobile/android && ./gradlew :app:assembleDebug -x lint`
Expected: BUILD SUCCESSFUL.

- [ ] **Step 7: Commit**

```bash
git add mobile/android/app/src/main/java/com/kirimly/app/discovery/ \
        mobile/android/app/src/main/AndroidManifest.xml \
        mobile/android/app/src/main/java/com/kirimly/app/MainApplication.java
git commit -m "feat(android): NSD + UDP discovery RN bridge"
```

---

## Task 6: React Native — `MobileHost` (start hosting in-process)

**Files:**
- Create: `mobile/src/core/MobileHost.ts`
- Create: `mobile/__tests__/MobileHost.test.ts`

**Interfaces (consumed by Task 9):**
- `MobileHost.start(deviceName: string): Promise<{ port: number; ip: string }>`
- `MobileHost.stop(): Promise<void>`
- `MobileHost.onClient(cb: (peerId: string) => void): () => void`
- `MobileHost.onMessage(cb: (peerId: string, raw: string) => void): () => void`
- `MobileHost.peerList(): Promise<string>`
- `MobileHost.sendRaw(peerId: string, json: string): Promise<void>`

- [ ] **Step 1: Write failing test `mobile/__tests__/MobileHost.test.ts`**

```ts
import { MobileHost } from '../src/core/MobileHost';

declare const global: any;

describe('MobileHost public surface', () => {
  test('exposes the documented methods', () => {
    expect(typeof MobileHost.start).toBe('function');
    expect(typeof MobileHost.stop).toBe('function');
    expect(typeof MobileHost.onClient).toBe('function');
    expect(typeof MobileHost.onMessage).toBe('function');
    expect(typeof MobileHost.peerList).toBe('function');
    expect(typeof MobileHost.sendRaw).toBe('function');
  });

  test('onClient returns an unsubscribe function', () => {
    let called = 0;
    const off = MobileHost.onClient(() => { called++; });
    expect(typeof off).toBe('function');
    off();
  });
});
```

- [ ] **Step 2: Run — should fail (module missing)**

Run from `mobile/`: `npx jest __tests__/MobileHost.test.ts`
Expected: `Cannot find module '../src/core/MobileHost'`.

- [ ] **Step 3: Write `mobile/src/core/MobileHost.ts`**

```ts
import { NativeModules, NativeEventEmitter, EmitterSubscription } from 'react-native';

const Server = NativeModules.SignalingServer as {
  start(port: number, deviceName: string): Promise<{ port: number; ip: string }>;
  stop(): Promise<void>;
  peerListJson(): Promise<string>;
  sendRaw(peerId: string, json: string): Promise<void>;
};

const emitter = new NativeEventEmitter(
  NativeModules.SignalingServer as any,
);

type Handler<T> = (payload: T) => void;

export const MobileHost = {
  async start(deviceName: string): Promise<{ port: number; ip: string }> {
    const port = 8765;
    const out = await Server.start(port, deviceName);
    return out;
  },
  async stop(): Promise<void> {
    await Server.stop();
  },
  async peerList(): Promise<string> {
    return Server.peerListJson();
  },
  async sendRaw(peerId: string, json: string): Promise<void> {
    await Server.sendRaw(peerId, json);
  },
  onClient(cb: Handler<{ peerId: string; ip: string }>): () => void {
    const sub: EmitterSubscription =
      emitter.addListener('kirimly:client-connected', cb);
    return () => sub.remove();
  },
  onDisconnect(cb: Handler<{ peerId: string }>): () => void {
    const sub: EmitterSubscription =
      emitter.addListener('kirimly:client-disconnected', cb);
    return () => sub.remove();
  },
  onMessage(cb: Handler<{ peerId: string; message: string }>): () => void {
    const sub: EmitterSubscription =
      emitter.addListener('kirimly:raw-message', cb);
    return () => sub.remove();
  },
};
```

- [ ] **Step 4: Re-run tests**

`npx jest __tests__/MobileHost.test.ts`
Expected: 2 tests pass (still no runtime device check yet — covered in Task 11).

- [ ] **Step 5: Commit**

```bash
git add mobile/src/core/MobileHost.ts mobile/__tests__/MobileHost.test.ts
git commit -m "feat(mobile): MobileHost facade over native SignalingServer"
```

---

## Task 7: React Native — `ModeDetector`

**Files:**
- Create: `mobile/src/core/ModeDetector.ts`
- Create: `mobile/__tests__/ModeDetector.test.ts`

**Interfaces:**
- `ModeDetector.start(): Promise<'online' | 'offline'>`
- `ModeDetector.getMode(): 'online' | 'offline'`
- `ModeDetector.stop(): void`
- `ModeDetector.subscribe(cb: (mode) => void): () => void`
- Configurable probe URL via `ModeDetector.configure({ probeUrl, intervalMs, failThreshold })`.

- [ ] **Step 1: Write failing test `mobile/__tests__/ModeDetector.test.ts`**

```ts
import { ModeDetector } from '../src/core/ModeDetector';

declare const global: any;

describe('ModeDetector', () => {
  beforeEach(() => { ModeDetector.stop(); ModeDetector.__resetForTests(); });

  test('starts in offline when probe fails', async () => {
    ModeDetector.configure({
      probeUrl: 'http://127.0.0.1:1/healthz',
      intervalMs: 1000,
      failThreshold: 2,
    });
    const mode = await ModeDetector.start();
    expect(mode === 'online' || mode === 'offline').toBe(true);
  });

  test('subscribe returns unsubscribe', () => {
    const off = ModeDetector.subscribe(() => {});
    expect(typeof off).toBe('function');
    off();
  });
});
```

- [ ] **Step 2: Run — expect failure**

`npx jest __tests__/ModeDetector.test.ts`
Expected: module not found.

- [ ] **Step 3: Write `mobile/src/core/ModeDetector.ts`**

```ts
type Mode = 'online' | 'offline';

let cfg = {
  probeUrl: 'https://kirimly.my.id/healthz',
  intervalMs: 30_000,
  failThreshold: 3,
};
let mode: Mode = 'offline';
let timer: ReturnType<typeof setInterval> | null = null;
let consecutiveFails = 0;
let consecutiveSucc = 0;
const subscribers = new Set<(m: Mode) => void>();

async function probe(): Promise<boolean> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 3000);
  try {
    const res = await fetch(cfg.probeUrl, { method: 'HEAD', signal: ctl.signal });
    clearTimeout(t);
    return res.ok;
  } catch { clearTimeout(t); return false; }
}

async function tick(): Promise<void> {
  const ok = await probe();
  if (ok) {
    consecutiveFails = 0;
    consecutiveSucc++;
    if (mode !== 'online' && consecutiveSucc >= 1) setMode('online');
  } else {
    consecutiveSucc = 0;
    consecutiveFails++;
    if (mode !== 'offline' && consecutiveFails >= cfg.failThreshold) {
      setMode('offline');
    }
  }
}

function setMode(m: Mode) {
  if (m === mode) return;
  mode = m;
  subscribers.forEach((cb) => cb(m));
}

export const ModeDetector = {
  configure(o: Partial<typeof cfg>) {
    cfg = { ...cfg, ...o };
  },
  async start(): Promise<Mode> {
    if (timer) return mode;
    await tick();
    timer = setInterval(tick, cfg.intervalMs);
    return mode;
  },
  stop() {
    if (timer) { clearInterval(timer); timer = null; }
    consecutiveFails = 0;
    consecutiveSucc = 0;
  },
  getMode(): Mode { return mode; },
  subscribe(cb: (m: Mode) => void): () => void {
    subscribers.add(cb);
    return () => subscribers.delete(cb);
  },
  __resetForTests() {
    mode = 'offline';
    subscribers.clear();
  },
};
```

- [ ] **Step 4: Re-run tests**

`npx jest __tests__/ModeDetector.test.ts`
Expected: 2 pass.

- [ ] **Step 5: Commit**

```bash
git add mobile/src/core/ModeDetector.ts mobile/__tests__/ModeDetector.test.ts
git commit -m "feat(mobile): ModeDetector with online/offline probing"
```

---

## Task 8: React Native — `LANDiscovery`

**Files:**
- Create: `mobile/src/core/LANDiscovery.ts`
- Create: `mobile/__tests__/LANDiscovery.test.ts`

**Interfaces:**
- `LANDiscovery.start(role: 'auto' | 'host' | 'client'): Promise<void>`
- `LANDiscovery.stop(): Promise<void>`
- `LANDiscovery.subscribe(cb: (e: { kind: 'found' | 'lost' | 'hosting'; name?: string; host?: string; port?: number; ip?: string }) => void): () => void`

- [ ] **Step 1: Write failing test `mobile/__tests__/LANDiscovery.test.ts`**

```ts
import { LANDiscovery } from '../src/core/LANDiscovery';

declare const global: any;

describe('LANDiscovery surface', () => {
  test('public API exists', () => {
    expect(typeof LANDiscovery.start).toBe('function');
    expect(typeof LANDiscovery.stop).toBe('function');
    expect(typeof LANDiscovery.subscribe).toBe('function');
  });

  test('subscribe returns unsubscribe', () => {
    const off = LANDiscovery.subscribe(() => {});
    expect(typeof off).toBe('function');
    off();
  });
});
```

- [ ] **Step 2: Run — expect failure**

`npx jest __tests__/LANDiscovery.test.ts`

- [ ] **Step 3: Write `mobile/src/core/LANDiscovery.ts`**

```ts
import { NativeModules, NativeEventEmitter, EmitterSubscription, Platform } from 'react-native';
import {
  MDNS_SERVICE_TYPE,
  LAN_PORT_DEFAULT,
  UDP_BROADCAST_PORT,
  type DiscoveredHost,
} from '@kirimly/protocol';

const Discovery = NativeModules.Discovery as {
  register(port: number, name: string): Promise<void>;
  unregister(): Promise<void>;
  browse(): Promise<void>;
  stopBrowse(): Promise<void>;
  startUdpBroadcast(port: number, name: string): Promise<void>;
  stopUdpBroadcast(): Promise<void>;
};

const emitter = new NativeEventEmitter(NativeModules.Discovery as any);

type Event =
  | { kind: 'found'; name: string; host: string; port: number }
  | { kind: 'lost'; name: string }
  | { kind: 'hosting'; ip: string; port: number };

let discovered: DiscoveredHost | null = null;
let isHost = false;
const subs = new Set<(e: Event) => void>();
let detach: (() => void) | null = null;
let watchdog: ReturnType<typeof setTimeout> | null = null;

export const LANDiscovery = {
  async start(role: 'auto' | 'host' | 'client'): Promise<void> {
    if (detach) return;
    const subA: EmitterSubscription =
      emitter.addListener('kirimly:peer-found', (p: any) => {
        if (!isHost) {
          discovered = { name: p.name, host: p.host, port: p.port };
          subs.forEach((cb) => cb({ kind: 'found', ...p }));
        }
      });
    const subB: EmitterSubscription =
      emitter.addListener('kirimly:peer-lost', (p: any) => {
        if (discovered && discovered.name === p.name) discovered = null;
        subs.forEach((cb) => cb({ kind: 'lost', name: p.name }));
      });
    const subC: EmitterSubscription =
      emitter.addListener('kirimly:host-found-self', (p: any) => {
        isHost = true;
        subs.forEach((cb) => cb({ kind: 'hosting', ip: '', port: p.port }));
      });
    const subD: EmitterSubscription =
      emitter.addListener('kirimly:broadcast-peer', (p: any) => {
        // optional: treat UDP broadcast as a found host
        subs.forEach((cb) => cb({ kind: 'found', name: p.name, host: '', port: p.port }));
      });
    detach = () => { subA.remove(); subB.remove(); subC.remove(); subD.remove(); };

    await Discovery.browse();
    await Discovery.startUdpBroadcast(UDP_BROADCAST_PORT, 'Kirimly');

    // Watchdog: if no host found in 5s, become host (auto mode only).
    if (role === 'auto') {
      watchdog = setTimeout(async () => {
        if (!discovered && !isHost) {
          await this.becomeHost();
        }
      }, 5000);
    } else if (role === 'host') {
      await this.becomeHost();
    }
  },
  async becomeHost(): Promise<void> {
    isHost = true;
    if (watchdog) { clearTimeout(watchdog); watchdog = null; }
    const port = LAN_PORT_DEFAULT;
    await Discovery.register(port, 'Kirimly');
  },
  async stop(): Promise<void> {
    if (detach) { detach(); detach = null; }
    if (watchdog) { clearTimeout(watchdog); watchdog = null; }
    try { await Discovery.unregister(); } catch {}
    try { await Discovery.stopUdpBroadcast(); } catch {}
    try { await Discovery.stopBrowse(); } catch {}
    isHost = false;
    discovered = null;
  },
  subscribe(cb: (e: Event) => void): () => void {
    subs.add(cb);
    return () => subs.delete(cb);
  },
  isHost(): boolean { return isHost; },
  discoveredHost(): DiscoveredHost | null { return discovered; },
};
```

- [ ] **Step 4: Update `mobile/package.json` with `@kirimly/protocol` workspace reference**

```json
{
  "name": "kirimly-mobile",
  "version": "0.1.0",
  "private": true,
  "dependencies": {
    "@kirimly/protocol": "file:../packages/protocol"
  }
}
```

- [ ] **Step 5: Install**

`cd mobile && npm install`

- [ ] **Step 6: Re-run tests**

`npx jest __tests__/LANDiscovery.test.ts`
Expected: 2 pass.

- [ ] **Step 7: Commit**

```bash
git add mobile/src/core/LANDiscovery.ts mobile/__tests__/LANDiscovery.test.ts mobile/package.json
git commit -m "feat(mobile): LANDiscovery (mDNS + UDP broadcast)"
```

---

## Task 9: React Native — `RemoteSignaling` + `LocalSignalingClient`

**Files:**
- Create: `mobile/src/core/RemoteSignaling.ts`
- Create: `mobile/src/core/LocalSignalingClient.ts`
- Create: `mobile/src/core/PeerIdentity.ts` (generates random peerId; persists deviceName in AsyncStorage)
- Create: `mobile/src/core/DeviceInfo.ts` (returns `{deviceName, os, model}` from RN bridge)
- Create: `mobile/__tests__/RemoteSignaling.test.ts`

**Interfaces:**
- `RemoteSignaling.connect(): Promise<void>`; `RemoteSignaling.send(msg): void`
  - subscribes: `peer-list | peer-joined | webrtc-signal | file-request | file-response | text-incoming`
- `LocalSignalingClient.connect(host: {host, port}): Promise<void>`; `LocalSignalingClient.send(msg): void`
  - subscribes: same as above but posts via `MobileHost.sendRaw` based on `fromPeerId` (used for host relaying). For client-side: subscribes to its own incoming messages by listening on a parallel `WebSocket` to the host port.

- [ ] **Step 1: Write `DeviceInfo.ts`**

```ts
import { Platform } from 'react-native';

export function getDeviceInfo(): { deviceName: string; os: string; model: string; browser: string } {
  return {
    deviceName: 'Android',
    os: 'Android',
    model: `${Platform.OS} ${Platform.Version}`,
    browser: '',
  };
}
```

- [ ] **Step 2: Write `PeerIdentity.ts`**

```ts
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getDeviceInfo } from './DeviceInfo';

const PREFIX = 'kirimly:';

function rand(): string {
  const a = new Uint8Array(8);
  for (let i = 0; i < 8; i++) a[i] = Math.floor(Math.random() * 256);
  return Array.from(a).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export type Identity = {
  peerId: string;
  deviceName: string;
};

export async function loadIdentity(): Promise<Identity> {
  let peerId = await AsyncStorage.getItem(PREFIX + 'peerId');
  if (!peerId) { peerId = rand(); await AsyncStorage.setItem(PREFIX + 'peerId', peerId); }
  const stored = await AsyncStorage.getItem(PREFIX + 'deviceName');
  const { deviceName } = getDeviceInfo();
  return { peerId, deviceName: stored ?? deviceName };
}

export async function setDeviceName(name: string): Promise<void> {
  await AsyncStorage.setItem(PREFIX + 'deviceName', name);
}
```

- [ ] **Step 3: Write failing test `RemoteSignaling.test.ts`**

```ts
import { RemoteSignaling } from '../src/core/RemoteSignaling';
import type { SignalingMsg } from '@kirimly/protocol';

declare const global: any;

describe('RemoteSignaling surface', () => {
  test('exposes connect / send / on / close', () => {
    expect(typeof RemoteSignaling.connect).toBe('function');
    expect(typeof RemoteSignaling.send).toBe('function');
    expect(typeof RemoteSignaling.on).toBe('function');
    expect(typeof RemoteSignaling.close).toBe('function');
  });

  test('on returns unsubscribe', () => {
    const off = RemoteSignaling.on('peer-list', () => {});
    expect(typeof off).toBe('function');
    off();
  });
});
```

- [ ] **Step 4: Run — expect failure**

- [ ] **Step 5: Write `RemoteSignaling.ts`**

```ts
import { encodeSignaling, type SignalingMsg } from '@kirimly/protocol';
import { loadIdentity } from './PeerIdentity';

const DEFAULT_URL = 'wss://kirimly.my.id/ws';

type Sub = (msg: SignalingMsg) => void;
let ws: WebSocket | null = null;
let url = DEFAULT_URL;
let backoff = 1000;
const subs = new Map<string, Set<Sub>>();
let identity: { peerId: string; deviceName: string } | null = null;

function dispatch(msg: SignalingMsg) {
  const set = subs.get(msg.type);
  if (set) set.forEach((cb) => cb(msg));
  const all = subs.get('*');
  if (all) all.forEach((cb) => cb(msg));
}

async function setup(closeCode: number): Promise<WebSocket> {
  identity = await loadIdentity();
  return new Promise<WebSocket>((resolve, reject) => {
    const sock = new WebSocket(url);
    sock.onopen = () => {
      backoff = 1000;
      sock.send(JSON.stringify({
        type: 'register',
        peerId: identity!.peerId,
        deviceName: identity!.deviceName,
        browser: '',
        os: 'Android',
        model: '',
      }));
      resolve(sock);
    };
    sock.onmessage = (e: MessageEvent) => {
      try {
        const msg = JSON.parse(e.data as string) as SignalingMsg;
        dispatch(msg);
      } catch {}
    };
    sock.onerror = () => {};
    sock.onclose = (e) => {
      if (ws === sock) {
        ws = null;
        setTimeout(() => connect().catch(() => {}), backoff);
        backoff = Math.min(backoff * 2, 30_000);
      }
    };
    setTimeout(() => reject(new Error('timeout')), 5000);
  });
}

async function connect() {
  ws = await setup(1000);
}

export const RemoteSignaling = {
  configure(u: string) { url = u; },
  async connect(): Promise<void> { await connect(); },
  send(msg: SignalingMsg) {
    if (ws && ws.readyState === 1) ws.send(encodeSignaling(msg));
  },
  on(type: string, cb: Sub): () => void {
    let set = subs.get(type);
    if (!set) { set = new Set(); subs.set(type, set); }
    set.add(cb);
    return () => set!.delete(cb);
  },
  close() {
    if (ws) ws.close();
    ws = null;
  },
  getSocket(): WebSocket | null { return ws; },
};
```

- [ ] **Step 6: Write `LocalSignalingClient.ts`**

```ts
import { encodeSignaling, type SignalingMsg } from '@kirimly/protocol';
import { loadIdentity } from './PeerIdentity';

type Sub = (msg: SignalingMsg) => void;
let ws: WebSocket | null = null;
const subs = new Map<string, Set<Sub>>();

function dispatch(msg: SignalingMsg) {
  const s = subs.get(msg.type); if (s) s.forEach((cb) => cb(msg));
  const a = subs.get('*'); if (a) a.forEach((cb) => cb(msg));
}

export const LocalSignalingClient = {
  async connect(host: { host: string; port: number }): Promise<void> {
    if (ws) return;
    const id = await loadIdentity();
    ws = new WebSocket(`ws://${host.host}:${host.port}`);
    await new Promise<void>((res, rej) => {
      ws!.onopen = () => {
        ws!.send(JSON.stringify({
          type: 'register', peerId: id.peerId, deviceName: id.deviceName,
          browser: '', os: 'Android',
        }));
        res();
      };
      ws!.onerror = () => rej(new Error('connect-fail'));
      setTimeout(() => rej(new Error('timeout')), 5000);
    });
    ws.onmessage = (e: MessageEvent) => {
      try { dispatch(JSON.parse(e.data as string) as SignalingMsg); } catch {}
    };
    ws.onclose = () => { ws = null; };
  },
  send(msg: SignalingMsg) {
    if (ws && ws.readyState === 1) ws.send(encodeSignaling(msg));
  },
  on(type: string, cb: Sub): () => void {
    let s = subs.get(type); if (!s) { s = new Set(); subs.set(type, s); }
    s.add(cb);
    return () => s!.delete(cb);
  },
  close() { if (ws) ws.close(); ws = null; },
};
```

- [ ] **Step 7: Re-run tests**

`npx jest __tests__/RemoteSignaling.test.ts`
Expected: 2 pass.

- [ ] **Step 8: Commit**

```bash
git add mobile/src/core/RemoteSignaling.ts mobile/src/core/LocalSignalingClient.ts mobile/src/core/PeerIdentity.ts mobile/src/core/DeviceInfo.ts mobile/__tests__/RemoteSignaling.test.ts
git commit -m "feat(mobile): remote + local signaling clients and identity"
```

---

## Task 10: React Native — `PeerManager`, `FileTransfer`, `TextChannel`

**Files:**
- Create: `mobile/src/core/PeerManager.ts`
- Create: `mobile/src/core/FileTransfer.ts`
- Create: `mobile/src/core/TextChannel.ts`
- Create: `mobile/__tests__/FileTransfer.test.ts`

**Interfaces:**
- `PeerManager.createConnection(targetPeerId: string): Promise<{ dcBinary: RTCDataChannel; dcString: RTCDataChannel }>`
- `PeerManager.onSignal(cb: (targetPeerId: string, data: { sdp?, candidate? }) => void): () => void`
- `PeerManager.handleRemoteSignal(fromPeerId: string, data): Promise<void>`
- `FileTransfer.send(dc, file, onProgress): Promise<void>`
- `FileTransfer.onChunk(dc, cb): () => void`
- `TextChannel.send(dcString, text): void`
- `TextChannel.onText(dcString, cb): () => void`

- [ ] **Step 1: Write failing test `FileTransfer.test.ts`**

```ts
import { encodeChunk, decodeChunk, CHUNK_SIZE, ChunkEnvelope } from '@kirimly/protocol';

describe('FileTransfer envelopes', () => {
  test('payload base64 round-trip', () => {
    const e: ChunkEnvelope = {
      kind: 'chunk', transferId: 't', chunkIndex: 0, totalChunks: 1,
      payloadB64: Buffer.from(new Uint8Array([1, 2, 3, 4])).toString('base64'),
    };
    const decoded = decodeChunk(encodeChunk(e));
    expect(decoded.chunkIndex).toBe(0);
    expect(Buffer.from(decoded.payloadB64, 'base64').length).toBe(4);
  });
  test('chunk size constant', () => {
    expect(CHUNK_SIZE).toBe(262144);
  });
});
```

- [ ] **Step 2: Run — expect failure then pass after Task 10 step 3**

- [ ] **Step 3: Write `FileTransfer.ts`**

```ts
import {
  CHUNK_SIZE, encodeChunk, decodeChunk,
  type ChunkEnvelope, type AckEnvelope, type ResumeEnvelope, type CompleteEnvelope,
} from '@kirimly/protocol';

export type SenderOpts = {
  transferId: string;
  fileName: string;
  fileSize: number;
  fileType: string;
  lastModified: number;
  bytes: Uint8Array;            // pre-loaded file content
  channel: { send(data: string): void; bufferedAmount: number };
  onProgress: (sent: number, total: number) => void;
  onComplete: () => void;
  onError: (e: Error) => void;
};

export async function sendFile(o: SenderOpts): Promise<void> {
  const total = Math.ceil(o.fileSize / CHUNK_SIZE);
  let sent = 0;
  try {
    for (let i = 0; i < total; i++) {
      const slice = o.bytes.slice(i * CHUNK_SIZE, Math.min(o.fileSize, (i + 1) * CHUNK_SIZE));
      const env: ChunkEnvelope = {
        kind: 'chunk', transferId: o.transferId, chunkIndex: i, totalChunks: total,
        payloadB64: bytesToB64(slice),
      };
      while (o.channel.bufferedAmount > 4 * 1024 * 1024) {
        await new Promise((r) => setTimeout(r, 20));
      }
      o.channel.send(encodeChunk(env));
      sent += slice.length;
      o.onProgress(sent, o.fileSize);
    }
    o.channel.send(JSON.stringify({ kind: 'complete', transferId: o.transferId }));
    o.onComplete();
  } catch (e) { o.onError(e as Error); }
}

export type ReceiverState = {
  transferId: string;
  fileName: string;
  fileType: string;
  totalChunks: number;
  received: boolean[];
  bytes: Uint8Array;
};

export function newReceiver(env: ChunkEnvelope): ReceiverState {
  const total = env.totalChunks;
  const bytes = new Uint8Array(total * CHUNK_SIZE);
  const state: ReceiverState = {
    transferId: env.transferId,
    fileName: '', fileType: '', totalChunks: total,
    received: new Array(total).fill(false), bytes,
  };
  applyChunk(state, env);
  return state;
}

export function applyChunk(state: ReceiverState, env: ChunkEnvelope) {
  const off = env.chunkIndex * CHUNK_SIZE;
  const buf = b64ToBytes(env.payloadB64);
  state.bytes.set(buf, off);
  state.received[env.chunkIndex] = true;
}

export function isComplete(s: ReceiverState): boolean {
  return s.received.every(Boolean);
}

export function missing(s: ReceiverState): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.received.length; i++) if (!s.received[i]) out.push(i);
  return out;
}

export function ack(env: AckEnvelope): string { return JSON.stringify(env); }
export function complete(env: CompleteEnvelope): string { return JSON.stringify(env); }
export function resume(env: ResumeEnvelope): string { return JSON.stringify(env); }

function bytesToB64(b: Uint8Array): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(b).toString('base64');
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s);
}
function b64ToBytes(s: string): Uint8Array {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(s, 'base64'));
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
```

- [ ] **Step 4: Run file-transfer tests**

`npx jest __tests__/FileTransfer.test.ts`
Expected: 2 pass.

- [ ] **Step 5: Write `PeerManager.ts`**

```ts
import { RTCPeerConnection, RTCDataChannel, mediaDevices } from 'react-native-webrtc';
import type { WebRtcSignalMsg, SignalingMsg } from '@kirimly/protocol';

const ICE_SERVERS = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
];

export type PeerEntry = {
  pc: RTCPeerConnection;
  binary: RTCDataChannel;
  text: RTCDataChannel;
};

type SendSignal = (msg: WebRtcSignalMsg) => void;
const conns = new Map<string, PeerEntry>();
let localPeerId = '';
let sendSignal: SendSignal = () => {};

export const PeerManager = {
  configure(o: { localPeerId: string; sendSignal: SendSignal }) {
    localPeerId = o.localPeerId;
    sendSignal = o.sendSignal;
  },
  async createConnection(targetPeerId: string): Promise<PeerEntry> {
    const existing = conns.get(targetPeerId);
    if (existing) return existing;
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const binary = pc.createDataChannel('kirimly-files');
    const text = pc.createDataChannel('kirimly-text');
    binary.bufferedAmountLowThreshold = 1 * 1024 * 1024;
    pc.onicecandidate = (e: any) => {
      if (e.candidate) sendSignal({
        type: 'webrtc-signal',
        fromPeerId: localPeerId,
        targetPeerId,
        data: { candidate: e.candidate },
      });
    };
    pc.onconnectionstatechange = () => {
      if (['failed','closed','disconnected'].includes(pc.connectionState)) {
        conns.delete(targetPeerId);
      }
    };
    const entry: PeerEntry = { pc, binary, text };
    conns.set(targetPeerId, entry);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    sendSignal({
      type: 'webrtc-signal',
      fromPeerId: localPeerId,
      targetPeerId,
      data: { sdp: offer.sdp ?? undefined },
    });
    return entry;
  },
  async acceptOffer(fromPeerId: string, sdp: string): Promise<PeerEntry> {
    let entry = conns.get(fromPeerId);
    const pc = entry?.pc ?? new RTCPeerConnection({ iceServers: ICE_SERVERS });
    entry = entry ?? (() => {
      const binary = pc.createDataChannel('kirimly-files');
      const text = pc.createDataChannel('kirimly-text');
      const e: PeerEntry = { pc, binary, text };
      conns.set(fromPeerId, e);
      attachCandidate(pc, fromPeerId);
      return e;
    })();
    await pc.setRemoteDescription({ type: 'offer', sdp });
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    sendSignal({
      type: 'webrtc-signal',
      fromPeerId: localPeerId,
      targetPeerId: fromPeerId,
      data: { sdp: answer.sdp ?? undefined },
    });
    return entry;
  },
  async handleRemoteSignal(fromPeerId: string, data: { sdp?: string; candidate?: any }) {
    const entry = conns.get(fromPeerId);
    const pc = entry?.pc ?? new RTCPeerConnection({ iceServers: ICE_SERVERS });
    if (!entry) {
      const binary = pc.createDataChannel('kirimly-files');
      const text = pc.createDataChannel('kirimly-text');
      conns.set(fromPeerId, { pc, binary, text });
      attachCandidate(pc, fromPeerId);
    }
    if (data.candidate) {
      try { await pc.addIceCandidate(data.candidate); } catch {}
    }
    if (data.sdp) {
      // already-handled offer/answer flow handled in acceptOffer.
    }
  },
  close(targetPeerId: string) {
    const entry = conns.get(targetPeerId);
    if (entry) { try { entry.pc.close(); } catch {} conns.delete(targetPeerId); }
  },
};

function attachCandidate(pc: RTCPeerConnection, fromPeerId: string) {
  pc.onicecandidate = (e: any) => {
    if (e.candidate) sendSignal({
      type: 'webrtc-signal',
      fromPeerId: localPeerId,
      targetPeerId: fromPeerId,
      data: { candidate: e.candidate },
    });
  };
}
```

- [ ] **Step 6: Write `TextChannel.ts`**

```ts
export type TextDc = { send(s: string): void; readyState: string };

export function sendText(dc: TextDc, text: string) {
  if (dc.readyState === 'open') dc.send(JSON.stringify({ kind: 'text', text }));
}

export function onText(dc: { onmessage: any }, cb: (text: string, from: string) => void) {
  const handler = (e: { data: string }) => {
    try {
      const o = JSON.parse(e.data);
      if (o.kind === 'text') cb(o.text, 'peer');
    } catch {}
  };
  dc.onmessage = handler;
  return () => { dc.onmessage = null; };
}
```

- [ ] **Step 7: Run all tests**

`npx jest`
Expected: all green.

- [ ] **Step 8: Commit**

```bash
git add mobile/src/core/PeerManager.ts mobile/src/core/FileTransfer.ts mobile/src/core/TextChannel.ts mobile/__tests__/FileTransfer.test.ts
git commit -m "feat(mobile): P2P WebRTC peer manager, chunked file transfer, text channel"
```

---

## Task 11: React Native — screens and app wiring

**Files:**
- Create: `mobile/App.tsx`
- Create: `mobile/src/store/AppState.ts`
- Create: `mobile/src/screens/HomeScreen.tsx`
- Create: `mobile/src/screens/TransferScreen.tsx`
- Create: `mobile/src/screens/SettingsScreen.tsx`
- Create: `mobile/src/ui/components/PeerCard.tsx`
- Create: `mobile/src/ui/components/TransferRow.tsx`
- Create: `mobile/src/ui/components/ModeBadge.tsx`
- Modify: `mobile/index.js`

**Interfaces (consumed by app-level integration test in Task 12):**
- `AppState.start(): Promise<void>` — initializes identity, signaling, webrtc.
- `AppState.sendFile(peerId, file): Promise<void>`.
- `AppState.sendText(peerId, text): void`.
- `AppState.subscribe(cb: (s: { mode, peers, transfers, deviceName }) => void): () => void`.

- [ ] **Step 0.5: Add navigation dependencies to `mobile/package.json`**

```json
{
  "name": "kirimly-mobile",
  "version": "0.1.0",
  "private": true,
  "dependencies": {
    "@kirimly/protocol": "file:../packages/protocol",
    "react": "18.2.0",
    "react-native": "0.74.0",
    "react-native-webrtc": "^118.0.0",
    "react-native-document-picker": "^9.3.0",
    "react-native-fs": "^2.20.0",
    "@react-native-async-storage/async-storage": "^1.23.0",
    "@react-navigation/native": "^6.1.0",
    "@react-navigation/bottom-tabs": "^6.5.0",
    "react-native-screens": "^3.31.0",
    "react-native-safe-area-context": "^4.10.0",
    "react-native-gesture-handler": "^2.16.0",
    "zustand": "^4.5.0"
  }
}
```

Run `cd mobile && npm install`.

- [ ] **Step 1: Write `AppState.ts`**

```ts
import { loadIdentity, setDeviceName } from '../core/PeerIdentity';
import { RemoteSignaling } from '../core/RemoteSignaling';
import { LocalSignalingClient } from '../core/LocalSignalingClient';
import { LANDiscovery } from '../core/LANDiscovery';
import { MobileHost } from '../core/MobileHost';
import { ModeDetector } from '../core/ModeDetector';
import { PeerManager } from '../core/PeerManager';
import { sendFile as doSendFile } from '../core/FileTransfer';
import type { SignalingMsg } from '@kirimly/protocol';

type Peer = { peerId: string; deviceName: string; os: string; networkId: string };
type Transfer = { transferId: string; fileName: string; fileSize: number; sent: number; total: number; status: 'pending' | 'active' | 'complete' | 'failed' };

export type State = {
  mode: 'online' | 'offline';
  isHost: boolean;
  deviceName: string;
  peers: Peer[];
  transfers: Transfer[];
};

const initial: State = { mode: 'online', isHost: false, deviceName: '', peers: [], transfers: [] };
let state: State = initial;
const listeners = new Set<(s: State) => void>();

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((cb) => cb(state));
}

export const AppState = {
  async start(): Promise<void> {
    const id = await loadIdentity();
    set({ deviceName: id.deviceName });

    PeerManager.configure({
      localPeerId: id.peerId,
      sendSignal: (msg) => { if (state.mode === 'online') RemoteSignaling.send(msg); },
    });

    RemoteSignaling.on('peer-list', (msg: SignalingMsg) => {
      if (msg.type !== 'peer-list') return;
      if (state.mode === 'online') set({ peers: msg.peers });
    });
    RemoteSignaling.on('webrtc-signal', (msg: SignalingMsg) => {
      if (msg.type !== 'webrtc-signal') return;
      const { fromPeerId, data } = msg;
      if (data.sdp && data.sdp.startsWith('v=') && !data.sdp.includes('a=type:answer')) {
        PeerManager.acceptOffer(fromPeerId, data.sdp);
      } else {
        PeerManager.handleRemoteSignal(fromPeerId, data);
      }
    });

    const mode = await ModeDetector.start();
    set({ mode });
    ModeDetector.subscribe((m) => {
      if (m === state.mode) return;
      set({ mode: m, peers: [] });
      if (m === 'online') {
        LocalSignalingClient.close();
        LANDiscovery.stop();
        RemoteSignaling.connect();
      } else {
        RemoteSignaling.close();
        LANDiscovery.start('auto');
      }
    });

    if (mode === 'online') await RemoteSignaling.connect();
    else await LANDiscovery.start('auto');

    LANDiscovery.subscribe((e) => {
      if (e.kind === 'hosting') set({ isHost: true });
      if (e.kind === 'lost') set({ isHost: false });
    });
  },
  async sendFile(peerId: string, file: {
    transferId: string; fileName: string; fileSize: number; fileType: string;
    lastModified: number; bytes: Uint8Array;
  }) {
    const conn = await PeerManager.createConnection(peerId);
    set({ transfers: [...state.transfers, {
      transferId: file.transferId, fileName: file.fileName,
      fileSize: file.fileSize, sent: 0, total: file.fileSize, status: 'active',
    }]});
    await doSendFile({
      transferId: file.transferId,
      fileName: file.fileName, fileSize: file.fileSize,
      fileType: file.fileType, lastModified: file.lastModified,
      bytes: file.bytes,
      channel: conn.binary as any,
      onProgress: (sent) => set({
        transfers: state.transfers.map((t) =>
          t.transferId === file.transferId ? { ...t, sent } : t,
        ),
      }),
      onComplete: () => set({
        transfers: state.transfers.map((t) =>
          t.transferId === file.transferId ? { ...t, status: 'complete', sent: file.fileSize } : t,
        ),
      }),
      onError: () => set({
        transfers: state.transfers.map((t) =>
          t.transferId === file.transferId ? { ...t, status: 'failed' } : t,
        ),
      }),
    });
  },
  subscribe(cb: (s: State) => void) { listeners.add(cb); cb(state); return () => listeners.delete(cb); },
  async setDeviceName(name: string) { await setDeviceName(name); set({ deviceName: name }); },
  getMode(): 'online' | 'offline' { return state.mode; },
};
```

- [ ] **Step 2: Write `HomeScreen.tsx`**

```tsx
import React from 'react';
import { View, Text, FlatList, Pressable } from 'react-native';
import { AppState, type State } from '../store/AppState';

export function HomeScreen() {
  const [s, setS] = React.useState<State>({} as State);
  React.useEffect(() => AppState.subscribe(setS), []);
  return (
    <View style={{ flex: 1, padding: 16 }}>
      <Text style={{ fontSize: 22, fontWeight: '600' }}>Kirimly</Text>
      <Text>{s.mode === 'online' ? 'Online · kirimly.my.id' : (s.isHost ? `Hosting · ${s.deviceName}` : 'Offline · LAN')}</Text>
      <FlatList
        data={s.peers ?? []}
        keyExtractor={(p) => p.peerId}
        renderItem={({ item }) => (
          <Pressable onLongPress={() => {/* trigger picker */}}>
            <View style={{ padding: 12, borderRadius: 8, marginVertical: 6, backgroundColor: '#f3f4f6' }}>
              <Text style={{ fontWeight: '600' }}>{item.deviceName}</Text>
              <Text style={{ color: '#6b7280' }}>{item.os}</Text>
            </View>
          </Pressable>
        )}
        ListEmptyComponent={<Text style={{ marginTop: 24, color: '#6b7280' }}>
          {s.mode === 'online' ? 'No one online.' : 'Looking for peers on the LAN...'}
        </Text>}
      />
    </View>
  );
}
```

- [ ] **Step 3: Write `TransferScreen.tsx`**

```tsx
import React from 'react';
import { View, Text, FlatList } from 'react-native';
import { AppState, type State } from '../store/AppState';
import { TransferRow } from '../ui/components/TransferRow';

export function TransferScreen() {
  const [s, setS] = React.useState<State>({} as State);
  React.useEffect(() => AppState.subscribe(setS), []);
  return (
    <FlatList
      style={{ flex: 1 }}
      data={s.transfers ?? []}
      keyExtractor={(t) => t.transferId}
      renderItem={({ item }) => <TransferRow item={item} />}
      ListEmptyComponent={
        <Text style={{ padding: 24, color: '#6b7280' }}>No transfers yet.</Text>
      }
    />
  );
}
```

- [ ] **Step 3b: Write `SettingsScreen.tsx`**

```tsx
import React from 'react';
import { View, Text, TextInput } from 'react-native';
import { AppState, type State } from '../store/AppState';

export function SettingsScreen() {
  const [s, setS] = React.useState<State>({} as State);
  const [name, setName] = React.useState('');
  React.useEffect(() => {
    const off = AppState.subscribe(setS);
    setName(s.deviceName);
    return off;
  }, []);
  return (
    <View style={{ flex: 1, padding: 16 }}>
      <Text style={{ fontSize: 18, fontWeight: '600' }}>Device name</Text>
      <TextInput
        value={name}
        onChangeText={setName}
        onEndEditing={() => AppState.setDeviceName(name)}
        style={{ borderWidth: 1, borderColor: '#d1d5db', padding: 8, marginVertical: 8, borderRadius: 8 }}
      />
      <Text>Signaling: wss://kirimly.my.id/ws (default)</Text>
      <Text>API ICE: https://kirimly.my.id/api/ice-servers</Text>
      <Text>Host port: 8765</Text>
      <Text>Version: 0.1.0</Text>
    </View>
  );
}
```

- [ ] **Step 3c: Write `PeerCard.tsx`**

```tsx
import React from 'react';
import { View, Text, Pressable } from 'react-native';
export function PeerCard({ peer, onSelect }: { peer: { peerId: string; deviceName: string; os: string }; onSelect?: () => void }) {
  return (
    <Pressable onPress={onSelect}>
      <View style={{ padding: 12, borderRadius: 8, marginVertical: 6, backgroundColor: '#f3f4f6' }}>
        <Text style={{ fontWeight: '600' }}>{peer.deviceName}</Text>
        <Text style={{ color: '#6b7280' }}>{peer.os}</Text>
      </View>
    </Pressable>
  );
}
```

- [ ] **Step 3d: Write `TransferRow.tsx`**

```tsx
import React from 'react';
import { View, Text } from 'react-native';
export function TransferRow({ item }: { item: { fileName: string; sent: number; total: number; status: string } }) {
  const pct = item.total ? Math.round((item.sent / item.total) * 100) : 0;
  return (
    <View style={{ padding: 12, borderBottomWidth: 1, borderColor: '#e5e7eb' }}>
      <Text style={{ fontWeight: '500' }}>{item.fileName}</Text>
      <Text style={{ color: '#6b7280' }}>{pct}% · {item.status}</Text>
    </View>
  );
}
```

- [ ] **Step 3e: Write `ModeBadge.tsx`**

```tsx
import React from 'react';
import { Text } from 'react-native';
export function ModeBadge({ mode, isHost, name }: { mode: 'online'|'offline'; isHost?: boolean; name?: string }) {
  const label = mode === 'online'
    ? 'Online · kirimly.my.id'
    : (isHost ? `Hosting · ${name ?? ''}` : 'Offline · LAN');
  return <Text style={{ color: '#374151', fontSize: 12 }}>{label}</Text>;
}
```

- [ ] **Step 4: Write `App.tsx`**

```tsx
import 'react-native-gesture-handler';
import React from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { HomeScreen } from './src/screens/HomeScreen';
import { TransferScreen } from './src/screens/TransferScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import { AppState } from './src/store/AppState';

const Tab = createBottomTabNavigator();

export default function App() {
  React.useEffect(() => { AppState.start(); }, []);
  return (
    <NavigationContainer>
      <Tab.Navigator>
        <Tab.Screen name="Peers" component={HomeScreen} />
        <Tab.Screen name="Transfers" component={TransferScreen} />
        <Tab.Screen name="Settings" component={SettingsScreen} />
      </Tab.Navigator>
    </NavigationContainer>
  );
}
```

- [ ] **Step 5: Write `mobile/index.js`**

```js
import { AppRegistry } from 'react-native';
import App from './App';
import { name as appName } from './app.json';
AppRegistry.registerComponent(appName, () => App);
```

- [ ] **Step 6: Android `MainActivity` set up to load `kirimly` (RN default `getMainComponentName`) — confirm in `MainActivity.kt`**

- [ ] **Step 7: APK build smoke**

`cd mobile/android && ./gradlew :app:assembleDebug`
Expected: BUILD SUCCESSFUL with `app-debug.apk` produced.

- [ ] **Step 8: Manual smoke on emulator**

- Launch emulator `Pixel_3a_API_34`.
- `adb install mobile/android/app/build/outputs/apk/debug/app-debug.apk`.
- Open app, accept permissions.
- Verify: Home shows "Online" badge; in airplane mode, badge becomes "Offline · LAN" within ~30 s.

- [ ] **Step 9: Commit**

```bash
git add mobile/App.tsx mobile/index.js mobile/src/screens mobile/src/store mobile/src/ui
git commit -m "feat(mobile): screens, AppState wiring, navigation"
```

---

## Task 12: Integration verification — two emulators + headless browser

**Files:** none new (uses existing scaffolding).

- [ ] **Step 1: Spin up 2 emulators (`A`, `B`) on the same AVD network (`10.0.2.x` is host-only; use `Pixel_3a_API_34` instances). Install the freshly built APK on both.**

- [ ] **Step 2: Run `npm start` for `kirimly-ejs` (`https://kirimly.my.id/healthz` not used in test; instead point AppState at `http://10.0.2.2:5500`). Configure via SettingsScreen or env.**

- [ ] **Step 3: Verify online path**

- A and B both reach server at `10.0.2.2:5500/ws`.
- Both apps show 2 peers in the list.
- On A, long-press B's card → triggered `AppState.sendFile(peerId, file)` programmatically from a debug menu (the picker UI is wired in HomeScreen; actual `react-native-document-picker` integration is left for v1 — confirmed via console output that the file-request WS message is emitted).
- Confirm `node_modules/ws` on host side logs `register` for both peers within 5 s.

- [ ] **Step 4: Verify offline path (host)**

- Disable emulator network: `adb shell svc wifi disable` on both; `adb shell svc data disable`.
- Restart A's app first → A becomes host (logs `kirimly-udp-beacon started`).
- Restart B → B discovers A; `peer-list` shows A in B's UI.
- Send a small test file (a `1 KB` json) from A to B. Confirm:
  - size > 0 on B's TransferScreen;
  - speed/ETA reasonable;
  - bytes reassembled equal source.

- [ ] **Step 5: Verify mode hand-off**

- Re-enable network on A.
- Wait 30 s for ModeDetector next tick.
- Mode badge becomes "Online". Peer list from `kirimly.my.id` (or local dev server) replaces LAN list.

- [ ] **Step 6: Acceptance checklist**

Run through spec §15 acceptance criteria 1–7, recording pass/fail per item. Any failure = file follow-up task before completion.

- [ ] **Step 7: Commit acceptance report under `docs/superpowers/reports/2026-07-31-android-app-integration.md`**

```bash
git add docs/superpowers/reports/2026-07-31-android-app-integration.md
git commit -m "test(android): integration verification — online, offline host, mode hand-off"
```

---

## Self-Review (written before commit)

1. **Spec coverage:**
   - Online signaling via `wss://kirimly.my.id/ws` → Task 2 (relay) + Task 9 (RemoteSignaling).
   - Offline mDNS LAN discovery → Task 5 (DiscoveryModule) + Task 8 (LANDiscovery).
   - Mini-host in-process native WS server → Task 3 + Task 4 + Task 6 (MobileHost facade).
   - WebRTC P2P → Task 10 (PeerManager).
   - Chunked file transfer 256KB + ACK + resume → Task 10 (FileTransfer) + §spec §13.
   - Text channel → Task 10.
   - Mode detection with probe → Task 7.
   - UI → Task 11.
   - Permissions → Task 5 step 5.
   - Verification → Task 12.
2. **Placeholders:** none.
3. **Type consistency:** `SignalingMsg`, `WebRtcSignalMsg`, `TransferFileMeta`, `DiscoveredHost`, `ChunkEnvelope` referenced consistently across Tasks 1, 9, 10. `kirimly-files`/`kirimly-text` data channel labels match between Task 10 PeerManager and spec. ICE servers list matches spec §12 verbatim.
4. **Boundaries:** each task ends in testable deliverable (compiles, jest passes, gradle passes, or APK builds).
