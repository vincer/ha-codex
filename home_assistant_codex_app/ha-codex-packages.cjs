#!/usr/bin/node
'use strict';

// The launcher enters the private package directory before dropping privileges.
// Only relative, single-component names reach the filesystem. No caller-supplied
// directory, command, environment or YAML content is ever executed here.
const fs = require('node:fs');
const net = require('node:net');
const {randomUUID} = require('node:crypto');
const {TextDecoder} = require('node:util');
const socketPath = '/run/ha-codex/packages/service.sock';
const maxBytes = 512 * 1024;
const namePattern = /^[a-z][a-z0-9_]{0,62}$/;
const wireLimit = maxBytes * 6 + 1024; // JSON escaping
const usage = 'Usage: ha-codex-package list | get NAME | put NAME < file.yaml | remove NAME';

function checkFile(file) {
  const s = fs.lstatSync(file, {throwIfNoEntry: false});
  if (!s) return false;
  if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid()) {
    throw new Error('Expected an ordinary package owned by this service.');
  }
  return true;
}

function packageCommand({action, name, body}) {
  if (action === 'list') {
    return fs.readdirSync('.').filter(file => file.endsWith('.yaml') &&
      namePattern.test(file.slice(0, -5))).sort().map(file => file.slice(0, -5)+'\n').join('');
  }
  if (!['get', 'put', 'remove'].includes(action) ||
      typeof name !== 'string' || !namePattern.test(name)) throw new Error(usage);
  const file = name + '.yaml';
  const exists = checkFile(file);
  if (!exists && action !== 'put') throw new Error('Package does not exist.');
  if (action === 'get') {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const s = fs.fstatSync(fd);
      if (!s.isFile() || s.uid !== process.getuid() || s.nlink !== 1 || s.size > maxBytes) {
        throw new Error('Invalid package file or size.');
      }
      return fs.readFileSync(fd, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
  }
  if (action === 'remove') {
    fs.unlinkSync(file);
    return 'Removed ' + file + '\n';
  }
  if (typeof body !== 'string' || Buffer.byteLength(body) > maxBytes ||
      !body.trim() || body.includes('\0')) throw new Error('Expected up to 512 KiB of nonempty YAML text.');
  // Same-directory rename keeps partial writes out of the HA package loader.
  const tmp = '.' + randomUUID() + '.tmp';
  const fd = fs.openSync(tmp, 'wx', 0o644);
  try {
    try {
      fs.writeFileSync(fd, body);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, {force:true});
    throw err;
  }
  return 'Saved ' + file + '. Check the Home Assistant configuration before restarting.\n';
}

async function readText(stream, limit) {
  const chunks = [];
  let size = 0;
  // Reading the request must keep the socket writable for the reply.
  for await (const chunk of stream.iterator({destroyOnReturn:false})) {
    size += chunk.length;
    if (size > limit) {
      stream.destroy();
      throw new Error('Package or message is too large.');
    }
    chunks.push(chunk);
  }
  return new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(Buffer.concat(chunks));
}

function createServer() {
  const server = net.createServer({allowHalfOpen:true}, async socket => {
    socket.on('error', () => socket.destroy());
    socket.setTimeout(10000, () => socket.destroy());
    try {
      const request = JSON.parse(await readText(socket, wireLimit));
      socket.end(JSON.stringify({result:packageCommand(request)}));
    } catch (err) {
      if (!socket.destroyed) socket.end(JSON.stringify({error:err.code || err.message}));
    }
  });
  server.maxConnections = 8;
  return server;
}

async function main(args) {
  const [action,name] = args;
  if (action === '--serve' && process.getuid() === 10003) {
    process.umask(0o022);
    createServer().listen(socketPath, () => fs.chmodSync(socketPath, 0o660));
    return;
  }
  if (!(action === 'list' && args.length === 1) &&
      !(args.length === 2 && ['get','put','remove'].includes(action) && namePattern.test(name))) {
    throw new Error(usage);
  }
  const body = action === 'put' ? await readText(process.stdin, maxBytes) : undefined;
  const socket = net.connect(process.env.HA_CODEX_PACKAGE_SOCKET || socketPath);
  socket.setTimeout(15000, () => socket.destroy(new Error('Package service timeout.')));
  socket.end(JSON.stringify({action,name,body}));
  const response = JSON.parse(await readText(socket, wireLimit));
  if (response.error) throw new Error(response.error);
  process.stdout.write(response.result);
}

module.exports = {createServer};
if (require.main === module) {
  main(process.argv.slice(2)).catch(err => {
    const unavailable = ['ENOENT','ECONNREFUSED','EACCES'].includes(err.code);
    console.error(unavailable ? 'Package editing unavailable. Check allow_package_writes and the Local Codex log.' : err.message);
    process.exitCode = 1;
  });
}
