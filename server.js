'use strict';

/*
  One-time PDF print links. Zero external dependencies, Node 18+.

  - PDFs are kept strictly in memory (never written to disk), zero-filled,
    and dropped as soon as delivered to the single authorized print session,
    when Print is pressed, when the link expires, or when the server restarts.
  - Each link allows at most ONE authorized print session, enforced atomically
    on the server via a single-use session token.
  - Every response is sent with strict no-cache and anti-embedding headers.
*/

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- Settings (all optional environment variables) ----------
const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_EXPIRIES = new Set([30, 60, 120, 300, 600]);
const DEFAULT_EXPIRY_SEC = ALLOWED_EXPIRIES.has(Number(process.env.EXPIRY_SECONDS))
  ? Number(process.env.EXPIRY_SECONDS)
  : 120;
const MAX_MB = Number(process.env.MAX_MB) || 10;         // max total upload size per link
const MAX_BYTES = MAX_MB * 1024 * 1024;
const MAX_FILES = Number(process.env.MAX_FILES) || 10;   // max PDFs per link
const MAX_ACTIVE = Number(process.env.MAX_ACTIVE) || 20; // max live links at once
const PASSCODE = process.env.UPLOAD_PASSCODE || '';      // protects uploading only
const MAX_META_BYTES = 64 * 1024;
const ALLOWED_WM_POS = new Set(['diagonal', 'tiled', 'top', 'center', 'bottom']);

// ---------- Pages ----------
const readPage = (name) => fs.readFileSync(path.join(__dirname, 'public', name), 'utf8');

const INDEX = readPage('index.html')
  .replace('{{MAX_MB}}', String(MAX_MB))
  .replace('{{MAX_FILES}}', String(MAX_FILES))
  .replace('{{NEED_PASS}}', PASSCODE ? 'true' : 'false');

const VIEW = readPage('view.html');

