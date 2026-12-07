import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { transform } from 'esbuild';
import { z } from 'zod';
import { applySourceOverlay } from '../scripts/source-overlay.mjs';

async function makeBridge() {
  const source = await readFile(new URL('../upstream/overlays/openchamber/twincat.ts', import.meta.url), 'utf8');
  const stripped = source.replace(/^import .*;\r?\n/gm, '');
  const prelude = `
    const stub = new Proxy(function () { return stub }, { get() { return stub }, apply() { return stub } });
    const React = {
      createElement: (type, props, ...children) => ({ type, props, children }),
      useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
    };
    const z = globalThis.__z;
    const DropdownMenu = 'menu', DropdownMenuContent = 'popup', DropdownMenuLabel = 'label',
      DropdownMenuRadioGroup = 'radio-group', DropdownMenuRadioItem = 'radio-item', DropdownMenuTrigger = 'trigger', Icon = 'icon';
    const useSessionUIStore = globalThis.__sessionStore;
    const useUIStore = stub, useConfigStore = stub, useInputStore = globalThis.__inputStore;
    const locale = { dictionary: {
      'chat.twincat.profile.label': 'Profil',
      'chat.twincat.profile.analysis': 'Analyse',
      'chat.twincat.profile.switching': 'Profilwechsel …',
      'chat.twincat.profile.projectRequired': 'Open the project chat',
    } };
    const useI18nStore = Object.assign(select => select(locale), { getState: () => locale });
    const opencodeClient = stub, buildExportFilename = stub, formatSessionAsMarkdown = stub;
    const setTwinCatSendPolicy = policy => { globalThis.__sendPolicy = policy; };
    const getChatDraftIdentityKey = stub, useGlobalSessionsStore = stub, resolveGlobalSessionDirectory = stub;
    const archiveSession = stub, unarchiveSession = stub, updateSessionTitle = stub, registerSessionDirectory = stub;
    const collectSessionTitleTurns = stub, generateSessionTitle = stub, generateAndSaveSessionTitle = stub;
    const runSessionTitleGeneration = stub, getRuntimeKey = stub, normalizePath = value => value;
  `;
  const compiled = await transform(prelude + stripped, { loader: 'ts', format: 'cjs', target: 'es2022' });
  let state = { currentSessionId: 'a', currentSessionDirectory: 'C:/project' };
  const subscribers = new Set();
  const store = { getState: () => state, subscribe: fn => { subscribers.add(fn); return () => subscribers.delete(fn); } };
  const timers = new Map();
  let timerId = 0;
  const attachments = [];
  let acceptAttachments = true;
  const __inputStore = { getState: () => ({ async addAttachedFile(file) {
    if (!acceptAttachments) return false;
    attachments.push(file);
    return true;
  } }) };
  const sandbox = { module: { exports: {} }, exports: {}, __sessionStore: store, __inputStore, __z: z, File, atob, btoa,
    setTimeout(callback, delay) { timers.set(++timerId, { callback, delay }); return timerId; },
    clearTimeout(id) { timers.delete(id); } };
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(compiled.code, sandbox);
  return { api: sandbox.module.exports, sendPolicy: () => sandbox.__sendPolicy,
    attachments, refuseAttachments() { acceptAttachments = false; },
    select(next) { state = next; for (const fn of subscribers) fn(state); },
    expire() { for (const { callback, delay } of [...timers.values()]) { assert.equal(delay, 120_000); callback(); } } };
}

test('the file attachment bridge validates requests and uses the selected chat composer', async () => {
  const { api, select, attachments, refuseAttachments } = await makeBridge();
  const { twinCatSource } = api;
  const request = { filename: 'plan.png', mimeType: 'image/png', base64: 'iVBORw0KGgo=' };
  assert.equal(await twinCatSource.attachFile('a', request), false);
  twinCatSource.activate();
  assert.equal(await twinCatSource.attachFile('b', request), false);
  for (const invalid of [
    { filename: '../plan.png' }, { filename: 'other\\plan.png' }, { filename: 'plan.png\n' },
    { filename: 'a'.repeat(256) }, { mimeType: 'image/svg+xml' }, { base64: 'Zg!!' }, { base64: 'Zh==' },
    { base64: 'A'.repeat(6 * 1024 * 1024 + 4) }, { extra: 'unexpected' },
  ]) assert.equal(await twinCatSource.attachFile('a', { ...request, ...invalid }), false);
  assert.equal(attachments.length, 0);
  assert.equal(await twinCatSource.attachFile('a', request), true);
  const [file] = attachments;
  assert.deepEqual([file.name, file.type, Buffer.from(await file.arrayBuffer()).toString('base64')],
    [request.filename, request.mimeType, request.base64]);
  refuseAttachments();
  assert.equal(await twinCatSource.attachFile('a', request), false);
  select({ currentSessionId: 'b', currentSessionDirectory: 'C:/project' });
  assert.equal(await twinCatSource.attachFile('a', request), false);
  assert.equal(attachments.length, 1);
});

