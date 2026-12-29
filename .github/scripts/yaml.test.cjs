'use strict';

const assert = require('node:assert/strict');
const {spawn, spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {once} = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {test} = require('node:test');
const cli = require.resolve('../../home_assistant_codex_app/ha-codex-yaml.cjs');
const sha = text => createHash('sha256').update(text).digest('hex');

test('YAML broker edits existing files with conflict checks and private rollback', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'codex-yaml-'));
  const config = join(root, 'config');
  const backups = join(root, 'backups');
  const socket = join(root, 'test.sock');
  fs.mkdirSync(config);
  fs.mkdirSync(backups, 0o700);
  const name = 'configuration.yaml';
  const path = join(config, name);
  const original = '\uFEFF# Stay °F\r\ndefault_config:\r\n';
  const body = original + 'homeassistant:\r\n  packages: !include_dir_named packages\r\n';
  const before = sha(original);
  const after = sha(body);
  fs.writeFileSync(path, original);
  fs.chmodSync(path, 0o640);
  let server;
  t.after(async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
    fs.rmSync(root, {recursive:true, force:true});
  });
  function run(args, input = '', success = true) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd:root, encoding:'utf8', input, timeout:5000, maxBuffer:2 * 1024 * 1024,
      env:{...process.env, HA_CODEX_YAML_SOCKET:socket},
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.equal(result.status === 0, success, args.join(' ') + ' ' + result.stderr);
    return result.stdout;
  }
  // Connect directly to test the server's checks independently of the CLI.
  async function request(req) {
    const client = net.connect(socket);
    client.end(JSON.stringify(req));
    let reply = '';
    for await (const data of client) reply += data;
    return JSON.parse(reply);
  }
  run(['put', name, before], body, false);
  assert.equal(fs.readFileSync(path, 'utf8'), original);
  server = spawn(process.execPath, ['-e',
    'require(process.argv[1]).createServer(process.argv[2]).listen(process.argv[3], () => process.send("ready"))',
    cli, backups, socket], {cwd:config, stdio:['ignore', 'ignore', 'inherit', 'ipc']});
  assert.equal((await Promise.race([once(server, 'message'), once(server, 'exit')]))[0], 'ready');
  assert.equal(run(['get', name]), original);
  assert.equal(run(['hash', name]).trim(), before);
  run(['put', name], body, false);
  run(['put', name, after], body, false);
  for (const bad of ['', '  ', 'a\0b', Buffer.from([0xff]), 'x'.repeat(1024 * 1024 + 1)]) {
    run(['put', name, before], bad, false);
  }
  assert.deepEqual(fs.readdirSync(backups), []);
  assert.equal(run(['put', name, before], body), 'Saved ' + name + ' ' + after + '\n');
  assert.equal(fs.readFileSync(path, 'utf8'), body);
  assert.equal(fs.statSync(path).mode & 0o777, 0o640);
  assert.deepEqual(fs.readdirSync(config), [name]);
  const snapshot = join(backups, name + '.bak');
  assert.equal(fs.statSync(snapshot).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(snapshot)).body, original);
  run(['put', name, before], 'stale', false);
  run(['rollback', name, before], '', false);
  run(['put', name, after], body); // No-op must keep the previous snapshot.
  fs.writeFileSync(path, 'external');
  run(['rollback', name, after], '', false);
  run(['rollback', name, sha('external')], '', false);
  assert.equal(fs.readFileSync(path, 'utf8'), 'external');
  fs.writeFileSync(path, body);
  run(['rollback', name, after]);
  assert.equal(run(['get', name]), original);
  run(['rollback', name, before], '', false);

  const other = join(root, 'other.yaml');
  fs.writeFileSync(other, original);
  fs.writeFileSync(join(config, 'secrets.yaml'), original);
  fs.writeFileSync(join(config, 'SECRETS.yaml'), original);
  fs.writeFileSync(join(config, '.hidden.yaml'), original);
  fs.symlinkSync(other, join(config, 'symlink.yaml'));
  fs.linkSync(other, join(config, 'alias.yaml'));
  fs.mkdirSync(join(config, 'folder.yaml'));
  assert.equal(run(['list']), name + '\n');
  for (const bad of [null, '../other.yaml', '.hidden.yaml', 'secrets.yaml', 'SECRETS.yaml', 'new.yaml',
                     other, 'symlink.yaml', 'alias.yaml', 'folder.yaml', ['secrets.yaml'], 'invalid.yaml\0']) {
    for (const action of ['get', 'hash', 'put', 'rollback']) {
      const reply = await request({action, name:bad, expected:before, body});
      assert.ok(reply.error, JSON.stringify({bad, action}));
    }
  }
  assert.ok((await request({action:'put', name, body})).error);
  assert.ok((await request({action:'remove', name})).error);
  assert.ok((await request({action:'put', name, body:'\0', expected:before})).error);
  assert.ok((await request({action:'put', name, body:'\ud800', expected:before})).error);
  const empty = 'automations.yaml';
  fs.writeFileSync(join(config, empty), '');
  assert.match((await request({action:'put', name:empty, body:'[]\n', expected:sha('')})).result, /^Saved/);
  assert.match((await request({action:'rollback', name:empty, expected:sha('[]\n')})).result, /^Restored/);
  assert.equal(fs.readFileSync(join(config, empty), 'utf8'), '');
  assert.equal(fs.readFileSync(other, 'utf8'), original);
  fs.unlinkSync(snapshot);
  fs.symlinkSync(other, snapshot);
  run(['put', name, before], body, false);
  assert.equal(fs.readFileSync(other, 'utf8'), original);
  fs.unlinkSync(snapshot);
  fs.chmodSync(backups, 0o755);
  run(['put', name, before], body, false);
  const renamed = backups + '-renamed';
  fs.renameSync(backups, renamed);
  fs.symlinkSync(renamed, backups);
  run(['put', name, before], body, false);
  assert.equal(fs.readFileSync(path, 'utf8'), original);
  assert.deepEqual(fs.readdirSync(config).filter(file => file.endsWith('.tmp')), []);
});