const EXPIRED = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="theme-color" content="#312e81">
<title>Access Expired</title><style>*{box-sizing:border-box}html,body{margin:0}
body{min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:18px;color:#fff;background:#0b1030;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
[hidden]{display:none!important}
.bg{position:fixed;inset:0;z-index:-1;overflow:hidden;background:linear-gradient(125deg,#1e3a8a,#5b21b6,#0e7490,#3730a3);background-size:320% 320%;animation:flow 18s ease-in-out infinite}
.bg i{position:absolute;width:46vmax;height:46vmax;border-radius:50%;animation:drift 24s ease-in-out infinite alternate}
.bg i:nth-child(1){left:-12vmax;top:-14vmax;background:radial-gradient(circle,#22d3ee80,#0000 66%)}
.bg i:nth-child(2){right:-14vmax;top:10vmax;background:radial-gradient(circle,#a78bfa88,#0000 66%);animation-delay:-9s;animation-direction:alternate-reverse}
.bg i:nth-child(3){left:15vmax;bottom:-22vmax;background:radial-gradient(circle,#3b82f68c,#0000 66%);animation-delay:-15s}
@keyframes flow{50%{background-position:100% 50%}}
@keyframes drift{to{transform:translate3d(8vmax,6vmax,0) scale(1.18)}}
.card{width:min(100%,440px);padding:clamp(20px,5vw,32px);border-radius:28px;border:1px solid #ffffff4d;background:linear-gradient(150deg,#ffffff38,#ffffff12),#0c103866;-webkit-backdrop-filter:blur(22px) saturate(150%);backdrop-filter:blur(22px) saturate(150%);box-shadow:0 30px 70px -20px #060828a6,inset 0 1px 0 #ffffff40;animation:rise .7s cubic-bezier(.2,.8,.2,1) both}
@keyframes rise{from{opacity:0;transform:translateY(24px) scale(.97)}}
.view{display:grid;gap:16px;animation:fade .5s ease both}
@keyframes fade{from{opacity:0;transform:translateY(10px)}}
h1{margin:0;font-size:clamp(24px,6vw,29px);line-height:1.15;letter-spacing:-.02em;background:linear-gradient(90deg,#fff,#c7d2fe 55%,#a5f3fc);-webkit-background-clip:text;background-clip:text;color:transparent}
.sub{margin:4px 0 0;color:#ffffffc7;font-size:15px}
.ic{fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
@keyframes float{50%{transform:translateY(-4px)}}
@keyframes spin{to{transform:rotate(360deg)}}
@keyframes pop{from{opacity:0;transform:scale(.4)}}
.gone{justify-items:center;text-align:center;padding:6px 0}
.clock{position:relative;width:104px;height:104px;animation:float 3.5s ease-in-out infinite}
.clock>svg{width:100%;height:100%}
.hm,.hh{transform-origin:48px 48px;animation:spin 6s linear infinite}.hh{animation-duration:72s}
.clock .x{position:absolute;right:-4px;bottom:-2px;display:grid;place-items:center;width:36px;height:36px;border-radius:50%;background:linear-gradient(135deg,#f472b6,#fb923c);box-shadow:0 8px 18px -6px #f472b6e6;animation:pop .6s cubic-bezier(.2,1.6,.4,1) .3s both}
.clock .x svg{width:18px;height:18px;stroke-width:3}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important}}</style></head><body><div class="bg" aria-hidden="true"><i></i><i></i><i></i></div><main class="card"><section class="view gone"><div class="clock"><svg viewBox="0 0 96 96" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"><circle cx="48" cy="48" r="38"/><path class="hm" d="M48 24v24"/><path class="hh" d="M48 48l13 8"/></svg><span class="x"><svg class="ic" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg></span></div>
<h1>Access Expired</h1>
<p class="sub">This link has expired or has already been used. Please ask the sender for a new one.</p></section></main></body></html>`;

// ---------- Link store ----------
const links = new Map(); // id -> { files, watermark, ttlMs, expires, timer, state, sessionToken, fetchedFiles }
const ID_RE = /^[A-Za-z0-9_-]{24}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;

function getLink(id) {
  if (!ID_RE.test(id)) return null;
  const link = links.get(id);
  if (!link) return null;
  if (Date.now() >= link.expires) {
    destroy(id);
    return null;
  }
  return link;
}

function pruneExpired() {
  const now = Date.now();
  for (const [id, link] of links) {
    if (now >= link.expires) destroy(id);
  }
}

// Zero-fills and removes all PDF buffers from memory and invalidates the link.
function destroy(id) {
  const link = links.get(id);
  if (!link) return;
  clearTimeout(link.timer);
  link.state = 'used';
  link.sessionToken = null;
  if (Array.isArray(link.files)) {
    for (const f of link.files) {
      if (f && Buffer.isBuffer(f.buf)) {
        f.buf.fill(0);
        f.buf = null;
      }
    }
    link.files = null;
  }
  links.delete(id);
}

// ---------- Helpers ----------
const NO_CACHE = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0, private',
  'Pragma': 'no-cache',
  'Expires': '0',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
};

const CSP_INDEX =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const CSP_VIEW =
  "default-src 'none'; script-src 'unsafe-inline' https://cdn.jsdelivr.net blob:; worker-src https://cdn.jsdelivr.net blob:; connect-src 'self' https://cdn.jsdelivr.net blob: data:; img-src 'self' blob: data:; font-src 'self' blob: data: https://cdn.jsdelivr.net; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

function send(res, status, body, type = 'text/html; charset=utf-8', extra = {}) {
  res.writeHead(status, {
    ...NO_CACHE,
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    ...extra,
  });
  res.end(body);
}

const sendJson = (res, status, obj, extra = {}) =>
  send(res, status, JSON.stringify(obj), 'application/json; charset=utf-8', extra);

function sameSecret(a, b) {
  const hash = (s) => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
}

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > max) {
        done = true;
        chunks.length = 0;
        reject(Object.assign(new Error('too large'), { tooBig: true }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
    req.on('close', () => {
      if (done) return;
      done = true;
      reject(new Error('aborted'));
    });
  });
}

function tooBig(req, res) {
  res.setHeader('Connection', 'close');
  res.on('finish', () => req.destroy());
  sendJson(res, 413, { error: `Total upload exceeds ${MAX_MB} MB.` });
}

function isPdfBuffer(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 5 && buf.subarray(0, 1024).includes('%PDF-');
}

function normalizeWatermark(raw) {
  if (!raw || typeof raw !== 'object' || !raw.enabled) {
    return { enabled: false };
  }
  const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, 80) : '';
  const confidential = Boolean(raw.confidential);
  const includeDate = Boolean(raw.includeDate);
  const includeTime = Boolean(raw.includeTime);
  if (!text && !confidential && !includeDate && !includeTime) {
    return { enabled: false };
  }
  const opacityRaw = Number(raw.opacity);
  const opacity = Number.isFinite(opacityRaw)
    ? Math.min(0.7, Math.max(0.1, opacityRaw))
    : 0.25;
  const position = ALLOWED_WM_POS.has(raw.position) ? raw.position : 'diagonal';
  return { enabled: true, text, confidential, includeDate, includeTime, opacity, position };
}

function parseBundle(buf) {
  if (buf.length < 6) throw new Error('Invalid upload payload.');
  const metaLen = buf.readUInt32BE(0);
  if (!metaLen || metaLen > MAX_META_BYTES || 4 + metaLen > buf.length) {
    throw new Error('Invalid upload metadata.');
  }

  let meta;
  try {
    meta = JSON.parse(buf.subarray(4, 4 + metaLen).toString('utf8'));
  } catch {
    throw new Error('Malformed upload metadata.');
  }
  if (!meta || typeof meta !== 'object') throw new Error('Invalid upload metadata.');

  const expiryRaw = meta.expirySeconds === undefined ? DEFAULT_EXPIRY_SEC : Number(meta.expirySeconds);
  if (!ALLOWED_EXPIRIES.has(expiryRaw)) {
    throw new Error('Invalid link expiry option.');
  }

  if (!Array.isArray(meta.files) || meta.files.length === 0) {
    throw new Error('Choose at least one PDF.');
  }
  if (meta.files.length > MAX_FILES) {
    throw new Error(`You can upload up to ${MAX_FILES} PDFs at once.`);
  }

  let offset = 4 + metaLen;
  const totalPayloadBytes = buf.length - offset;
  if (totalPayloadBytes <= 0 || totalPayloadBytes > MAX_BYTES) {
    throw new Error(`Total upload exceeds ${MAX_MB} MB.`);
  }

  const files = [];
  let expectedSum = 0;
  for (let i = 0; i < meta.files.length; i++) {
    const item = meta.files[i];
    if (!item || typeof item !== 'object') throw new Error('Invalid file entry.');
    const size = Number(item.size);
    if (!Number.isInteger(size) || size <= 0 || offset + size > buf.length) {
      throw new Error('Invalid file size.');
    }
    expectedSum += size;
    const fileBuf = Buffer.from(buf.subarray(offset, offset + size));
    offset += size;

    if (!isPdfBuffer(fileBuf)) {
      fileBuf.fill(0);
      for (const prev of files) prev.buf.fill(0);
      throw new Error('One of the files does not look like a valid PDF.');
    }

    const safeName = typeof item.name === 'string'
      ? path.basename(item.name).slice(0, 120) || `document-${i + 1}.pdf`
      : `document-${i + 1}.pdf`;

    files.push({ name: safeName, size, buf: fileBuf });
  }

  if (expectedSum !== totalPayloadBytes || offset !== buf.length) {
    for (const f of files) f.buf.fill(0);
    throw new Error('Upload size mismatch.');
  }

  return {
    expirySeconds: expiryRaw,
    watermark: normalizeWatermark(meta.watermark),
    files,
  };
}

function authorizeSession(req, link) {
  const token = String(req.headers['x-session-token'] || '');
  if (!TOKEN_RE.test(token) || !link.sessionToken) return false;
  return sameSecret(token, link.sessionToken);
}

// ---------- Routes ----------
async function upload(req, res) {
  // Check the passcode before reading any of the body.
  if (PASSCODE && !sameSecret(req.headers['x-passcode'] || '', PASSCODE)) {
    return sendJson(res, 401, { error: 'Wrong passcode.' });
  }

  pruneExpired();
  if (links.size >= MAX_ACTIVE) {
    return sendJson(res, 429, { error: 'Too many active links. Try again in a minute.' });
  }

  const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const isBundle = contentType === 'application/x-pdf-bundle';
  const maxAllowed = isBundle ? MAX_BYTES + MAX_META_BYTES + 4 : MAX_BYTES;

  if (Number(req.headers['content-length'] || 0) > maxAllowed) {
    return tooBig(req, res);
  }

  let rawBuf;
  try {
    rawBuf = await readBody(req, maxAllowed);
  } catch (err) {
    if (err.tooBig) return tooBig(req, res);
    return;
  }

  let expirySeconds = DEFAULT_EXPIRY_SEC;
  let watermark = { enabled: false };
  let files = [];

  if (isBundle) {
    try {
      const parsed = parseBundle(rawBuf);
      expirySeconds = parsed.expirySeconds;
      watermark = parsed.watermark;
      files = parsed.files;
    } catch (err) {
      rawBuf.fill(0);
      return sendJson(res, 400, { error: err.message || 'Invalid upload.' });
    }
    rawBuf.fill(0);
  } else {
    // Legacy single-PDF upload compatibility
    const hdrExp = req.headers['x-expiry-seconds'];
    if (hdrExp !== undefined) {
      const n = Number(hdrExp);
      if (!ALLOWED_EXPIRIES.has(n)) {
        rawBuf.fill(0);
        return sendJson(res, 400, { error: 'Invalid link expiry option.' });
      }
      expirySeconds = n;
    }
    if (!isPdfBuffer(rawBuf)) {
      rawBuf.fill(0);
      return sendJson(res, 400, { error: 'That does not look like a PDF.' });
    }
    files = [{ name: 'document.pdf', size: rawBuf.length, buf: rawBuf }];
  }

  const ttlMs = expirySeconds * 1000;
  const id = crypto.randomBytes(18).toString('base64url'); // 24 chars, unguessable
  const timer = setTimeout(() => destroy(id), ttlMs);

  links.set(id, {
    files,
    watermark,
    ttlMs,
    expires: Date.now() + ttlMs,
    timer,
    state: 'ready',
    sessionToken: null,
    fetchedFiles: new Set(),
  });

  sendJson(res, 200, {
    id,
    expiresIn: expirySeconds,
    fileCount: files.length,
  });
}

async function route(req, res) {
  const { pathname } = new URL(req.url, 'http://localhost');
  const { method } = req;
  let m;

  if (method === 'GET' && pathname === '/') {
    return send(res, 200, INDEX, 'text/html; charset=utf-8', {
      'Content-Security-Policy': CSP_INDEX,
    });
  }

  if (method === 'GET' && pathname === '/healthz') {
    return send(res, 200, 'ok', 'text/plain; charset=utf-8');
  }

  if (method === 'GET' && pathname === '/favicon.ico') {
    res.writeHead(204, NO_CACHE);
    return res.end();
  }

  if (method === 'POST' && pathname === '/api/upload') {
    return upload(req, res);
  }

  // Share link: serves the static viewer shell only if the link is still unused & unexpired.
  // Bots/link-previewers fetching GET /v/:id never receive PDF bytes or claim the session.
  if (method === 'GET' && (m = pathname.match(/^\/v\/([^/]+)$/))) {
    const link = getLink(m[1]);
    if (!link || link.state !== 'ready') {
      return send(res, 410, EXPIRED);
    }
    return send(res, 200, VIEW, 'text/html; charset=utf-8', {
      'Content-Security-Policy': CSP_VIEW,
    });
  }

  // Atomically claim the single authorized print session for this link.
  if (method === 'POST' && (m = pathname.match(/^\/api\/session\/([^/]+)$/))) {
    const link = getLink(m[1]);
    if (!link || link.state !== 'ready' || !Array.isArray(link.files)) {
      return sendJson(res, 410, { error: 'Expired' });
    }
    const sessionToken = crypto.randomBytes(24).toString('base64url'); // 32 chars
    link.state = 'claimed';
    link.sessionToken = sessionToken;

    return sendJson(res, 200, {
      sessionToken,
      expiresIn: Math.max(0, link.expires - Date.now()),
      totalTtl: link.ttlMs,
      fileCount: link.files.length,
      watermark: link.watermark,
    });
  }

  // Deliver each PDF file once to the single authorized session, then wipe it from server RAM.
  if (method === 'GET' && (m = pathname.match(/^\/api\/f\/([^/]+)\/(\d+)$/))) {
    const link = getLink(m[1]);
    const idx = Number(m[2]);
    if (!link || link.state !== 'claimed' || !Array.isArray(link.files)) {
      return sendJson(res, 410, { error: 'Expired' });
    }
    if (!authorizeSession(req, link)) {
      return sendJson(res, 403, { error: 'Forbidden' });
    }
    if (!Number.isInteger(idx) || idx < 0 || idx >= link.files.length || link.fetchedFiles.has(idx)) {
      return sendJson(res, 410, { error: 'Expired' });
    }

    const entry = link.files[idx];
    if (!entry || !Buffer.isBuffer(entry.buf)) {
      return sendJson(res, 410, { error: 'Expired' });
    }

    link.fetchedFiles.add(idx);
    const fileBuf = entry.buf;
    entry.buf = null;

    if (link.fetchedFiles.size === link.files.length) {
      link.files = null;
    }

    const wipe = () => fileBuf.fill(0);
    res.on('finish', wipe);
    res.on('close', wipe);

    return send(res, 200, fileBuf, 'application/octet-stream');
  }

  // Block legacy/direct /api/f/:id probes.
  if (pathname.match(/^\/api\/f\/[^/]+$/)) {
    return sendJson(res, 403, { error: 'Forbidden' });
  }

  // Print pressed: immediately burn the link for the authorized session.
  if (method === 'POST' && (m = pathname.match(/^\/api\/use\/([^/]+)$/))) {
    const link = getLink(m[1]);
    if (!link || link.state !== 'claimed') {
      return sendJson(res, 410, { error: 'Expired' });
    }
    if (!authorizeSession(req, link)) {
      return sendJson(res, 403, { error: 'Forbidden' });
    }
    destroy(m[1]);
    return sendJson(res, 200, { ok: true }, { 'Clear-Site-Data': '"cache"' });
  }

  return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
}

const server = http.createServer((req, res) => {
  route(req, res).catch(() => {
    if (!res.headersSent) sendJson(res, 500, { error: 'Server error' });
    else res.end();
  });
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(
      `Running on port ${PORT}. Default expiry ${DEFAULT_EXPIRY_SEC}s, max total ${MAX_MB} MB, max files ${MAX_FILES}.`
    );
    if (!PASSCODE) {
      console.warn('WARNING: UPLOAD_PASSCODE is not set, so anyone who finds this site can upload.');
    }
  });
}

module.exports = { server, links, destroy };
