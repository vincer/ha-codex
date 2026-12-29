#!/usr/bin/node
'use strict';

const fs = require('node:fs');
const net = require('node:net');
const {TextDecoder} = require('node:util');
const socketPath = '/run/ha-codex/core/service.sock';
const maxInput = 256 * 1024;
const maxOutput = 32 * 1024 * 1024;
const timeout = 90000;
const domain = /^[a-z0-9_]+$/;
const identifier = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const usage = 'Usage: ha-codex-core status | list [DOMAIN] | get ENTITY | check | ' +
  'restart [--allow-warnings] | services | call DOMAIN.SERVICE [--return-response] < data.json';

class PublicError extends Error {}

async function readText(stream, limit) {
  const chunks = [];
  let size = 0;
  // The server still needs the writable half after the request reaches EOF.
  const reader = stream instanceof net.Socket ? stream.iterator({destroyOnReturn:false}) : stream;
  for await (const chunk of reader) {
    size += chunk.length;
    if (size > limit) throw new PublicError('Core message exceeds the size limit.');
    chunks.push(chunk);
  }
  return new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks));
}

// Only the broker knows the token. Routes, methods, headers and the destination
// are fixed here. Never reflect a failed HTTP response or an exception to callers.
function coreApi(token, request) {
  return async (route, data) => {
    try {
      const response = await request('http://supervisor/core/api/' + route, {
        method: data === undefined ? 'GET' : 'POST',
        headers: {Authorization:'Bearer ' + token, 'Content-Type':'application/json'},
        body: JSON.stringify(data),
        redirect: 'error',
        signal: AbortSignal.timeout(timeout),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new PublicError('Home Assistant Core returned HTTP ' + response.status + '.');
      }
      return JSON.parse(await readText(response.body, maxOutput));
    } catch (err) {
      if (err instanceof PublicError) throw err;
      throw new PublicError('Core response unavailable. Verify the current state before retrying an action.');
    }
  };
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Known entity attributes can include access credentials and signed image URLs.
function filterAttributes(key, value) {
  if (/(?:token|password|secret|api_key|authorization|entity_picture)/i.test(key)) return undefined;
  return value;
}

async function command({args, body}, api, services, socket) {
  if (!Array.isArray(args) || !args.every(v => typeof v === 'string' && v.length <= 512)) {
    throw new PublicError(usage);
  }
  const [action, name, flag] = args;
  if (args.length === 1 && action === 'status') return {ready:true, services};
  if (action === 'get' && args.length === 2 && identifier.test(name)) {
    return api('states/' + name);
  }
  if (action === 'list' && (args.length === 1 || (args.length === 2 && domain.test(name)))) {
    const states = await api('states');
    return states.filter(s => !name || s.entity_id.startsWith(name + '.'))
      .map(({entity_id, state, attributes = {}}) => ({
        entity_id, state, friendly_name:attributes.friendly_name,
        unit_of_measurement:attributes.unit_of_measurement, device_class:attributes.device_class,
      }));
  }
  if (action === 'services' && args.length === 1) {
    const groups = await api('services');
    return groups.flatMap(g => Object.keys(g.services).map(s => g.domain + '.' + s)).sort();
  }
  if ((action === 'check' && args.length === 1) ||
      (action === 'restart' && (args.length === 1 || (args.length === 2 && name === '--allow-warnings')))) {
    const config = await api('config/core/check_config', {});
    if (!object(config) || !['valid','invalid'].includes(config.result) ||
        ![config.errors, config.warnings].every(v => v === null || typeof v === 'string')) {
      throw new PublicError('Unexpected Core configuration check result.');
    }
    if (action === 'check') return config;
    if (config.result !== 'valid' || config.errors) {
      throw new PublicError('Restart blocked. Run check to inspect configuration errors.');
    }
    if (config.warnings && !name) {
      throw new PublicError('Restart blocked. Review check output before using --allow-warnings.');
    }
    if (socket.destroyed) throw new PublicError('Caller disconnected.');
    await api('services/homeassistant/restart', {});
    return {restart_requested:true};
  }
  if (action === 'call' && (args.length === 2 || (args.length === 3 && flag === '--return-response')) &&
      identifier.test(name) && object(body)) {
    if (!services) throw new PublicError('Home Assistant service calls are disabled.');
    if (name === 'homeassistant.restart') throw new PublicError('Use the restart command for Core.');
    const route = 'services/' + name.replace('.', '/') + (flag ? '?return_response' : '');
    return api(route, body);
  }
  throw new PublicError(usage);
}

function createServer(token, services = false, request = fetch) {
  if (!token || /\s/.test(token)) throw new PublicError('Missing or invalid Core credential.');
  const api = coreApi(token, request);
  const server = net.createServer({allowHalfOpen:true}, async socket => {
    socket.on('error', () => socket.destroy());
    socket.setTimeout(10000, () => socket.destroy());
    try {
      const input = JSON.parse(await readText(socket, maxInput * 2));
      socket.setTimeout(2 * timeout + 5000);
      const result = await command(input, api, services, socket);
      const output = JSON.stringify({result}, filterAttributes);
      if (Buffer.byteLength(output) > maxOutput || output.includes(token)) {
        throw new PublicError('Core response withheld.');
      }
      socket.end(output);
    } catch (err) {
      const error = err instanceof PublicError ? err.message : 'Invalid Core request or response.';
      if (!socket.destroyed) socket.end(JSON.stringify({error}));
    }
  });
  server.maxConnections = 4;
  return server;
}

async function main(args) {
  if (args[0] === '--serve' && process.getuid() === 10004 &&
      (args.length === 1 || (args.length === 2 && args[1] === '--services'))) {
    const token = (await readText(process.stdin, 16384)).trim();
    process.umask(0o077);
    createServer(token, args.length === 2).listen(socketPath, () => fs.chmodSync(socketPath, 0o660));
    return;
  }
  if (!args.length || args[0] === '--serve') throw new PublicError(usage);
  let body;
  if (args[0] === 'call') {
    try {
      body = JSON.parse(await readText(process.stdin, maxInput));
      if (!object(body)) throw new Error();
    } catch {
      throw new PublicError('Provide a JSON object on stdin (up to 256 KiB).');
    }
  }
  const socket = net.connect(process.env.HA_CODEX_CORE_SOCKET || socketPath);
  socket.setTimeout(2 * timeout + 10000, () => socket.destroy(new PublicError('Core broker timeout.')));
  socket.end(JSON.stringify({args,body}));
  const response = JSON.parse(await readText(socket, maxOutput));
  if (response.error) throw new PublicError(response.error);
  process.stdout.write(JSON.stringify(response.result) + '\n');
  if (args[0] === 'check' && (response.result.result !== 'valid' || response.result.errors)) {
    process.exitCode = 1;
  }
}

module.exports = {createServer};
if (require.main === module) {
  main(process.argv.slice(2)).catch(err => {
    console.error(err instanceof PublicError ? err.message :
      'Core management unavailable. Check the Local Codex settings and log.');
    process.exitCode = 1;
  });
}