const agents = [{ name: 'twincat-readonly' }, { name: 'twincat-editor' }, { name: 'other' }];
const names = values => Array.from(values, x => x.name);
const context = { project: 'project-key', object: 'A', treePath: 'A', sourceKind: 'live', member: null };
function approve(api, profile = 'twincat-editor') {
  api.requestTwinCatProfile(profile);
  const request = api.twinCatSource.peekProfileRequest('a');
  assert.ok(request);
  assert.equal(api.twinCatSource.setEditorProfile({ sessionId: 'a', enabled: true, profile, requestId: request.id }), true);
  assert.equal(api.twinCatSource.ackProfileRequest('a', request.id), true);
}

test('active-object metadata exposes only the scoped identity and observed change state', async () => {
  const { api, sendPolicy } = await makeBridge();
  api.twinCatSource.activate();
  api.publishTwinCatView('a', 'C:/project', true);
  for (const changes of ['saved', 'unsaved', 'unknown', undefined]) {
    api.twinCatSource.setContext('a', { ...context, changes }, 'exact-project');
    const [header] = api.twinCatContextTexts('a');
    assert.match(header, /^TwinCAT IDE context, metadata only/);
    assert.match(header, /\nActive object: A\n/);
    assert.ok(header.includes('\nChanges: ' + (changes ?? 'unknown') + '\n'));
    assert.match(header, /does not verify the unsaved editor buffer/);
  }
  for (const invalid of [{ changes: 'dirty' }, { changes: null }, { changes: true }, { implementation: 'secret ST' }]) {
    assert.throws(() => api.twinCatSource.setContext('a', { ...context, ...invalid }));
  }
  const policy = sendPolicy();
  for (const [session, directory] of [['general', 'C:/project'], ['a', 'C:/foreign']]) {
    const [text] = policy.contextTexts(session, policy.profileForChat(session, directory), policy.isSelectedChat(session, directory));
    assert.match(text, /^Active profile: Analysis/);
    assert.doesNotMatch(text, /metadata only|PLC project:|Active object:|Changes:/);
  }
  api.twinCatSource.setContext('a', null);
  assert.doesNotMatch(api.twinCatContextTexts('a')[0], /metadata only|Changes:/);
});

test('Editor requires native enable on the exact committed chat and revokes on identity changes', async () => {
  const { api, select } = await makeBridge();
  assert.deepEqual(names(api.twinCatSelectableAgents(agents)), names(agents));
  api.twinCatSource.activate();
  assert.equal(api.twinCatActiveProfile(), 'twincat-readonly');
  assert.equal(api.twinCatSource.setEditorProfile({ sessionId: 'a', enabled: true }), false);
  api.publishTwinCatView('a', 'C:/project', true);
  api.twinCatSource.setContext('a', context);
  assert.equal(api.twinCatSource.setEditorProfile({ sessionId: 'other', enabled: true }), false);
  approve(api);
  assert.equal(api.twinCatActiveProfile(), 'twincat-editor');
  assert.deepEqual(names(api.twinCatSelectableAgents(agents)), ['twincat-editor']);
  api.twinCatSource.setContext('a', { ...context, object: 'B', treePath: 'B', reference: 'new-revision' });
  assert.equal(api.twinCatActiveProfile(), 'twincat-editor');
  select({ currentSessionId: 'b', currentSessionDirectory: 'C:/project' });
  assert.equal(api.twinCatActiveProfile(), 'twincat-readonly');
  select({ currentSessionId: 'a', currentSessionDirectory: 'C:/project' });
  assert.equal(api.twinCatActiveProfile(), 'twincat-readonly');
  assert.deepEqual(names(api.twinCatSelectableAgents(agents)), ['twincat-readonly']);
});

