// Meteor-2 portal – local server.
// Serves the web app from ./public and forwards POST /ubus to the router's
// own JSON-RPC endpoint, so nothing has to be installed on the router and the
// browser never hits a cross-origin (CORS) wall.
//
// Usage:  node server.js                      (router at http://192.168.1.1)
//         ROUTER=http://192.168.8.1 node server.js
//         PORT=8080 node server.js
//
// Listens on 127.0.0.1 only: the portal is for this PC, not the whole LAN.

'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const ROUTER = new URL(arg('router') || process.env.ROUTER || 'http://192.168.1.1');
const PORT = Number(arg('port') || process.env.PORT || 8088);
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC = path.join(__dirname, 'public');
const MAX_BODY = 256 * 1024;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
};

function proxyUbus(req, res) {
  const chunks = [];
  let size = 0;
  req.on('data', (c) => {
    size += c.length;
    if (size > MAX_BODY) { res.writeHead(413).end(); req.destroy(); return; }
    chunks.push(c);
  });
  req.on('end', () => {
    if (res.writableEnded) return;
    const body = Buffer.concat(chunks);
    const up = http.request({
      protocol: ROUTER.protocol,
      hostname: ROUTER.hostname,
      port: ROUTER.port || 80,
      path: '/ubus',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length },
      timeout: 45000,
    }, (r) => {
      res.writeHead(r.statusCode || 502, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      r.pipe(res);
    });
    up.on('timeout', () => up.destroy(new Error('router timeout')));
    up.on('error', (e) => {
      if (res.headersSent) { res.end(); return; }
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ proxy_error: `Cannot reach router at ${ROUTER.origin}: ${e.message}` }));
    });
    up.end(body);
  });
}

function serveStatic(req, res) {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end('Not found'); return; }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    res.end(data);
  });
}

http.createServer((req, res) => {
  // Only same-origin requests may use the proxy (blocks other sites in the
  // browser from driving the router through this PC).
  if (req.url === '/ubus') {
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    const origin = req.headers.origin;
    if (origin && origin !== `http://${req.headers.host}`) { res.writeHead(403).end(); return; }
    if (!/application\/json/.test(req.headers['content-type'] || '')) { res.writeHead(415).end(); return; }
    proxyUbus(req, res);
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
  serveStatic(req, res);
}).listen(PORT, HOST, () => {
  console.log(`Meteor-2 portal: http://${HOST}:${PORT}  ->  router ${ROUTER.origin}`);
});
