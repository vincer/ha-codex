'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const {once} = require('node:events');
const {PassThrough} = require('node:stream');
const {test} = require('node:test');
const {createProxy, readSettings} = require('../../home_assistant_codex_app/ha-codex-mcp-proxy.cjs');

const url = 'https://ha.example.test/api/mcp/assist';
const token = 'fixture-only';

test('accept only the exact verified HTTPS Assist endpoint', () => {
  assert.equal(readSettings({ha_mcp_url: url, ha_mcp_token: token}).url.href, url);
  for (const target of [url.replace('https:', 'http:'), url + '?q=1', url + '/x',
    url.replace('/assist', ''), url.replace('ha.example', 'user@ha.example')]) {
    assert.throws(() => readSettings({ha_mcp_url: target, ha_mcp_token: token}));
  }
  assert.throws(() => readSettings({ha_mcp_url: url, ha_mcp_token: ''}));
});

test('forward only local MCP POSTs to the fixed upstream, discard other headers and redirects', async (t) => {
  const calls = [];
  let status = 200;
  function upstream(target, options, done) {
    const stream = new PassThrough();
    stream.setTimeout = () => {};
    let body = '';
    stream.on('data', (chunk) => { body += chunk; });
    stream.on('end', () => {
      calls.push({url: target.href, headers: options.headers, body});
      const response = new PassThrough();
      response.statusCode = status;
      response.headers = {'content-type': 'application/json', location: 'https://elsewhere.example/'};
      done(response);
      response.end('{}');
    });
    return stream;
  }
  const proxy = createProxy(readSettings({ha_mcp_url: url, ha_mcp_token: token}), upstream);
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  t.after(() => proxy.close());
  function send(path, method = 'POST', extra = {}) {
    return new Promise((resolve, reject) => {
      const request = http.request({
        host: '127.0.0.1', port: proxy.address().port, path, method,
        headers: {host: '127.0.0.1:7763', 'content-type': 'application/json', ...extra},
      }, (response) => {
        response.resume();
        response.on('end', () => resolve(response));
      });
      request.on('error', reject);
      request.end(method === 'POST' ? '{}' : undefined);
    });
  }
  assert.equal((await send('/health', 'GET')).statusCode, 200);
  assert.equal((await send('/api/states')).statusCode, 404);
  assert.equal((await send('/mcp?path=/api/states')).statusCode, 404);
  assert.equal((await send('/mcp', 'GET')).statusCode, 405);
  assert.equal((await send('/mcp', 'POST', {host: 'untrusted.test'})).statusCode, 403);
  assert.equal((await send('/mcp', 'POST', {origin: 'https://untrusted.test'})).statusCode, 403);
  assert.equal((await send('/mcp', 'POST', {'content-type': 'text/plain'})).statusCode, 415);
  assert.equal(calls.length, 0);
  const ok = await send('/mcp', 'POST', {authorization: 'client-value', cookie: 'x', 'mcp-protocol-version': '2025-03-26'});
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(calls[0], {url, body: '{}', headers: {
    authorization: 'Bearer ' + token, 'content-type': 'application/json',
    accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-03-26',
  }});
  status = 307;
  const redirect = await send('/mcp');
  assert.equal(redirect.statusCode, 502);
  assert.equal(redirect.headers.location, undefined);
  assert.equal(calls.length, 2);
});
