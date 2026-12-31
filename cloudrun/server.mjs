import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createFirestoreSync } from './firestore-sync.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const PUBLIC_PORT = +(process.env.PORT || 8080);
const API_PORT = +(process.env.INTERNAL_API_PORT || 3000);
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.join(ROOT, 'public');
const API_ENTRY = process.env.API_ENTRY || path.join(ROOT, 'api', 'server.js');
const DATA_DIR = process.env.DATA_DIR || (process.env.K_SERVICE ? '/tmp/opengym-data' : path.join(ROOT, 'data'));

const DEFAULT_CSP =
  process.env.CONTENT_SECURITY_POLICY ||
  "default-src 'self'; script-src 'self' 'sha256-G6hveK3W3qL6wotsg9mMbpCvPnzXurSHhi8Jb3TS2Vc='; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; font-src 'self' data:; connect-src 'self' https: http:; worker-src 'self'; manifest-src 'self'; frame-src https://www.youtube-nocookie.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

const HASHED_ASSET_RE = /^\/assets\/[^/]+-[A-Za-z0-9_-]+\.(js|css)$/i;
const SHELL_EXT_RE = /\.(js|css|json|html|webmanifest)$/i;
const MUTATING_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);

fs.mkdirSync(DATA_DIR, { recursive: true });

// 1. Hydrate DATA_DIR from Cloud Firestore (no-op in local mode)
const storeSync = await createFirestoreSync(DATA_DIR);
await storeSync.hydrate();

// 2. Manage internal api/server.js child process
let apiChild = null;
let apiReadyPromise = null;
let detectedOrigin = process.env.ORIGIN || '';
let detectedRpId = process.env.RP_ID || '';

async function waitForApiHealth(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const ok = await new Promise(resolve => {
        const req = http.get(`http://127.0.0.1:${API_PORT}/api/health`, res => {
          res.resume();
          resolve(res.statusCode === 200);
        });
        req.on('error', () => resolve(false));
        req.setTimeout(1000, () => {
          req.destroy();
          resolve(false);
        });
      });
      if (ok) return;
    } catch {
      // retry
    }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('Timed out waiting for openGym API to start');
}

function ensureApiStarted(reqForOrigin = null) {
  if (apiReadyPromise) return apiReadyPromise;

  if (!detectedOrigin && reqForOrigin) {
    const rawHost = String(reqForOrigin.headers['x-forwarded-host'] || reqForOrigin.headers.host || 'localhost:8080')
      .split(',')[0]
      .trim();
    const rawProto = String(reqForOrigin.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    const isLocal = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(rawHost);
    const proto = rawProto || (isLocal ? 'http' : 'https');
    detectedOrigin = `${proto}://${rawHost}`;
    detectedRpId = detectedRpId || rawHost.replace(/:\d+$/, '');
  }

  const origin = detectedOrigin || `http://localhost:${PUBLIC_PORT}`;
  const rpId = detectedRpId || new URL(origin).hostname;

  console.log(`[cloudrun] Starting openGym API (ORIGIN=${origin}, RP_ID=${rpId}, DATA_DIR=${DATA_DIR})`);

  const childEnv = {
    ...process.env,
    PORT: String(API_PORT),
    DATA_DIR,
    ORIGIN: origin,
    RP_ID: rpId,
    RP_NAME: process.env.RP_NAME || 'openGym',
    TRUST_PROXY: process.env.TRUST_PROXY || '1',
    FIRST_USER_ADMIN: process.env.FIRST_USER_ADMIN ?? '1',
    PASSWORD_LOGIN: process.env.PASSWORD_LOGIN ?? '1',
    DEFAULT_LANG: process.env.DEFAULT_LANG ?? 'zh-CN',
  };

  apiReadyPromise = (async () => {
    apiChild = spawn(process.execPath, [API_ENTRY], {
      env: childEnv,
      stdio: 'inherit',
    });
    apiChild.on('exit', (code, signal) => {
      console.error(`[cloudrun] openGym API exited (code=${code}, signal=${signal})`);
      apiChild = null;
      apiReadyPromise = null;
    });
    await waitForApiHealth();
    // Persist initial secret & vapid.json created on first boot
    await storeSync.flush();
  })();

  return apiReadyPromise;
}

// If ORIGIN is explicitly provided, start API eagerly on container boot
if (process.env.ORIGIN) {
  await ensureApiStarted();
}

function setSecurityHeaders(res) {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', DEFAULT_CSP);
}

function serveStatic(req, res, urlPath) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain' });
    return res.end('Method Not Allowed');
  }

  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    res.writeHead(400);
    return res.end('Bad Request');
  }

  const normalized = path.posix.normalize(decoded);
  if (normalized.includes('..')) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  const rel = normalized === '/' ? 'index.html' : normalized.replace(/^\/+/, '');
  let filePath = path.join(PUBLIC_DIR, rel);

  if (!filePath.startsWith(path.resolve(PUBLIC_DIR))) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, 'index.html');
  }

  if (!fs.existsSync(filePath)) {
    // Match nginx.conf.template: unknown non-asset paths redirect to root '/'
    const queryIdx = req.url.indexOf('?');
    const qs = queryIdx >= 0 ? req.url.slice(queryIdx) : '';
    if (normalized !== '/') {
      res.writeHead(302, { Location: `/${qs}` });
      return res.end();
    }
    res.writeHead(404);
    return res.end('Not Found');
  }

  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';

  setSecurityHeaders(res);
  res.setHeader('Content-Type', mime);

  if (HASHED_ASSET_RE.test(normalized)) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (SHELL_EXT_RE.test(normalized) || normalized === '/') {
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  } else if (normalized.startsWith('/exercise-media/')) {
    res.setHeader('Cache-Control', 'public, max-age=604800');
  }

  // Support HTTP Range requests for exercise .mp4 clips
  const range = req.headers.range;
  if (range && req.method === 'GET') {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      const start = m[1] ? parseInt(m[1], 10) : 0;
      const end = m[2] ? Math.min(parseInt(m[2], 10), stat.size - 1) : stat.size - 1;
      if (start <= end && start < stat.size) {
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }
  }

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Length', stat.size);
  res.writeHead(200);
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(filePath).pipe(res);
}