test('view readiness masks Editor temporarily; closing the view revokes the grant', async () => {
  const { api } = await makeBridge();
  api.twinCatSource.activate();
  api.publishTwinCatView('a', 'C:/project', true);
  api.twinCatSource.setContext('a', context);
  approve(api);
  api.publishTwinCatView('a', 'C:/project', false);
  assert.equal(api.twinCatActiveProfile(), 'twincat-readonly');
  api.publishTwinCatView('a', 'C:/project', true);
  assert.equal(api.twinCatActiveProfile(), 'twincat-editor');
  const unpublish = api.publishTwinCatView('a', 'C:/project', true);
  unpublish();
  api.publishTwinCatView('a', 'C:/project', true);
  assert.equal(api.twinCatActiveProfile(), 'twincat-readonly');
  approve(api);
  api.twinCatSource.setContext('a', null, context.project);
  assert.equal(api.twinCatActiveProfile(), 'twincat-readonly');
  api.twinCatSource.setContext('a', context);
  assert.equal(api.twinCatActiveProfile(), 'twincat-editor');
  api.twinCatSource.setContext('a', { ...context, project: 'other-project' });
  assert.equal(api.twinCatActiveProfile(), 'twincat-readonly');
  api.twinCatSource.setContext('a', context);
  assert.equal(api.twinCatActiveProfile(), 'twincat-readonly');
  approve(api);
  api.twinCatSource.setEditorProfile({ sessionId: 'a', enabled: false });
  assert.equal(api.twinCatActiveProfile(), 'twincat-readonly');
});

test('malformed native profile requests refuse and revoke an existing grant', async () => {
  const { api } = await makeBridge();
  api.twinCatSource.activate();
  api.publishTwinCatView('a', 'C:/project', true);
  api.twinCatSource.setContext('a', context);
  for (const malformed of [null, {}, { sessionId: 7, enabled: true }, { sessionId: 'a', enabled: 'true' },
    { sessionId: 'a', enabled: true, extra: 'ignored?' }, { sessionId: 'x'.repeat(257), enabled: true }]) {
    approve(api);
    assert.equal(api.twinCatSource.setEditorProfile(malformed), false);
    assert.equal(api.twinCatActiveProfile(), 'twincat-readonly');
  }
});

test('requests survive repeated peeks and only the exact latest acknowledgement clears pending', async () => {
  const { api, select } = await makeBridge();
  api.twinCatSource.activate();
  api.publishTwinCatView('a', 'C:/project', true);
  api.twinCatSource.setContext('a', context);
  api.requestTwinCatProfile('twincat-editor');
  const first = api.twinCatSource.peekProfileRequest('a');
  assert.equal(first.profile, 'twincat-editor');
  assert.equal(api.twinCatSource.peekProfileRequest('a').id, first.id);
  assert.equal(api.twinCatSource.peekProfileRequest('b'), null);
  assert.throws(api.requireTwinCatProfileSettled, { message: /Profilwechsel/, code: 'twincat_profile_switch_pending' });
  api.publishTwinCatView('a', 'C:/project', false);
  api.twinCatSource.setContext('a', null, context.project);
  assert.equal(api.twinCatSource.peekProfileRequest('a'), null);
  assert.equal(api.twinCatProfilePending(), true);
  api.publishTwinCatView('a', 'C:/project', true);
  api.twinCatSource.setContext('a', { ...context, object: 'B' });
  assert.equal(api.twinCatSource.peekProfileRequest('a').id, first.id);

  api.requestTwinCatProfile('twincat-debug');
  const second = api.twinCatSource.peekProfileRequest('a');
  assert.ok(second.id > first.id);
  assert.equal(api.twinCatSource.setEditorProfile({ sessionId: 'a', enabled: true, requestId: first.id }), false);
  assert.equal(api.twinCatSource.ackProfileRequest('a', first.id), false);
  assert.equal(api.twinCatSource.ackProfileRequest('b', second.id), false);
  assert.equal(api.twinCatSource.ackProfileRequest('a', second.id), true);
  assert.doesNotThrow(api.requireTwinCatProfileSettled);

  const cleanup = api.publishTwinCatView('a', 'C:/project', true);
  api.requestTwinCatProfile('twincat-editor');
  const closed = api.twinCatSource.peekProfileRequest('a');
  cleanup();
  api.publishTwinCatView('a', 'C:/project', true);
  assert.equal(api.twinCatProfilePending(), false);
  assert.equal(api.twinCatSource.peekProfileRequest('a'), null);
  assert.equal(api.twinCatSource.setEditorProfile({ sessionId: 'a', enabled: true, requestId: closed.id }), false);

  api.requestTwinCatProfile('twincat-editor');
  select({ currentSessionId: 'b', currentSessionDirectory: 'C:/project' });
  select({ currentSessionId: 'a', currentSessionDirectory: 'C:/project' });
  assert.equal(api.twinCatSource.peekProfileRequest('a'), null);
  api.requestTwinCatProfile('twincat-debug');
  select({ currentSessionId: 'a', currentSessionDirectory: 'C:/different' });
  select({ currentSessionId: 'a', currentSessionDirectory: 'C:/project' });
  assert.equal(api.twinCatSource.peekProfileRequest('a'), null);
});

