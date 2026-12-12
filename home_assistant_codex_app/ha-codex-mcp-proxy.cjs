'use strict';

// Credentials arrive on stdin from Supervisor options. Only this process
// attaches them to requests for the configured Home Assistant Assist endpoint.
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');

function readSettings(options) {
  const url = new URL(options.ha_mcp_url);
  if (url.protocol !== 'https:' || url.pathname !== '/api/mcp/assist' ||
      url.search || url.hash || url.username || url.password) {
    throw new Error('Set the HTTPS URL for the Home Assistant /api/mcp/assist endpoint.');
  }
  const token = options.ha_mcp_token;
  if (typeof token !== 'string' || !/^[A-Za-z0-9._~-]+$/.test(token)) {
    throw new Error('Set a Home Assistant bearer token for the Assist endpoint.');
  }
  return {url, token};
}

function createProxy({url, token}, requestUpstream = https.request) {
  return http.createServer((req, res) => {
    if (req.headers.host !== '127.0.0.1:7763' || req.headers.origin !== undefined) {
      res.writeHead(403).end();
      return;
    }
    if (req.url === '/health' && req.method === 'GET') {
      res.writeHead(200).end('ready');
      return;
    }
    if (req.url !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    // HA's streamable Assist endpoint is stateless and handles POST only.
    if (req.method !== 'POST') {
      res.writeHead(405, {allow: 'POST'}).end();
      return;
    }
    if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
      res.writeHead(415).end();
      return;
    }
    const headers = {
      authorization: 'Bearer ' + token,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    };
    if (req.headers['mcp-protocol-version']) {
      headers['mcp-protocol-version'] = req.headers['mcp-protocol-version'];
    }
    const upstream = requestUpstream(url, {method: 'POST', headers}, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400) {
        response.resume();
        res.writeHead(502).end('Unexpected redirect from Home Assistant');
        return;
      }
      const contentType = response.headers['content-type'];
      res.writeHead(response.statusCode, contentType ? {'content-type': contentType} : {});
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    upstream.setTimeout(75000, () => upstream.destroy());
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
}

if (require.main === module) {
  try {
    const settings = readSettings(JSON.parse(fs.readFileSync(0, 'utf8')));
    const proxy = createProxy(settings);
    proxy.on('error', () => {
      console.error('Unable to start the local Home Assistant MCP proxy.');
      process.exit(1);
    });
    proxy.listen(7763, '127.0.0.1');
  } catch {
    console.error('Check the HTTPS Assist endpoint and bearer token in the app settings.');
    process.exitCode = 1;
  }
}

module.exports = {createProxy, readSettings};
