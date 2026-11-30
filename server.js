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
h2{margin:0;font-size:20px;text-align:center}
.sub{margin:4px 0 0;color:#ffffffc7;font-size:15px}
.msg{min-height:1.4em;margin:0;text-align:center;font-size:14px;color:#ffffffc7}.msg.err{color:#fecaca}
.btn{position:relative;overflow:hidden;display:flex;align-items:center;justify-content:center;gap:10px;width:100%;border:0;border-radius:16px;padding:15px 20px;font:inherit;font-weight:650;font-size:17px;color:#fff;cursor:pointer;background:linear-gradient(135deg,#0891b2,#4f46e5 52%,#7c3aed) 0 0/200% 100%;box-shadow:0 12px 28px -10px #6366f1cc;transition:transform .2s,box-shadow .25s,background-position .5s}
.btn::after{content:"";position:absolute;inset:0;background:linear-gradient(110deg,#0000 30%,#ffffff59 50%,#0000 70%);transform:translateX(-120%);transition:transform .7s}
.btn svg{width:22px;height:22px;flex:none}
@media(hover:hover){.btn:hover:not(:disabled){background-position:100% 0;transform:translateY(-2px);box-shadow:0 18px 34px -10px #7c3aedd9}.btn:hover::after{transform:translateX(120%)}}
.btn:active:not(:disabled){transform:scale(.97)}.btn:disabled{opacity:.55;cursor:not-allowed}
.btn.ghost{background:#ffffff1f;box-shadow:inset 0 0 0 1px #ffffff4d}
:focus-visible{outline:3px solid #a5f3fc;outline-offset:3px}
.head{display:flex;align-items:center;gap:14px}
.logo{flex:none;display:grid;place-items:center;width:56px;height:56px;border-radius:18px;background:linear-gradient(135deg,#0891b2,#4f46e5 52%,#7c3aed);box-shadow:0 10px 24px -8px #6366f1e6,inset 0 1px 0 #ffffff66;animation:float 4s ease-in-out infinite}
.logo svg{width:30px;height:30px}
@keyframes float{50%{transform:translateY(-4px)}}
.ic{fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.paper{animation:feed 2s ease-in-out infinite}@keyframes feed{50%{transform:translateY(3px)}}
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