test('profile context tracks Analysis, Editor and Debug within one conversation', async () => {
  const { api, expire, sendPolicy } = await makeBridge();
  assert.equal(sendPolicy(), undefined);
  api.twinCatSource.activate();
  api.publishTwinCatView('a', 'C:/project', true);
  api.twinCatSource.setContext('a', context, 'exact-project');
  assert.match(api.twinCatContextTexts('a')[0], /Active profile: Analysis \(twincat-readonly\)/);
  approve(api);
  assert.match(api.twinCatContextTexts('a')[0], /Active profile: Editor \(twincat-editor\)/);
  approve(api, 'twincat-debug');
  assert.match(api.twinCatContextTexts('a')[0], /Active profile: Debug \(twincat-debug\)/);
  assert.equal(sendPolicy().profileForChat('a', 'C:/project'), 'twincat-debug');
  assert.equal(sendPolicy().profileForChat('a', 'C:/other'), 'twincat-readonly');
  assert.equal(sendPolicy().profileForChat('general', 'C:/project'), 'twincat-readonly');
  assert.match(api.twinCatContextTexts('a')[0], /Earlier messages.*Current tool permissions follow the active profile/);
  assert.match(api.twinCatContextTexts('a')[0], /metadata only.*[\s\S]+contains no source code and does not verify the unsaved editor buffer/);
  assert.match(api.twinCatContextTexts('general')[0], /Active profile: Analysis/);
  api.requestTwinCatProfile('twincat-readonly');
  assert.equal(api.twinCatActiveProfile(), 'twincat-readonly');
  expire();
  assert.equal(api.twinCatSource.peekProfileRequest('a'), null);
  assert.doesNotThrow(api.requireTwinCatProfileSettled);
  approve(api, 'twincat-debug');
  api.twinCatSource.setContext('a', context, 'another-project-with-the-same-name');
  assert.equal(api.twinCatActiveProfile(), 'twincat-readonly');
  api.requestTwinCatProfile('twincat-editor');
  api.twinCatSource.setContext('a', null);
  assert.equal(api.twinCatProfilePending(), false);
});

test('the shared profile menu marks only the approved profile and explains disabled choices', async () => {
  const { api } = await makeBridge();
  api.twinCatSource.activate();
  let [trigger, popup] = api.TwinCatProfilePicker().children;
  let [, group, hint] = popup.children;
  assert.equal(trigger.type, 'trigger');
  assert.equal(popup.props.side, 'top');
  assert.equal(hint.children[0], 'Open the project chat');
  assert.deepEqual(Array.from(group.children[0], item => item.props.disabled), [false, true, true]);

  api.publishTwinCatView('a', 'C:/project', true);
  api.twinCatSource.setContext('a', context);
  [, popup] = api.TwinCatProfilePicker().children;
  group = popup.children[1];
  group.props.onValueChange('twincat-debug');
  assert.equal(api.twinCatSource.peekProfileRequest('a').profile, 'twincat-debug');
  assert.equal(api.TwinCatProfilePicker().children[1].children[1].props.value, 'twincat-readonly');
  approve(api, 'twincat-debug');
  assert.equal(api.TwinCatProfilePicker().children[1].children[1].props.value, 'twincat-debug');
});

