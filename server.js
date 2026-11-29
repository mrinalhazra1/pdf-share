'use strict';

/*
  One-time PDF print links. No dependencies, Node 18+.

  - PDFs are kept in memory only (never written to disk) and dropped when the
    link expires, is used, or the server restarts.
  - A link is "used" the moment its Print button is pressed (checked here, on the server).
  - Every response is sent with no-cache headers.
*/

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------- Settings (all optional environment variables) ----------
const PORT = Number(process.env.PORT) || 3000;
const TTL_MS = (Number(process.env.EXPIRY_SECONDS) || 120) * 1000; // link lifetime
const MAX_MB = Number(process.env.MAX_MB) || 10;                   // max PDF size
const MAX_BYTES = MAX_MB * 1024 * 1024;
const MAX_ACTIVE = Number(process.env.MAX_ACTIVE) || 20;           // max live links at once
const PASSCODE = process.env.UPLOAD_PASSCODE || '';                // protects uploading only

// ---------- Pages ----------
const readPage = (name) => fs.readFileSync(path.join(__dirname, 'public', name), 'utf8');

const INDEX = readPage('index.html')
  .replace('{{MAX_MB}}', String(MAX_MB))
  .replace('{{NEED_PASS}}', PASSCODE ? 'true' : 'false');

const VIEW = readPage('view.html');

const EXPIRED = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Access Expired</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px system-ui,sans-serif;color:#111;background:#fff}
h1{font-size:22px;margin:0}
@media(prefers-color-scheme:dark){body{color:#eee;background:#111}}
</style></head><body><h1>Access Expired</h1></body></html>`;

// ---------- Link store ----------
const links = new Map(); // id -> { buf, expires, timer }
const ID_RE = /^[A-Za-z0-9_-]{24}$/;

// Returns the live link, or null if it never existed, expired, or was used.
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

// Deletes the PDF from the server (memory) and forgets the link.
function destroy(id) {
  const link = links.get(id);
  if (!link) return;
  clearTimeout(link.timer);
  links.delete(id);
  link.buf = null;
}

// ---------- Helpers ----------
const NO_CACHE = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
  'Pragma': 'no-cache',
  'Expires': '0',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
};

function send(res, status, body, type = 'text/html; charset=utf-8', extra = {}) {
  res.writeHead(status, {
    ...NO_CACHE,
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    ...extra,
  });
  res.end(body);
}

const sendJson = (res, status, obj) =>
  send(res, status, JSON.stringify(obj), 'application/json; charset=utf-8');

function sameSecret(a, b) {
  const hash = (s) => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
}

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > max) {
        chunks.length = 0;
        reject(Object.assign(new Error('too large'), { tooBig: true }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
    req.on('close', () => reject(new Error('aborted')));
  });
}

function tooBig(req, res) {
  res.setHeader('Connection', 'close');
  res.on('finish', () => req.destroy());
  sendJson(res, 413, { error: `File is larger than ${MAX_MB} MB.` });
}

// ---------- Routes ----------
async function upload(req, res) {
  // Check the passcode before reading any of the body.
  if (PASSCODE && !sameSecret(req.headers['x-passcode'] || '', PASSCODE)) {
    return sendJson(res, 401, { error: 'Wrong passcode.' });
  }
  if (links.size >= MAX_ACTIVE) {
    return sendJson(res, 429, { error: 'Too many active links. Try again in a minute.' });
  }
  if (Number(req.headers['content-length'] || 0) > MAX_BYTES) {
    return tooBig(req, res);
  }

  let buf;
  try {
    buf = await readBody(req, MAX_BYTES);
  } catch (err) {
    if (err.tooBig) return tooBig(req, res);
    return; // client went away
  }

  if (!buf.length || !buf.subarray(0, 1024).includes('%PDF-')) {
    return sendJson(res, 400, { error: 'That does not look like a PDF.' });
  }

  const id = crypto.randomBytes(18).toString('base64url'); // 24 chars, unguessable
  const timer = setTimeout(() => destroy(id), TTL_MS);
  links.set(id, { buf, expires: Date.now() + TTL_MS, timer });
  sendJson(res, 200, { id, expiresIn: Math.round(TTL_MS / 1000) });
}

async function route(req, res) {
  const { pathname } = new URL(req.url, 'http://localhost');
  const { method } = req;
  let m;

  if (method === 'GET' && pathname === '/') return send(res, 200, INDEX);

  if (method === 'GET' && pathname === '/healthz') return send(res, 200, 'ok', 'text/plain');

  if (method === 'GET' && pathname === '/favicon.ico') {
    res.writeHead(204, NO_CACHE);
    return res.end();
  }

  if (method === 'POST' && pathname === '/api/upload') return upload(req, res);

  // The share link. Opening it never uses it up; only pressing Print does.
  if (method === 'GET' && (m = pathname.match(/^\/v\/([^/]+)$/))) {
    return getLink(m[1]) ? send(res, 200, VIEW) : send(res, 410, EXPIRED);
  }

  // The viewer page fetches the PDF here. The custom header means pasting this
  // URL into a browser tab does not show the PDF with the browser's own toolbar.
  if (method === 'GET' && (m = pathname.match(/^\/api\/f\/([^/]+)$/))) {
    if (req.headers['x-viewer'] !== '1') return sendJson(res, 403, { error: 'Forbidden' });
    const link = getLink(m[1]);
    if (!link) return sendJson(res, 410, { error: 'Expired' });
    return send(res, 200, link.buf, 'application/octet-stream', {
      'X-Expires-In': String(link.expires - Date.now()),
    });
  }

  // Print pressed: burn the link. The first request wins, later ones get 410.
  if (method === 'POST' && (m = pathname.match(/^\/api\/use\/([^/]+)$/))) {
    if (!getLink(m[1])) return sendJson(res, 410, { error: 'Expired' });
    destroy(m[1]);
    return sendJson(res, 200, { ok: true });
  }

  return send(res, 404, 'Not found', 'text/plain');
}

const server = http.createServer((req, res) => {
  route(req, res).catch(() => {
    if (!res.headersSent) sendJson(res, 500, { error: 'Server error' });
    else res.end();
  });
});

server.listen(PORT, () => {
  console.log(`Running on port ${PORT}. Links last ${TTL_MS / 1000}s, max PDF ${MAX_MB} MB.`);
  if (!PASSCODE) {
    console.warn('WARNING: UPLOAD_PASSCODE is not set, so anyone who finds this site can upload.');
  }
});
