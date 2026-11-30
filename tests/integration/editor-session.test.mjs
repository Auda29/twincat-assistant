import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { startNativeChat } from '../../src/native-chat.mjs';
import { startEditorSession, registerEditorSession } from '../../src/editor-session-broker.mjs';

test('pinned Core switches ephemeral Analysis, Editor and Debug catalogs in one location without persisting credentials', {
  skip: process.platform !== 'win32', timeout: 100000,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'tc-editor-core-'));
  const state = join(root, 'state'), workspace = join(state, 'workspace');
  const password = randomBytes(32).toString('hex');
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const controller = new AbortController();
  let runtime, broker, remove;
  try {
    await new Promise((resolve, reject) => {
      runtime = startNativeChat({ state, port, password }, controller.signal, resolve, { runtime: process.env.TC_EDITOR_RUNTIME ?? 'source' });
      runtime.catch(reject);
    });
    const before = await readFile(join(state, 'config', 'opencode.json'), 'utf8');
    // The Analysis-only project overlay must retain the other managed agents.
    const globalConfig = JSON.parse(before);
    await writeFile(join(workspace, 'opencode.json'), JSON.stringify({ agents: {
      'twincat-readonly': globalConfig.agents['twincat-readonly'],
    } }));
    const hostSecret = randomBytes(32).toString('hex');
    const start = profile => startEditorSession({ node: process.execPath, entrypoint: resolve('tests/fixtures/editor-engineering-child.mjs'),
      profile, workspace, sessionId: 'ses_core_fixture', bootstrap: { kind: 'twincat-assistant-engineering-bootstrap', protocolVersion: 1,
        sessionId: '12345678-1234-1234-1234-123456789abc', capability: hostSecret,
        pipeName: '\\\\.\\pipe\\twincat-assistant-engineering-' + 'b'.repeat(64),
        expected: { idePid: 1234, ideStartedUtc: '2026-11-12T10:00:00Z', solutionFile: 'C:\\fixture\\Fixture.sln',
          projectFile: 'C:\\fixture\\PLC\\PLC.plcproj', contextEpoch: 'fixture' } } });
    const login = await fetch(origin + '/auth/session', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ password }) });
    const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    const headers = { cookie, 'x-opencode-directory': encodeURIComponent(workspace), 'x-opencode-directory-encoding': 'uri' };
    let agents = [], editor, analysis, debug;
    const agentsDeadline = Date.now() + 20000;
    while (Date.now() < agentsDeadline) {
      agents = (await (await fetch(origin + '/api/agent', { headers })).json()).data;
      editor = agents.find(agent => (agent.id ?? agent.name) === 'twincat-editor');
      analysis = agents.find(agent => (agent.id ?? agent.name) === 'twincat-readonly');
      debug = agents.find(agent => (agent.id ?? agent.name) === 'twincat-debug');
      if (editor && analysis && debug) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(editor && analysis && debug, 'Core must load all managed profiles: ' + agents.map(agent => agent.id ?? agent.name).join(','));
    const effect = (agent, action) => agent.permissions.findLast(rule => rule.action === '*' || rule.action === action)?.effect;
    assert.equal(effect(editor, 'engineering_editor_plc_build_project'), 'allow');
    assert.equal(effect(editor, 'engineering_editor_plc_source_apply'), 'allow');
    assert.equal(effect(editor, 'engineering_debug_plc_wait_until'), 'deny');
    assert.equal(effect(debug, 'engineering_debug_plc_build_project'), 'allow');
    assert.equal(effect(debug, 'engineering_editor_plc_source_apply'), 'deny');
    assert.equal(effect(debug, 'engineering_debug_plc_wait_until'), 'allow');
    assert.equal(effect(analysis, 'engineering_analysis_tc_ide_error_list'), 'allow');
    assert.equal(effect(editor, 'engineering_analysis_tc_ide_error_list'), 'deny');
    assert.equal(effect(debug, 'engineering_analysis_tc_ide_error_list'), 'deny');
    assert.equal(effect(analysis, 'engineering_editor_plc_source_apply'), 'deny');
    assert.equal(effect(analysis, 'engineering_debug_plc_read'), 'deny');
    assert.equal(effect(analysis, 'engineering_editor_plc_build_project'), 'deny');
    assert.equal(effect(editor, 'bash'), 'deny');
    const dynamic = entry => ['editor', 'engineering_analysis', 'engineering_editor', 'engineering_debug'].includes(entry.name);
    for (const profile of ['analysis', 'editor', 'debug', 'analysis']) {
      broker = await start(profile);
      const secret = broker.configuration().headers.Authorization;
      remove = await registerEditorSession({ origin, password, workspace, broker }, controller.signal);
      let body;
      const deadline = Date.now() + 10000;
      do {
        const response = await fetch(origin + '/api/mcp', { headers });
        assert.equal(response.status, 200);
        body = await response.json();
        if (body.data.some(entry => entry.name === 'engineering_' + profile && entry.status.status === 'connected')) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      } while (Date.now() < deadline);
      assert.ok(!JSON.stringify(body).includes(secret));
      const servers = body.data.filter(dynamic);
      assert.deepEqual(servers.map(entry => entry.name), ['engineering_' + profile]);
      assert.equal(servers[0].status.status, 'connected');
      const config = await (await fetch(origin + '/api/config', { headers })).text();
      assert.ok(!config.includes(secret));
      assert.ok(!config.includes(hostSecret));
      const foreign = await (await fetch(origin + '/api/mcp', { headers: { cookie,
        'x-opencode-directory': encodeURIComponent(join(state, 'home', '.config', 'openchamber', 'chats')), 'x-opencode-directory-encoding': 'uri' } })).json();
      assert.ok(!foreign.data.some(dynamic));
      await remove(); remove = null;
      const after = await (await fetch(origin + '/api/mcp', { headers })).json();
      assert.ok(!after.data.some(dynamic));
    }
    assert.equal(await readFile(join(state, 'config', 'opencode.json'), 'utf8'), before);
  } finally {
    await remove?.().catch(() => {});
    await broker?.close();
    controller.abort(); await runtime?.catch(() => {});
    // The fixture root is the exact newly-created temporary directory.
    await rm(root, { recursive: true, force: true });
  }
});