test('overlay routes composer, controls, live submission and mobile display through the active profile', async () => {
  const changes = JSON.parse(await readFile(new URL('../upstream/overlays/openchamber/changes.json', import.meta.url), 'utf8'));
  const output = file => changes.find(x => x.file === file).changes.map(pair => pair[1]).join('\n');
  const input = output('packages/ui/src/components/chat/ChatInput.tsx');
  const controls = output('packages/ui/src/components/chat/ModelControls.tsx');
  const mobile = output('packages/ui/src/components/chat/MobileAgentButton.tsx');
  const dispatch = output('packages/ui/src/sync/session-ui-store.ts');
  const client = output('packages/ui/src/lib/opencode/client.ts');
  const review = output('packages/ui/src/lib/reviewFlow.ts');
  const queue = output('packages/ui/src/hooks/useQueuedMessageAutoSend.ts');
  assert.match(input, /currentAgentName = isTwinCatEmbedded\(\) \? twinCatProfile/);
  assert.match(controls, /if \(isTwinCatEmbedded\(\)\) return twinCatActiveProfile\(\)/);
  assert.match(controls, /agentName !== TWINCAT_ANALYSIS_PROFILE && agentName !== twinCatActiveProfile\(\)/);
  assert.match(mobile, /const twinCatProfile = React\.useSyncExternalStore/);
  assert.match(mobile, /twinCatEmbedded \? twinCatProfile/);
  assert.match(controls, /agent.name === TWINCAT_DEBUG_PROFILE \? 'Debug'/);
  assert.match(mobile, /twinCatProfile === TWINCAT_DEBUG_PROFILE \? 'Debug'/);
  assert.match(input, /if \(twinCatProfilePending\(\)\) return/);
  assert.match(input, /const handleQueueMessage = .*\n +if \(twinCatProfilePending\(\)\) return/);
  assert.match(input, /agent: isTwinCatEmbedded\(\) \? undefined : currentAgentName/);
  assert.match(queue, /twinCatProfilePending\(\) \|\| !isSelectedTwinCatChat\(sessionId, target.directory\)/);
  assert.match(dispatch, /selection.agent = sameChat \? twinCatActiveProfile\(\)/);
  assert.match(dispatch, /beforeOptimisticInsert: refreshTwinCatSelection/);
  assert.match(dispatch, /refreshTwinCatSelection\(\)[\s\S]*const commandContext/);
  assert.match(dispatch, /validateProfile,[\s\S]*text: params.content/);
  assert.match(client, /const prompt = \([\s\S]*?\) => \{\n +validate\(\)\n +return call\("session.prompt"/);
  assert.match(client, /policy\?\.requireSettled\(\)[\s\S]*const agent = policy \? policy.profileForChat\(/);
  assert.match(client, /policy\?\.contextTexts\(params.id, agent, policy.isSelectedChat/);
  assert.match(review, /beforeOptimisticInsert:[\s\S]*sendContext.unshift\(\.\.\.policy.contextTexts/);
  assert.match(client, /validate\(\)\n +await call\("session.command"/);
});

async function loadOpenChamberOverlay(t) {
  const checkout = new URL('../local-data/upstream/openchamber/', import.meta.url);
  try {
    await readFile(new URL('.git/HEAD', checkout));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return t.skip('Prepare the locked OpenChamber sources with node scripts/build-source-runtime.mjs --prepare');
  }
  const lock = JSON.parse(await readFile(new URL('../upstream/source-lock.json', import.meta.url), 'utf8'));
  const edits = JSON.parse(await readFile(new URL('../upstream/overlays/openchamber/changes.json', import.meta.url), 'utf8'));
  return async path => {
    const file = 'packages/ui/src/' + path;
    const original = execFileSync('git', ['show', lock.openchamber.revision + ':' + file],
      { cwd: fileURLToPath(checkout), encoding: 'utf8', windowsHide: true });
    return applySourceOverlay(original, edits.find(edit => edit.file === file));
  };
}

function section(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to);
}

test('embedded profile switches keep the live model and effort over saved per-profile choices', async t => {
  const load = await loadOpenChamberOverlay(t);
  if (!load) return;
  const controls = await load('components/chat/ModelControls.tsx');
  const { code } = await transform(`
    export function render(React, {
      twinCatProfile, currentAgentName, currentSessionId, currentProviderId, currentModelId, currentVariant,
      currentVariantSelection, hasVariants, sessionSavedAgentName, agents,
      setAgent, saveAgentModelForSession, saveAgentModelVariantForSession, getAgentModelForSession,
      tryApplyModelSelection,
    }) {
      const twinCatEmbedded = true, selection = undefined, contextHydrated = true;
      ${section(controls, '    const prevAgentNameRef = React.useRef', '    const latestLoadedUserChoiceRestoreRef')}
      ${section(controls, '    React.useEffect(() => {\n        if (twinCatEmbedded) {\n            prevAgentNameRef',
        '    React.useEffect(() => {\n        if (selection) return;\n        // Missing discovery')}
    }
  `, { loader: 'ts', format: 'cjs', target: 'es2022' });
  const module = { exports: {} };
  let scheduled = 0;
  vm.runInNewContext(code, { module, exports: module.exports, AbortController, setTimeout() { scheduled++; } });
  const { render } = module.exports;
  const profiles = ['twincat-readonly', 'twincat-editor', 'twincat-debug'];
  const models = new Map(profiles.map(profile => [profile, ['old-provider', 'old-model']]));
  const variants = new Map(profiles.map(profile => [profile, 'low']));
  const ref = { current: profiles[0] };
  const effects = [];
  const React = { useRef: () => ref, useEffect: effect => { effects.push(effect); } };
  const state = {
    currentAgentName: profiles[0], currentSessionId: 'a', currentProviderId: 'provider', currentModelId: 'model',
    currentVariant: 'high', currentVariantSelection: { override: 'high' }, hasVariants: true,
    agents: profiles.map(name => ({ name })),
    saveAgentModelForSession(_id, profile, provider, model) { models.set(profile, [provider, model]); },
    saveAgentModelVariantForSession(_id, profile, _provider, _model, variant) { variants.set(profile, variant); },
    setAgent(profile, options) {
      assert.equal(ref.current, profile);
      assert.equal(options.keepModel, true);
      assert.deepEqual(models.get(profile), ['provider', 'model']);
      assert.equal(variants.get(profile), state.currentVariant ?? null);
      state.currentAgentName = profile;
    },
    getAgentModelForSession() { assert.fail('Embedded profile consulted remembered models'); },
    tryApplyModelSelection() { assert.fail('Embedded profile reapplied a remembered model'); },
  };
  for (const [twinCatProfile, currentVariant] of [[profiles[1], 'high'], [profiles[2], 'high'], [profiles[0], 'high'], [profiles[1], undefined]]) {
    state.currentVariant = currentVariant;
    state.currentVariantSelection = { override: currentVariant ?? null };
    for (let pass = 0; pass < 2; pass++) {
      render(React, { ...state, twinCatProfile, sessionSavedAgentName: state.currentAgentName });
      for (const effect of effects.splice(0)) effect();
    }
    assert.equal(state.currentAgentName, twinCatProfile);
    assert.equal(ref.current, twinCatProfile);
    assert.equal(variants.get(twinCatProfile), currentVariant ?? null);
  }
  assert.equal(scheduled, 0);
});

test('queued prompts and slash commands enforce profile selection through dispatch', { timeout: 30_000 }, async t => {
  const load = await loadOpenChamberOverlay(t);
  if (!load) return;
  const [store, queue, client] = await Promise.all([
    load('sync/session-ui-store.ts'), load('hooks/useQueuedMessageAutoSend.ts'), load('lib/opencode/client.ts'),
  ]);
  // Execute the overlay-applied hook, store action, router and client with
  // synchronous React scheduling and a fake transport at the SDK boundary.
  const { code } = await transform([
    section(store, 'export async function routeMessage(', 'type CapturedSendTarget'),
    'const { sendMessage } = {',
    section(store, '  sendMessage: async (', '  // createSession\n'),
    '}',
    section(client, 'const isSkillNotFound', 'async function call<'),
    'class TestClient {',
    section(client, '  private readonly deferredContextCancellations', '  /** Interrupts the running turn.'),
    '  assertRuntimeUnchanged() {}',
    '  async resolveSkillMentions(names) { return { attached: transport.skills.filter(skill => names.includes(skill.name)), unresolved: [] } }',
    '  clientFor() { return transport }',
    '  async switchSessionAgent(_id, agent) { transport.agent = agent; await transport.selectionReady }',
    '}',
    'const opencodeClient = new TestClient()',
    queue.replace(/^import .*\n/gm, ''),
    'export { sendMessage }',
  ].join('\n'), { loader: 'ts', format: 'cjs', target: 'es2022' });

  for (const [content, interruption, response] of [
    ['queued prompt', 'chat changes during knowledge load'],
    ['/fixture queued command', 'chat changes during knowledge load'],
    ['queued prompt', 'chat changes during client setup'],
    ['/fixture queued command', 'chat changes during client setup'],
    ['queued prompt', 'profile becomes pending during client setup'],
    ['/fixture queued command', 'profile becomes pending during client setup'],
    ['queued prompt', 'chat changes after synthetic admission'],
    ['/fixture queued command', 'chat changes after synthetic admission'],
    ['queued prompt', 'chat changes while the synthetic response is held', 'lost'],
    ['/fixture queued command', 'chat changes while the synthetic response is held', 'lost'],
    ['queued prompt', 'chat changes while the synthetic request is dropped', 'dropped'],
    ['/fixture queued command', 'chat changes while the synthetic request is dropped', 'dropped'],
    ['queued prompt', 'final response is lost after turn acceptance'],
    ['/fixture queued command', 'final response is lost after turn acceptance'],
    ['/fixture-skill queued prompt', 'chat changes after the final prompt is rejected for a missing skill'],
  ]) {
    await t.test(`${content}: ${interruption}`, { timeout: 10_000 }, async () => {
      const pauseKnowledge = interruption.endsWith('knowledge load');
      const switchChat = interruption.startsWith('chat changes');
      const pauseSynthetic = response !== undefined || interruption.endsWith('synthetic admission');
      const lostFinalResponse = interruption === 'final response is lost after turn acceptance';
      const missingSkill = interruption.endsWith('missing skill');
      const pauseFinal = lostFinalResponse || missingSkill;
      const turn = content.startsWith('/fixture ') ? 'command' : 'prompt';
      const syntheticError = new Error('Synthetic response lost');
      const cancellationError = new Error('Cancellation transport failure');
      const finalError = new Error('Final response lost');
      const skills = missingSkill ? [{ id: 'fixture-skill-id', name: 'fixture-skill' }] : [];
      class OpencodeApiError extends Error {
        constructor(status, tag, detail) {
          super('OpenCode API failure');
          this.status = status;
          this.tag = tag;
          this.detail = detail;
        }
      }
      const { api, select, sendPolicy } = await makeBridge();
      const chatA = { currentSessionId: 'a', currentSessionDirectory: 'C:/project' };
      const chatB = { ...chatA, currentSessionId: 'b' };
      api.twinCatSource.activate();
      api.publishTwinCatView('a', chatA.currentSessionDirectory, true);
      api.twinCatSource.setContext('a', context);
      // Keep Analysis in both chats for the client setup race so comparing
      // agent names alone cannot detect the selection change.
      if (pauseKnowledge || pauseSynthetic || pauseFinal || !switchChat) approve(api);

      const target = { sessionId: 'a', directory: chatA.currentSessionDirectory, runtimeKey: 'runtime' };
      const queued = { id: 'follow-up', content, text: content, sendConfig: { providerID: 'provider', modelID: 'model' } };
      const queueState = { queuedMessages: { a: [queued] } };
      const hold = Promise.withResolvers();
      const paused = Promise.withResolvers();
      const cancellationStarted = Promise.withResolvers();
      const cancellationResponse = Promise.withResolvers();
      let finished = Promise.withResolvers();
      const received = [];
      const inbox = new Map();
      const history = [];
      const sendErrors = [];
      let now = Date.now();
      const record = (kind, payload) => {
        const write = { kind, agent: transport.agent, ...payload };
        received.push(write);
        return write;
      };
      const deliver = (kind, payload) => {
        history.push(...inbox.values(), record(kind, payload));
        inbox.clear();
      };
      const dispatch = (kind, payload) => {
        if (missingSkill && payload.skills?.length) record(kind, payload);
        else deliver(kind, payload);
        if (pauseFinal) {
          paused.resolve();
          return hold.promise;
        }
      };
      const transport = {
        skills,
        get selectionReady() {
          if (pauseKnowledge || pauseSynthetic || pauseFinal) return;
          paused.resolve();
          return hold.promise;
        },
        session: {
          async synthetic(payload) {
            const id = payload.id ?? ascendingId('msg');
            const admitted = record('synthetic', { ...payload, id });
            assert.equal(payload.resume, false);
            if (pauseSynthetic && received.length === 1) {
              if (response !== 'dropped') inbox.set(id, admitted);
              paused.resolve();
              await hold.promise;
            } else {
              inbox.set(id, admitted);
            }
            return admitted;
          },
          inbox: {
            async cancel({ sessionID, inboxID }) {
              assert.equal(inboxID, received[0].id);
              assert.equal(sessionID, received[0].sessionID);
              record('cancel', { sessionID, inboxID });
              cancellationStarted.resolve();
              if (received.length === 2) await cancellationResponse.promise;
              if (!inbox.has(inboxID)) throw new OpencodeApiError(404);
              inbox.delete(inboxID);
            },
          },
          prompt: payload => dispatch('prompt', payload),
          command: payload => dispatch('command', payload),
        },
      };
      let nextId = 0;
      const ascendingId = prefix => `${prefix}_${++nextId}`;
      const noop = () => {};
      const emptyStore = { getState: () => ({}) };
      const globals = {
        ...api, transport, getTwinCatSendPolicy: sendPolicy,
        module: { exports: {} }, console: { ...console, warn: (_message, error) => sendErrors.push(error) },
        Date: class extends Date { static now() { return now; } },
        setTimeout: noop, clearTimeout: noop,
        get: () => currentChat,
        useSessionUIStore: Object.assign(selector => selector(currentChat), {
          getState: () => ({ sessionAbortFlags: new Map(), sendMessage: globals.module.exports.sendMessage }),
        }),
        useMessageQueueStore: Object.assign(selector => selector(queueState), {
          getState: () => ({
            getSendableQueue: () => queueState.queuedMessages.a,
            markSending: noop,
            clearSending: () => finished.resolve(),
            removeFromQueue: () => { queueState.queuedMessages = {}; },
          }),
        }),
        getMessageQueueKey: () => 'a', parseMessageQueueKey: () => target, getRuntimeKey: () => 'runtime',
        useAutoReviewStore: Object.assign(() => ({}), { getState: () => ({ isRunningForSession: () => false }) }),
        useDirectoryStore: () => target.directory,
        useDirectorySync: selector => selector({ message: {} }), useShallow: selector => selector,
        getDirectoryState: () => ({}), queuedContextToParts: () => [],
        createInputHistorySubmission: noop, createInputHistoryIdentity: noop,
        useConfigStore: emptyStore,
        useSelectionStore: { getState: () => ({
          getSessionAgentSelection: noop, saveSessionModelSelection: noop,
          saveSessionAgentSelection: noop, saveAgentModelVariantForSession: noop,
        }) },
        useSessionGoalArmStore: { getState: () => ({ consume: () => ({ armed: false }) }) },
        useViewportStore: emptyStore, getViewportSessionMemory: () => ({ lastUserMessageAt: 1 }),
        resolveVariantToRecord: noop, normalizePath: value => value,
        notifyMessageSent: noop, markPendingUserSendAnimation: noop,
        async fetchSessionKnowledge() {
          if (pauseKnowledge) {
            paused.resolve();
            await hold.promise;
          }
          return { text: '' };
        },
        resolveSendSelection: () => ({}),
        selectCommandsForDirectory: () => [{ name: 'fixture' }], selectSkillsForDirectory: () => skills,
        buildSkillMentionInstruction: noop,
        useCommandsStore: emptyStore, useSkillsStore: emptyStore,
        optimisticSend: async input => {
          input.beforeOptimisticInsert?.();
          await input.send('prompt-id', input.context);
        },
        call: (_operation, run) => run(),
        ascendingId, OpencodeApiError,
        assertProviderCircuitClosed: noop, recordProviderError: noop, recordProviderSuccess: noop,
        isDefiniteTransportFailure: () => false,
      };
      let currentChat = chatA;
      let cursor = 0;
      const refs = [];
      globals.React = {
        useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
        useMemo: factory => factory(),
        useRef: current => (refs[cursor++] ??= { current }),
        useState: initial => [initial, noop],
        useEffect: effect => effect(),
      };
      vm.runInNewContext(code, globals);
      const renderQueue = () => {
        cursor = 0;
        globals.module.exports.useQueuedMessageAutoSend(true);
      };

      renderQueue();
      await paused.promise;
      if (pauseFinal) {
        assert.deepEqual(received.map(record => record.kind), ['synthetic', turn]);
        assert.match(received[0].text, /Active profile: Editor/);
        if (missingSkill) {
          assert.equal(received[1].skills[0].id, skills[0].id);
          select(currentChat = chatB);
          hold.reject(new OpencodeApiError(400, 'InvalidRequestError', 'Skill not found: fixture-skill-id'));
          await finished.promise;
          assert.deepEqual(received.map(record => record.kind), ['synthetic', 'prompt', 'cancel']);
          assert.deepEqual(history, []);
          assert.equal(inbox.size, 0);
          assert.deepEqual(sendErrors, []);
        } else {
          hold.reject(finalError);
          await finished.promise;
          assert.deepEqual(received.map(record => record.kind), ['synthetic', turn]);
          assert.deepEqual(history, received);
          assert.deepEqual(sendErrors, [finalError]);
        }
        return;
      }
      if (pauseSynthetic) {
        assert.deepEqual(received.map(record => record.kind), ['synthetic']);
        assert.equal(received[0].sessionID, 'a');
        assert.match(received[0].text, /Active profile: Editor/);
        assert.equal(inbox.size, response === 'dropped' ? 0 : 1);
      }
      if (switchChat) {
        select(currentChat = chatB);
      } else {
        api.requestTwinCatProfile('twincat-debug');
      }
      renderQueue();
      if (response) hold.reject(syntheticError);
      else hold.resolve();
      await (pauseSynthetic ? Promise.race([cancellationStarted.promise, finished.promise]) : finished.promise);
      const writesBeforeRetry = pauseSynthetic ? ['synthetic', 'cancel'] : [];
      assert.deepEqual(received.map(record => record.kind), writesBeforeRetry);
      assert.deepEqual(history, []);
      assert.equal(queueState.queuedMessages.a[0], queued);

      if (switchChat) {
        select(currentChat = chatA);
        api.publishTwinCatView('a', target.directory, true);
      }
      approve(api, 'twincat-debug');
      if (pauseSynthetic) {
        renderQueue();
        assert.deepEqual(received.map(record => record.kind), writesBeforeRetry);
        assert.equal(queueState.queuedMessages.a[0], queued);
        if (response === 'lost') cancellationResponse.reject(cancellationError);
        else cancellationResponse.resolve();
      }
      await finished.promise;
      assert.equal(inbox.size, response === 'lost' ? 1 : 0);
      assert.deepEqual(sendErrors, response ? [syntheticError] : []);

      finished = Promise.withResolvers();
      now += 2_000;
      renderQueue();
      await finished.promise;
      assert.deepEqual(received.map(record => record.kind), [
        ...writesBeforeRetry, ...(response === 'lost' ? ['cancel'] : []), 'synthetic', turn,
      ]);
      assert.deepEqual(history.map(record => record.kind), ['synthetic', turn]);
      assert.ok(history.every(record => record.sessionID === 'a' && record.agent === 'twincat-debug'));
      assert.match(history[0].text, /Active profile: Debug[\s\S]*PLC project: project-key/);
      assert.deepEqual(queueState.queuedMessages, {});
    });
  }
});