async function proxyToApi(req, res, urlPath) {
  await ensureApiStarted(req);

  const clientIp =
    String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '127.0.0.1';
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();

  const headers = { ...req.headers };
  headers['x-real-ip'] = clientIp;
  headers['x-forwarded-for'] = clientIp;
  headers['x-forwarded-proto'] = proto;
  delete headers['cf-connecting-ip'];

  const needsSync =
    storeSync.enabled && (MUTATING_METHODS.has(req.method) || urlPath === '/api/data');

  const proxyReq = http.request(
    {
      hostname: '127.0.0.1',
      port: API_PORT,
      path: req.url,
      method: req.method,
      headers,
      timeout: 300000,
    },
    proxyRes => {
      if (!needsSync) {
        setSecurityHeaders(res);
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res);
        return;
      }

      // Buffer API response and flush changed DATA_DIR files to Firestore BEFORE returning 200
      const chunks = [];
      proxyRes.on('data', c => chunks.push(c));
      proxyRes.on('end', async () => {
        try {
          await storeSync.flush();
        } catch (err) {
          console.error('[cloudrun] Post-request Firestore flush failed:', err.message);
        }
        setSecurityHeaders(res);
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        res.end(Buffer.concat(chunks));
      });
    }
  );

  proxyReq.on('error', err => {
    console.error('[cloudrun] API proxy error:', err.message);
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Upstream API unavailable' }));
    }
  });

  req.pipe(proxyReq);
}

const server = http.createServer(async (req, res) => {
  try {
    const qIdx = req.url.indexOf('?');
    const urlPath = qIdx >= 0 ? req.url.slice(0, qIdx) : req.url;

    // Fast readiness endpoint for Cloud Run health checks
    if (urlPath === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, firestore: storeSync.enabled }));
    }

    if (
      urlPath === '/api' ||
      urlPath.startsWith('/api/') ||
      urlPath.startsWith('/.well-known/')
    ) {
      return await proxyToApi(req, res, urlPath);
    }

    if (urlPath === '/mcp') {
      res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          error: { code: -32000, message: 'MCP is not enabled on this Cloud Run instance' },
          id: null,
        })
      );
    }

    return serveStatic(req, res, urlPath);
  } catch (err) {
    console.error('[cloudrun] Unhandled request error:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Internal Server Error' }));
    }
  }
});

server.listen(PUBLIC_PORT, '0.0.0.0', () => {
  console.log(`[cloudrun] openGym listening on http://0.0.0.0:${PUBLIC_PORT}`);
});

async function shutdown(signal) {
  console.log(`[cloudrun] Received ${signal}, flushing data and shutting down...`);
  server.close();
  try {
    await storeSync.flush();
  } catch (err) {
    console.error('[cloudrun] Final Firestore flush error:', err.message);
  }
  if (apiChild) {
    apiChild.kill('SIGTERM');
  }
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
