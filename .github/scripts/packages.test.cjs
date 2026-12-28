'use strict';

const assert = require('node:assert/strict');
const {spawn, spawnSync} = require('node:child_process');
const {once} = require('node:events');
const fs = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {test} = require('node:test');
const cli = require.resolve('../../home_assistant_codex_app/ha-codex-packages.cjs');

test('package client and broker confine changes to individual YAML files', async (t) => {
  const root = fs.mkdtempSync(join(tmpdir(), 'codex-pkg-'));
  const dir = join(root, 'packages');
  const socket = join(root, 'test.sock');
  fs.mkdirSync(dir);
  let server;
  t.after(async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
    fs.rmSync(root, {recursive: true, force: true});
  });

  function run(args, input = '', success = true) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: root, encoding: 'utf8', input, timeout: 5000,
      env: {...process.env, HA_CODEX_PACKAGE_SOCKET: socket},
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.equal(result.status === 0, success, args.join(' ') + ' ' + result.stderr);
    return result.stdout;
  }

  const body = '# Test °F\ninput_boolean:\n  test_switch:\n';
  run(['put', 'winter'], body, false); // No broker when the option is off.
  assert.deepEqual(fs.readdirSync(dir), []);
  server = spawn(process.execPath, ['-e',
    'require(process.argv[1]).createServer().listen(process.argv[2], () => process.send("ready"))',
    cli, socket], {cwd: dir, stdio: ['ignore', 'ignore', 'inherit', 'ipc']});
  const ready = await Promise.race([once(server, 'message'), once(server, 'exit')]);
  assert.equal(ready[0], 'ready');

  run(['put', 'winter'], body);
  assert.equal(fs.readFileSync(join(dir, 'winter.yaml'), 'utf8'), body);
  assert.equal(run(['get', 'winter']), body);
  assert.equal(run(['list']).trim(), 'winter');
  const boundary = 'é'.repeat(256 * 1024);
  run(['put', 'winter'], boundary);
  assert.equal(run(['get', 'winter']), boundary);
  const updated = body + '    name: Winter';
  run(['put', 'winter'], updated);
  for (const invalid of ['', '  ', 'a\0b', Buffer.from([0xff]), boundary + 'x']) {
    run(['put', 'winter'], invalid, false);
  }
  assert.equal(run(['get', 'winter']), updated);
  assert.deepEqual(fs.readdirSync(dir), ['winter.yaml']);
  run(['remove', 'winter']);
  assert.deepEqual(fs.readdirSync(dir), []);

  const outside = join(root, 'other.yaml');
  fs.writeFileSync(outside, 'unchanged');
  fs.symlinkSync(outside, join(dir, 'linked.yaml'));
  fs.linkSync(outside, join(dir, 'alias.yaml'));
  fs.mkdirSync(join(dir, 'folder.yaml'));
  for (const name of ['../other', 'linked', 'alias', 'folder']) {
    run(['get', name], '', false);
    run(['put', name], body, false);
    run(['remove', name], '', false);
  }
  for (const name of ['Winter', 'winter.yaml', 'a'.repeat(64)]) {
    run(['put', name], body, false);
  }
  assert.equal(fs.readFileSync(outside, 'utf8'), 'unchanged');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['alias.yaml', 'folder.yaml', 'linked.yaml']);
});
