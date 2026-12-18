import express from 'express';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { ExpressPeerServer } from 'peer';
import { v4 as uuidv4 } from 'uuid';
import { fileURLToPath } from 'url';
import path from 'path';
import os from 'os';
import fs from 'fs';
import crypto from 'crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = createServer(app);
const PORT = process.env.PORT || 5500;
const SITE_URL = process.env.SITE_URL || 'https://kirimly.my.id';

const publicPath = path.join(__dirname, '..', 'public');

// ── View engine ─────────────────────────────────────────────────────────────
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));

// Content hash of the client bundle. It changes only when client code changes,
// so `/static/build/<hash>/*` can be cached immutably while a deploy busts
// every module URL (including relative imports) and versioned CSS links.
function computeBuildVersion() {
  const hash = crypto.createHash('sha1');
  const walk = (dir) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        hash.update(path.relative(publicPath, full));
        hash.update(fs.readFileSync(full));
      }
    }
  };
  try {
    walk(path.join(publicPath, 'js'));
    walk(path.join(publicPath, 'css'));
    return hash.digest('hex').slice(0, 12);
  } catch (err) {
    console.warn('[Build] Unable to hash client bundle, using timestamp:', err.message);
    return Date.now().toString();
  }
}

const BUILD_VERSION = computeBuildVersion();

// Expose locals to every template
app.use((req, res, next) => {
  res.locals.siteUrl = SITE_URL;
  res.locals.year = new Date().getFullYear();
  res.locals.path = req.path;
  res.locals.version = BUILD_VERSION;
  next();
});

// ── Static files ─────────────────────────────────────────────────────────────
// Versioned JS bundle: safe to cache immutably because the URL changes with
// the content hash. Keeps field clients on the deployed build.
app.use(`/static/build/${BUILD_VERSION}`, express.static(path.join(publicPath, 'js'), {
  maxAge: '7d',
  immutable: true,
}));
// Legacy/unversioned JS URLs must always revalidate (older HTML or cached
// entry points may still request them).
app.use('/static/js', express.static(path.join(publicPath, 'js'), {
  etag: true,
  lastModified: true,
}));
app.use('/static', express.static(publicPath, { maxAge: '7d', immutable: true }));

// ── PeerServer (WebRTC signaling) ───────────────────────────────────────────
const peerServer = ExpressPeerServer(server, {
  debug: true,
  path: '/',
  allow_discovery: true,
});
app.use('/peerjs', peerServer);

