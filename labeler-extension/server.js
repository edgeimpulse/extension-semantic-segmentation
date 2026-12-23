/*
 * Static server for the Segmentation Labeler extension (local development).
 *
 * The only thing a plain static file server can't do is set the
 * Content-Security-Policy response header that limits who may frame the app
 * to Studio, which is why this file exists. It serves ./site:
 *
 *   site/index.html
 *   site/dist/app.js       built by `npm run build` (or `npm run dev`)
 *   site/public/assets/…   Argon, Font Awesome, ei-tokens.css, the API bindings
 *   site/public/fonts/…    Open Sans (mobileclient.css asks for /public/fonts)
 *
 *   node server.js                      # http://localhost:8080
 *   PORT=9000 node server.js
 *   STUDIO_ORIGIN=https://staging.edgeimpulse.com node server.js
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 8080;
const ROOT = path.join(__dirname, 'site');

// Name the specific origin. Not a wildcard, and never X-Frame-Options: DENY.
const STUDIO_ORIGIN = process.env.STUDIO_ORIGIN || 'https://studio.edgeimpulse.com';
const CSP = `frame-ancestors 'self' ${STUDIO_ORIGIN};`;

const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.eot': 'application/vnd.ms-fontobject',
    '.wasm': 'application/wasm',
    '.onnx': 'application/octet-stream',
};

http.createServer((req, res) => {
    // Parse against a fixed base (the Host header is client-controlled) and
    // reject anything malformed instead of letting it throw.
    let rel;
    try {
        rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch (err) {
        res.writeHead(400).end('Bad request');
        return;
    }
    if (rel.includes('\0')) {
        res.writeHead(400).end('Bad request');
        return;
    }
    if (rel === '/') rel = '/index.html';

    // Contain path traversal. Compare against ROOT plus a separator, or a
    // sibling directory such as `${ROOT}-secrets` would pass the check.
    const file = path.resolve(ROOT, '.' + rel);
    if (!file.startsWith(ROOT + path.sep)) {
        res.writeHead(403).end('Forbidden');
        return;
    }

    fs.readFile(file, (err, body) => {
        if (err) {
            res.writeHead(404, { 'Content-Security-Policy': CSP }).end('Not found');
            return;
        }
        res.writeHead(200, {
            'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
            // Required: Studio embeds you cross-site.
            'Content-Security-Policy': CSP,
            'Referrer-Policy': 'no-referrer',
            'X-Content-Type-Options': 'nosniff',
            // Development server: always serve the latest build.
            'Cache-Control': 'no-store',
        }).end(body);
    });
}).listen(PORT, () => {
    console.log(`Segmentation Labeler on http://localhost:${PORT}`);
    console.log(`  frame-ancestors 'self' ${STUDIO_ORIGIN}`);
    console.log(`  standalone: http://localhost:${PORT}/ (paste a project API key into the configure screen)`);
    console.log(`  embedded:   register http://localhost:${PORT}/ as the extension URL in your organization`);
});
