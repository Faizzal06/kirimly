# Kirimly · EJS Edition

Share files & text **instantly** between devices using **WebRTC peer-to-peer** — no cloud, no upload, no install. Just open the URL on two devices on the same network.

This is the **vanilla-EJS rewrite** of `kirimly-old` (formerly React + Vite). Same server, same P2P engine, simpler stack, sharper design, better SEO.

## Stack

- **Server**: Express 5 + `ws` + `peer` (PeerServer for WebRTC signaling) + EJS
- **Frontend**: EJS templates + ES modules + CSS (no React, no Vite, no build step)
- **Transport**: WebRTC data channels via PeerJS, WebSocket signaling for discovery & text

## Features

- 📡 **Automatic device discovery** on the local network (LAN grouped, remote grouped)
- 📁 **P2P file transfer** — chunked (64 KB), mandatory ACK, stall watchdog + auto-retry, batch transfer with accept/reject
- 💬 **Text & clipboard sharing** — direct via WebSocket fallback
- 🎯 **Drag & drop** on peer cards + global page-level drop zone
- 📊 **Live transfer list** — progress, speed, ETA, batch aggregation
- 🔔 **Toast notifications** (ARIA live)
- 🪪 **Editable device name** (persisted in `localStorage`, upgrades to real model on mobile via UA Client Hints)
- 🔒 **100% private** — file bytes never leave the LAN unless a STUN/TURN relay is required

## Run

```bash
npm install
npm start
```

Then open `http://localhost:5500` (landing) and `/app` (app).

### Environment

| Var              | Default     | Purpose                                       |
| ---------------- | ----------- | --------------------------------------------- |
| `PORT`           | `5500`      | Server port                                   |
| `TURN_URL`       | _optional_  | Custom TURN server URL                        |
| `TURN_USERNAME`  | _optional_  | TURN username                                 |
| `TURN_CREDENTIAL`| _optional_  | TURN credential                               |

The default config ships with Cloudflare + Google STUN plus `openrelay.metered.ca` TURN fallback so cross-NAT transfers work even without a custom TURN.

## Troubleshooting transfers

If a device stalls at 0% while text still works, reproduce once and read the
browser console on **both** devices:

- Open `/app?debug=1` (or run `localStorage.setItem('kirimly_debug', '1')` and
  reload) to enable PeerJS internal logs.
- A stalled transfer now aborts after ~30 s of missing ACKs, retries once on a
  fresh data channel, then shows an explicit error in the transfer list.
- `[Peer] Send failed`, `[Peer] Connection error` or `BinaryPackFailure` lines
  point at the data channel rather than the signaling layer.
- `[Kirimly] web build: <hash>` shows which deployed bundle the device runs.
  JS is served under `/static/build/<hash>/…` so a deploy always busts cached
  modules; if the hash is old, hard-refresh the page once.

Common external causes on the failing device: VPN/antivirus inspecting UDP,
iCloud Private Relay (iOS), or a browser extension that intercepts WebRTC.

## Project layout

```
server/index.js        # Express + EJS + WS + PeerServer
views/
  partials/            # head, header, footer, structured-data helpers
  landing.ejs          # Hero, features, how-it-works, FAQ, CTA
  app.ejs              # Topbar, peer grid, transfer list, modals
  about.ejs            # About page
  privacy.ejs          # Privacy policy
public/
  css/                 # base, landing, app, print
  js/                  # ES modules: peer, ws, file-transfer, ui/*
  vendor/peerjs-glue.js
  icons/               # SVGs
robots.txt
sitemap.xml
```

## SEO

- Per-page `<title>` + meta via EJS locals
- `WebApplication`, `FAQPage`, `HowTo`, `BreadcrumbList` JSON-LD
- `robots.txt` + `sitemap.xml`
- Inline critical CSS; deferred non-critical
- Full heading hierarchy, landmarks, skip link, ARIA labels

## License

MIT · Made with ❤️ by Faizal