// ── ICE servers ─────────────────────────────────────────────────────────────
function getIceServers() {
  const servers = [
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ];

  if (process.env.TURN_URL) {
    servers.push({
      urls: process.env.TURN_URL,
      username: process.env.TURN_USERNAME || '',
      credential: process.env.TURN_CREDENTIAL || '',
    });
  }

  servers.push(
    { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
  );

  return servers;
}

app.get('/api/ice-servers', (_req, res) => {
  res.json({ iceServers: getIceServers() });
});

// ── Routes ──────────────────────────────────────────────────────────────────
const pageDefaults = {
  landing: {
    title: 'Kirimly — Share Files & Text Instantly',
    description:
      'Kirim file & teks instan antar perangkat. Transfer langsung peer-to-peer tanpa upload ke server. Cepat, aman, dan tanpa instalasi.',
    canonical: '/',
  },
  app: {
    title: 'Kirimly · App',
    description:
      'Bagikan file dan teks langsung antar perangkat — peer-to-peer via WebRTC. Tanpa upload, tanpa registrasi.',
    canonical: '/app',
  },
  about: {
    title: 'Tentang Kirimly',
    description:
      'Kirimly adalah alat berbagi file & teks peer-to-peer berbasis WebRTC. Tidak ada server penyimpanan — data mengalir langsung antar perangkat.',
    canonical: '/about',
  },
  privacy: {
    title: 'Privasi · Kirimly',
    description:
      'Kebijakan privasi Kirimly: tidak ada upload server, tidak ada logging konten, hanya signaling minimal untuk menemukan peer.',
    canonical: '/privacy',
  },
};

app.get('/', (_req, res) => {
  res.render('landing', { page: pageDefaults.landing });
});

app.get('/app', (_req, res) => {
  res.render('app', { page: pageDefaults.app });
});

app.get('/about', (_req, res) => {
  res.render('about', { page: pageDefaults.about });
});

app.get('/privacy', (_req, res) => {
  res.render('privacy', { page: pageDefaults.privacy });
});

// Health check
app.get('/healthz', (_req, res) => res.json({ ok: true }));

// SEO / meta files served at root
app.get('/4a8b9c1d2e3f4a5b6c7d8e9f0a1b2c3d.txt', (_req, res) => {
  res.type('text/plain').sendFile(path.join(publicPath, '4a8b9c1d2e3f4a5b6c7d8e9f0a1b2c3d.txt'));
});
app.get('/robots.txt', (_req, res) => {
  res.type('text/plain').sendFile(path.join(publicPath, 'robots.txt'));
});
app.get('/sitemap.xml', (_req, res) => {
  res.type('application/xml').sendFile(path.join(publicPath, 'sitemap.xml'));
});
app.get('/manifest.json', (_req, res) => {
  res.type('application/json').sendFile(path.join(publicPath, 'manifest.json'));
});

// ── WebSocket server (device discovery + signals) ───────────────────────────
const wss = new WebSocketServer({ noServer: true });
const peers = new Map();

function getClientIp(req) {
  return (
    req.headers['cf-connecting-ip'] ||
    (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.headers['x-real-ip'] ||
    req.socket.remoteAddress
  );
}

function hashIp(ip) {
  if (!ip) return 'net-unknown';
  return 'net-' + crypto.createHash('sha256').update(ip).digest('hex').slice(0, 12);
}

function sanitizeDeviceName(name) {
  return String(name || '').trim().slice(0, 32);
}

function normalizeRequestedFiles(data) {
  if (Array.isArray(data.files) && data.files.length > 0) {
    return data.files
      .filter((f) => f && typeof f.fileName === 'string')
      .map((f) => ({
        transferId: f.transferId || uuidv4(),
        fileName: f.fileName,
        fileSize: Number(f.fileSize) || 0,
        fileType: f.fileType || '',
        lastModified: f.lastModified || null,
      }));
  }
  if (data.transferId && data.fileName) {
    return [{
      transferId: data.transferId,
      fileName: data.fileName,
      fileSize: Number(data.fileSize) || 0,
      fileType: data.fileType || '',
      lastModified: data.lastModified || null,
    }];
  }
  return [];
}

function broadcastPeerList() {
  const peerList = [];
  for (const [id, peer] of peers) {
    peerList.push({
      peerId: id,
      deviceName: peer.info.deviceName,
      browser: peer.info.browser,
      os: peer.info.os,
      clientType: peer.info.clientType,
      networkId: hashIp(peer.info.publicIp),
      status: 'online',
    });
  }
  const message = JSON.stringify({ type: 'peer-list', peers: peerList });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(message);
  }
}

function broadcastToOthers(senderWs, data) {
  const message = JSON.stringify(data);
  for (const client of wss.clients) {
    if (client !== senderWs && client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  }
}

wss.on('connection', (ws, req) => {
  const clientIp = getClientIp(req);
  let peerId = null;

  console.log(`[WS] New connection from ${clientIp}`);

  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    try {
      const data = JSON.parse(raw.toString());

      switch (data.type) {
        case 'register': {
          peerId = data.peerId;
          const publicIp = clientIp;
          const networkId = hashIp(publicIp);
          const clientType = data.clientType === 'native' || data.browser === 'Android WebView'
            ? 'native'
            : 'web';

          peers.set(peerId, {
            ws,
            info: {
              deviceName: sanitizeDeviceName(data.deviceName) || 'Unknown Device',
              browser: data.browser || 'Unknown',
              os: data.os || 'Unknown',
              publicIp,
              model: data.model || '',
              clientType,
            },
          });

          console.log(`[WS] Peer registered: ${peerId} (${data.deviceName}) IP: ${publicIp} Network: ${networkId}`);

          ws.send(JSON.stringify({ type: 'self-network', networkId }));
          broadcastPeerList();
          broadcastToOthers(ws, {
            type: 'peer-joined',
            peerId,
            deviceName: sanitizeDeviceName(data.deviceName) || 'Unknown Device',
            browser: data.browser,
            os: data.os,
            networkId,
          });
          break;
        }

        case 'update-device-name': {
          const self = peerId ? peers.get(peerId) : null;
          const deviceName = sanitizeDeviceName(data.deviceName);
          if (!self || self.ws !== ws || !deviceName) break;
          self.info.deviceName = deviceName;
          console.log(`[WS] Peer renamed: ${peerId} -> ${deviceName}`);
          // Push the new list so every connected peer sees the new name.
          broadcastPeerList();
          break;
        }

        case 'file-request': {
          const targetPeer = peers.get(data.targetPeerId);
          const files = normalizeRequestedFiles(data);
          if (files.length === 0) break;
          if (targetPeer && targetPeer.ws.readyState === WebSocket.OPEN) {
            targetPeer.ws.send(JSON.stringify({
              type: 'file-request',
              batchId: data.batchId || uuidv4(),
              fromPeerId: peerId,
              fromDeviceName: data.fromDeviceName || 'Unknown Device',
              files,
              totalFiles: data.totalFiles || files.length,
              totalBytes: data.totalBytes || files.reduce((s, f) => s + f.fileSize, 0),
            }));
          }
          break;
        }

        case 'file-response': {
          const senderPeer = peers.get(data.targetPeerId);
          const acceptedTransferIds = Array.isArray(data.acceptedTransferIds)
            ? data.acceptedTransferIds
            : (data.accepted && Array.isArray(data.transferIds) ? data.transferIds : []);
          const rejectedTransferIds = Array.isArray(data.rejectedTransferIds)
            ? data.rejectedTransferIds
            : (!data.accepted && Array.isArray(data.transferIds) ? data.transferIds : []);

          if (senderPeer && senderPeer.ws.readyState === WebSocket.OPEN) {
            senderPeer.ws.send(JSON.stringify({
              type: 'file-response',
              batchId: data.batchId || null,
              fromPeerId: peerId,
              accepted: data.accepted,
              acceptedTransferIds,
              rejectedTransferIds,
            }));
          }
          break;
        }

        case 'webrtc-signal': {
          const signalTarget = peers.get(data.targetPeerId);
          if (signalTarget && signalTarget.ws.readyState === WebSocket.OPEN) {
            signalTarget.ws.send(JSON.stringify({
              type: 'webrtc-signal',
              fromPeerId: peerId,
              targetPeerId: data.targetPeerId,
              data: data.data || null,
            }));
          }
          break;
        }

        case 'text-send': {
          const textTarget = peers.get(data.targetPeerId);
          if (textTarget && textTarget.ws.readyState === WebSocket.OPEN) {
            textTarget.ws.send(JSON.stringify({
              type: 'text-incoming',
              fromPeerId: peerId,
              fromDeviceName: data.fromDeviceName || 'Unknown Device',
              text: data.text,
            }));
          }
          break;
        }

        default:
          break;
      }
    } catch (err) {
      console.error('[WS] Error parsing message:', err);
    }
  });

  ws.on('close', () => {
    const peer = peerId ? peers.get(peerId) : null;
    // Ignore a stale socket closing after a fast reconnect replaced it.
    if (!peer || peer.ws !== ws) return;
    console.log(`[WS] Peer disconnected: ${peerId}`);
    peers.delete(peerId);
    broadcastPeerList();
  });

  ws.on('error', (err) => console.error('[WS] Connection error:', err));
});

