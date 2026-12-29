#!/usr/bin/node
'use strict';

// The launcher pins cwd to the configuration mount and strips capabilities,
// credentials and the inherited environment. Never follow caller-supplied
// directories, execute YAML, or accept a target path from the client.
const fs = require('node:fs');
const net = require('node:net');
const {createHash, randomUUID} = require('node:crypto');
const {TextDecoder} = require('node:util');
const socketPath = '/run/ha-codex/yaml/service.sock';
const backupDir = '/data/ha-codex-yaml';
const maxBytes = 1024 * 1024;
const wireLimit = 6 * maxBytes + 4096; // JSON escaping
const usage = 'Usage: ha-codex-yaml list | get FILE.yaml | hash FILE.yaml | put FILE.yaml CURRENT_SHA256 < edited.yaml | rollback FILE.yaml CURRENT_SHA256';
const sha = body => createHash('sha256').update(body).digest('hex');
const decode = bytes => new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes);
const owned = stat => stat.uid === process.getuid() && stat.gid === process.getgid();

function allowed(name) {
  return typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,119}\.yaml$/.test(name)
    && name.toLowerCase() !== 'secrets.yaml';
}

function ordinary(s, limit) {
  return s.isFile() && owned(s) && s.nlink === 1 && !(s.mode & 0o7000) && s.size <= limit;
}

function privateDir(dir) {
  const s = fs.lstatSync(dir);
  if (!s.isDirectory() || !owned(s) || (s.mode & 0o7777) !== 0o700) {
    throw new Error('Expected a private backup directory.');
  }
}

function read(file, limit = maxBytes) {
  const before = fs.lstatSync(file);
  if (!ordinary(before, limit)) throw new Error('Expected an ordinary, service-owned YAML file up to 1 MiB.');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const s = fs.fstatSync(fd);
    if (!ordinary(s, limit) || s.dev !== before.dev || s.ino !== before.ino) {
      throw new Error('File changed during open.');
    }
    const bytes = Buffer.alloc(s.size);
    if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== s.size ||
        fs.fstatSync(fd).size !== s.size) throw new Error('File changed during read.');
    return {body:decode(bytes), stat:s};
  } finally {
    fs.closeSync(fd);
  }
}

// A single synchronous writer serializes clients. Recheck external changes
// immediately before rename and keep incomplete files out of YAML scans.
function replace(dir, name, text, mode, beforeRename) {
  const tmp = dir + '/.' + randomUUID() + '.tmp';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      if (!owned(fs.fstatSync(fd))) throw new Error('Cannot preserve file ownership.');
      fs.writeFileSync(fd, text);
      fs.fchmodSync(fd, mode);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    beforeRename();
    fs.renameSync(tmp, dir + '/' + name);
  } catch (err) {
    fs.rmSync(tmp, {force:true});
    throw err;
  }
  const directory = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
}

function command({action, name, expected, body}, dir) {
  if (action === 'list') {
    return fs.readdirSync('.').filter(allowed).filter(file => {
      const s = fs.lstatSync(file, {throwIfNoEntry:false});
      return s && ordinary(s, maxBytes);
    }).sort().map(file => file + '\n').join('');
  }
  if (!allowed(name) || !['get', 'hash', 'put', 'rollback'].includes(action)) throw new Error(usage);
  const current = read(name);
  if (action === 'get') return current.body;
  if (action === 'hash') return sha(current.body) + '\n';
  if (expected !== sha(current.body)) throw new Error('Current SHA-256 differs. Read the file again.');
  privateDir(dir);
  const snapshot = name + '.bak';
  const backup = dir + '/' + snapshot;
  if (action === 'rollback') {
    const saved = JSON.parse(read(backup, wireLimit).body);
    if (saved.name !== name || saved.after !== expected || typeof saved.body !== 'string' ||
        Buffer.byteLength(saved.body) > maxBytes || sha(saved.body) !== saved.before) {
      throw new Error('No matching rollback snapshot.');
    }
    body = saved.body;
  } else if (typeof body !== 'string' || !body.trim() || body.includes('\0') ||
             !body.isWellFormed() || Buffer.byteLength(body) > maxBytes) {
    throw new Error('Expected up to 1 MiB of nonempty YAML text.');
  }
  if (body === current.body) return 'Unchanged ' + name + '\n';
  const after = sha(body);
  const check = () => {
    const latest = read(name);
    if (latest.stat.dev !== current.stat.dev || latest.stat.ino !== current.stat.ino ||
        latest.stat.mode !== current.stat.mode || sha(latest.body) !== expected) {
      throw new Error('File changed during editing. Read it again.');
    }
  };
  replace('.', name, body, current.stat.mode & 0o777, () => {
    check();
    if (action === 'put') {
      const saved = JSON.stringify({name, before:expected, after, body:current.body});
      replace(dir, snapshot, saved, 0o600, () => {
        const prev = fs.lstatSync(backup, {throwIfNoEntry:false});
        if (prev && !ordinary(prev, wireLimit)) throw new Error('Unsafe backup file.');
      });
      check();
    }
  });
  return (action === 'put' ? 'Saved ' : 'Restored ') + name + ' ' + after + '\n';
}

async function receive(stream, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream.iterator({destroyOnReturn:false})) {
    size += chunk.length;
    if (size > limit) throw new Error('Message too large.');
    chunks.push(chunk);
  }
  return decode(Buffer.concat(chunks));
}

function createServer(dir = backupDir) {
  privateDir(dir);
  const server = net.createServer({allowHalfOpen:true}, async socket => {
    socket.on('error', () => socket.destroy());
    socket.setTimeout(10000, () => socket.destroy());
    try {
      const req = JSON.parse(await receive(socket, wireLimit));
      socket.end(JSON.stringify({result:command(req, dir)}));
    } catch (err) {
      // JSON parser diagnostics could include contents of a private snapshot.
      if (!socket.destroyed) socket.end(JSON.stringify({error:err instanceof SyntaxError ? 'Invalid JSON.' : err.code || err.message}));
    }
  });
  server.maxConnections = 4;
  return server;
}

async function main(args) {
  const [action, name, expected] = args;
  if (action === '--serve' && args.length === 1 && process.getuid() === 0) {
    process.umask(0o077);
    createServer().listen(socketPath, () => fs.chmodSync(socketPath, 0o660));
    return;
  }
  if (!(action === 'list' && args.length === 1) &&
      !(args.length === 2 && allowed(name) && ['get', 'hash'].includes(action)) &&
      !(args.length === 3 && allowed(name) && ['put', 'rollback'].includes(action) && /^[0-9a-f]{64}$/.test(expected))) {
    throw new Error(usage);
  }
  const body = action === 'put' ? await receive(process.stdin, maxBytes) : undefined;
  const socket = net.connect(process.env.HA_CODEX_YAML_SOCKET || socketPath);
  socket.setTimeout(15000, () => socket.destroy(new Error('YAML service timeout.')));
  socket.end(JSON.stringify({action,name,expected,body}));
  const reply = JSON.parse(await receive(socket, wireLimit));
  if (reply.error) throw new Error(reply.error);
  process.stdout.write(reply.result);
}

module.exports = {createServer};
if (require.main === module) {
  main(process.argv.slice(2)).catch(err => {
    const unavailable = ['ENOENT', 'ECONNREFUSED', 'EACCES'].includes(err.code);
    console.error(unavailable ? 'YAML service unavailable. Check the Local Codex settings and log.' : err.message);
    process.exitCode = 1;
  });
}
