'use strict';

const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const {once} = require('node:events');
const fs = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {test} = require('node:test');
const cli = require.resolve('../../home_assistant_codex_app/ha-codex-core.cjs');
const {createServer} = require(cli);
const token = 'fake-private-token';
const base = 'http://supervisor/core/api/';
const valid = {result:'valid', errors:null, warnings:null};

async function fixture(t, services = false) {
  const root = fs.mkdtempSync(join(tmpdir(), 'codex-core-'));
  const socket = join(root, 'service.sock');
  const calls = [];
  const responses = [];
  const server = createServer(token, services, async (url, options) => {
    calls.push({url, ...options});
    const result = responses.shift();
    if (result instanceof Error) throw result;
    return result instanceof Response ? result : Response.json(result);
  });
  t.after(() => {
    server.close();
    fs.rmSync(root, {recursive:true, force:true});
  });
  server.listen(socket);
  await once(server, 'listening');

  async function run(args, input = '', success = true) {
    const {error, stdout, stderr} = await new Promise(resolve => {
      const child = execFile(process.execPath, [cli, ...args], {
        env:{HA_CODEX_CORE_SOCKET:socket}, timeout:8000, maxBuffer:8 * 1024 * 1024,
      }, (error, stdout, stderr) => resolve({error,stdout,stderr}));
      child.stdin.end(input);
    });
    assert.equal(error?.code ?? 0, success ? 0 : 1, args.join(' ') + ': ' + stderr);
    assert.ok(!stdout.includes(token) && !stderr.includes(token));
    return stdout ? JSON.parse(stdout) : stderr;
  }
  return {run, calls, responses};
}

test('status is local, state list is compact, get hides sensitive attributes', async t => {
  const {run,calls,responses} = await fixture(t);
  assert.deepEqual(await run(['status']), {ready:true,services:false});
  const sensor = {entity_id:'sensor.load', state:'13', attributes:{
    friendly_name:'Power', unit_of_measurement:'W', access_token:'opaque', entity_picture:'/signed',
  }};
  responses.push([sensor, {entity_id:'switch.test',state:'on'}], sensor,
    [{domain:'switch',services:{turn_off:{},turn_on:{}}}]);
  assert.deepEqual(await run(['list','sensor']), [{
    entity_id:'sensor.load',state:'13',friendly_name:'Power',unit_of_measurement:'W',
  }]);
  assert.deepEqual((await run(['get','sensor.load'])).attributes, {
    friendly_name:'Power', unit_of_measurement:'W',
  });
  assert.deepEqual(await run(['services']), ['switch.turn_off','switch.turn_on']);
  assert.deepEqual(calls.map(c => c.url), ['states','states/sensor.load','services'].map(r => base+r));
  for (const call of calls) {
    assert.equal(call.method, 'GET');
    assert.equal(call.headers.Authorization, 'Bearer ' + token);
    assert.equal(call.redirect, 'error');
    assert.ok(call.signal instanceof AbortSignal);
    assert.equal(call.body, undefined);
  }
  responses.push(Array.from({length:18000}, (_,i) => ({...sensor,entity_id:'sensor.power_' + i})));
  assert.equal((await run(['list'])).length, 18000);
});

test('restart always validates, stops on errors and requires warning acknowledgement', async t => {
  const {run,calls,responses} = await fixture(t);
  const invalid = {result:'invalid', errors:'bad config', warnings:null};
  const warning = {...valid,warnings:'Package not loaded'};
  responses.push(invalid, warning);
  assert.deepEqual(await run(['check'], '', false), invalid);
  assert.deepEqual(await run(['check']), warning);
  for (const report of [invalid, {...valid,errors:'bad'}, null, {}, {result:'valid'}, {...valid,warnings:[]}]) {
    responses.push(report);
    await run(['restart','--allow-warnings'], '', false);
  }
  responses.push(warning);
  assert.match(await run(['restart'], '', false), /blocked/);
  assert.ok(calls.every(c => c.url === base+'config/core/check_config' && c.method === 'POST' && c.body === '{}'));
  responses.push(valid, [], warning, []);
  assert.deepEqual(await run(['restart']), {restart_requested:true});
  assert.deepEqual(await run(['restart','--allow-warnings']), {restart_requested:true});
  assert.deepEqual(calls.slice(-4).map(c => c.url), [
    'config/core/check_config', 'services/homeassistant/restart',
    'config/core/check_config', 'services/homeassistant/restart',
  ].map(r => base+r));
});

test('service calls require broker opt-in, validate names and never take a caller URL', async t => {
  const isolated = await fixture(t);
  assert.match(await isolated.run(['call','switch.turn_on'], '{}', false), /disabled/);
  assert.equal(isolated.calls.length, 0);
  const {run,calls,responses} = await fixture(t,true);
  assert.deepEqual(await run(['status']), {ready:true,services:true});
  for (const args of [
    ['call','homeassistant.restart'], ['call','homeassistant.restart','--return-response'],
    ['call','x/y.turn_on'], ['get','../config'], ['get','http://example.invalid'],
    ['get','sensor.load?x=1'], ['list','../api'], ['services','--services'], ['template'],
  ]) await run(args, '{}', false);
  for (const input of ['[]','null','bad json','']) await run(['call','switch.turn_on'],input,false);
  assert.equal(calls.length,0);
  responses.push([], {service_response:{value:4}});
  const data = '{"entity_id":"switch.test"}';
  assert.deepEqual(await run(['call','switch.turn_on'], data), []);
  assert.deepEqual(await run(['call','test.read','--return-response'], '{}'), {service_response:{value:4}});
  assert.equal(calls[0].url, base+'services/switch/turn_on');
  assert.equal(calls[0].method,'POST');
  assert.equal(calls[0].body,data);
  assert.equal(calls[1].url, base+'services/test/read?return_response');
});

test('credential handling fails closed on redirects, network errors and malformed responses', async t => {
  assert.throws(() => createServer(''));
  assert.throws(() => createServer('test\nmalformed'));
  const {run,calls,responses} = await fixture(t);
  responses.push(
    new Response(token,{status:302,headers:{Location:'http://example.invalid'}}),
    new Response(token,{status:403}), new Error(token), new Response(token), {state:token}
  );
  while (responses.length) await run(['get','sensor.test'], '', false);
  assert.equal(calls.length,5);
});