// Heartbeat
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 5000);

wss.on('close', () => clearInterval(heartbeat));

// ── LAN IP helper ───────────────────────────────────────────────────────────
function getLanIp() {
  for (const name of Object.keys(os.networkInterfaces())) {
    for (const iface of os.networkInterfaces()[name]) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return 'localhost';
}

// ── Start ───────────────────────────────────────────────────────────────────
server.listen(PORT, '0.0.0.0', () => {
  // Re-attach the PeerServer's upgrade listener alongside ours
  const peerUpgrade = server.listeners('upgrade').slice(0);
  server.removeAllListeners('upgrade');
  server.on('upgrade', (request, socket, head) => {
    const { pathname } = new URL(request.url, `http://${request.headers.host}`);

    if (pathname === '/ws') {
      wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, request));
    } else if (pathname.startsWith('/peerjs')) {
      for (const fn of peerUpgrade) fn(request, socket, head);
    } else {
      socket.destroy();
    }
  });

  const lanIp = getLanIp();
  console.log('');
  console.log('  ╔═══════════════════════════════════════════════════╗');
  console.log('  ║             🚀 Kirimly is running!               ║');
  console.log('  ╠═══════════════════════════════════════════════════╣');
  console.log(`  ║  Local:    http://localhost:${PORT}                 ║`);
  console.log(`  ║  Network:  http://${lanIp}:${PORT}           ║`);
  console.log('  ║                                                   ║');
  console.log('  ║  Open /app on every device on the same network    ║');
  console.log('  ║  to start sharing files & text instantly.         ║');
  console.log('  ╚═══════════════════════════════════════════════════╝');
  console.log('');
});
