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
    const { createChatDraftIdentity, getChatDraftIdentityKey } = globalThis.__draftIdentity;
    const useGlobalSessionsStore = stub, resolveGlobalSessionDirectory = stub;
    const archiveSession = stub, unarchiveSession = stub, updateSessionTitle = stub, registerSessionDirectory = stub;
    const collectSessionTitleTurns = stub, generateSessionTitle = stub, generateAndSaveSessionTitle = stub;
    const runSessionTitleGeneration = stub, getRuntimeKey = () => 'runtime', normalizePath = value => value;
  `;
  const compiled = await transform(prelude + stripped, { loader: 'ts', format: 'cjs', target: 'es2022' });
  let state = { currentSessionId: 'a', currentSessionDirectory: 'C:/project' };
  const subscribers = new Set();
  const store = { getState: () => state, subscribe: fn => { subscribers.add(fn); return () => subscribers.delete(fn); } };
  const timers = new Map();
  let timerId = 0;
  const __draftIdentity = {
    createChatDraftIdentity: (runtimeKey, directory, sessionId) => ({ runtimeKey, directory, sessionId }),
    getChatDraftIdentityKey: ({ runtimeKey, directory, sessionId }) => JSON.stringify([runtimeKey, directory, sessionId]),
  };
  const draftKey = (sessionId, directory = 'C:/project', runtimeKey = 'runtime') =>
    __draftIdentity.getChatDraftIdentityKey(__draftIdentity.createChatDraftIdentity(runtimeKey, directory, sessionId));
  const drafts = new Map();
  let attachmentDraftKey = draftKey('a');
  const __inputStore = { getState: () => ({
    attachmentDraftKey,
    attachedFiles: drafts.get(attachmentDraftKey) ?? [],
    setAttachedFiles(files, target) { drafts.set(__draftIdentity.getChatDraftIdentityKey(target), files); },
  }) };
  const sandbox = { module: { exports: {} }, exports: {}, __sessionStore: store, __inputStore, __draftIdentity, __z: z, File, atob, btoa,
    setTimeout(callback, delay) { timers.set(++timerId, { callback, delay }); return timerId; },
    clearTimeout(id) { timers.delete(id); } };
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(compiled.code, sandbox);
  return { api: sandbox.module.exports, sendPolicy: () => sandbox.__sendPolicy,
    attachments: (...identity) => drafts.get(draftKey(...identity)) ?? [],
    claimDraft(...identity) { attachmentDraftKey = draftKey(...identity); },
    select(next) { state = next; for (const fn of subscribers) fn(state); },
    expire() { for (const { callback, delay } of [...timers.values()]) { assert.equal(delay, 120_000); callback(); } } };
}

test('the file attachment bridge validates requests and uses the selected chat composer', async () => {
  const { api, select, attachments } = await makeBridge();
  const { twinCatSource } = api;
  const request = { filename: 'plan.png', mimeType: 'image/png', base64: 'iVBORw0KGgo=' };
  assert.equal(await twinCatSource.attachFile('a', request), false);
  twinCatSource.activate();
  assert.equal(await twinCatSource.attachFile('a', request), false);
  api.publishTwinCatView('a', 'C:/project', false);
  assert.equal(await twinCatSource.attachFile('a', request), false);
  api.publishTwinCatView('a', null, true);
  assert.equal(await twinCatSource.attachFile('a', request), false);
  api.publishTwinCatView('a', 'C:/elsewhere', true);
  assert.equal(await twinCatSource.attachFile('a', request), false);
  api.publishTwinCatView('a', 'C:/project', true);
  assert.equal(await twinCatSource.attachFile('b', request), false);
  for (const invalid of [
    { filename: '../plan.png' }, { filename: 'other\\plan.png' }, { filename: 'plan.png\n' },
    { filename: 'a'.repeat(256) }, { mimeType: 'image/svg+xml' }, { base64: 'Zg!!' }, { base64: 'Zh==' },
    { base64: 'A'.repeat(6 * 1024 * 1024 + 4) }, { extra: 'unexpected' },
  ]) assert.equal(await twinCatSource.attachFile('a', { ...request, ...invalid }), false);
  assert.equal(attachments('a').length, 0);
  assert.equal(await twinCatSource.attachFile('a', request), true);
  const [{ file, dataUrl, mimeType, filename, size, source }] = attachments('a');
  assert.deepEqual([file.name, file.type, Buffer.from(await file.arrayBuffer()).toString('base64')],
    [request.filename, request.mimeType, request.base64]);
  assert.deepEqual([dataUrl, mimeType, filename, size, source],
    ['data:image/png;base64,iVBORw0KGgo=', request.mimeType, request.filename, 8, 'local']);
  select({ currentSessionId: 'b', currentSessionDirectory: 'C:/project' });
  assert.equal(await twinCatSource.attachFile('a', request), false);
  assert.equal(attachments('a').length, 1);
});

test('the file attachment bridge rejects a selected chat when another draft owns the attachment slot', async () => {
  const { api, select, claimDraft, attachments } = await makeBridge();
  const { twinCatSource } = api;
  const request = { filename: 'details.txt', mimeType: 'text/plain', base64: 'Zg==' };
  twinCatSource.activate();
  select({ currentSessionId: 'b', currentSessionDirectory: 'C:/project' });
  api.publishTwinCatView('b', 'C:/project', true);
  claimDraft('b');
  assert.equal(await twinCatSource.attachFile('b', request), true);
  const [original] = attachments('b');

  select({ currentSessionId: 'a', currentSessionDirectory: 'C:/project' });
  api.publishTwinCatView('a', 'C:/project', true);
  assert.equal(await twinCatSource.attachFile('a', request), false);
  assert.equal(attachments('b').length, 1);
  assert.equal(attachments('b')[0], original);
  assert.equal(attachments('a').length, 0);

  claimDraft('a', 'C:/project', 'other-runtime');
  assert.equal(await twinCatSource.attachFile('a', request), false);
  claimDraft('a');
  assert.equal(await twinCatSource.attachFile('a', request), true);
  assert.equal(attachments('a').length, 1);
});

test('the file attachment bridge enforces extension and MIME pairs and caps draft attachments', async () => {
  const { api, attachments } = await makeBridge();
  const { twinCatSource } = api;
  twinCatSource.activate();
  api.publishTwinCatView('a', 'C:/project', true);
  for (const [filename, mimeType] of [
    ['sheet.xlsx', 'text/plain'], ['sheet.xlsx', 'image/png'], ['photo.heic', 'image/png'], ['photo.heif', 'text/plain'],
    ['document.docx', 'application/pdf'], ['slides.pptx', 'text/plain'], ['plan.jpg', 'image/png'], ['points.csv', 'text/plain'],
  ]) {
    assert.equal(await twinCatSource.attachFile('a', { filename, mimeType, base64: 'Zg==' }), false);
  }
  assert.equal(attachments('a').length, 0);
  for (let i = 0; i < 20; i++) {
    assert.equal(await twinCatSource.attachFile('a', {
      filename: `program-${i}.TcPOU`, mimeType: 'text/plain', base64: 'Zg==',
    }), true);
  }
  assert.equal(await twinCatSource.attachFile('a', { filename: 'extra.txt', mimeType: 'text/plain', base64: 'Zg==' }), false);
  assert.equal(attachments('a').length, 20);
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
    const edit = edits.find(edit => edit.file === file);
    return edit ? applySourceOverlay(original, edit) : original;
  };
}

function section(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to);
}

test('embedded slash commands filter suggestions, composer highlights and local execution', async t => {
  const load = await loadOpenChamberOverlay(t);
  if (!load) return;
  const [autocomplete, input, slashCommands, mergeItems] = await Promise.all([
    load('components/chat/CommandAutocomplete.tsx'),
    load('components/chat/ChatInput.tsx'),
    load('components/chat/composer/submit/slashCommands.ts'),
    load('components/chat/commandAutocompleteItems.ts'),
  ]);
  const { api } = await makeBridge();
  const { code } = await transform(`
    ${slashCommands.replace(/^import .*;\r?\n/gm, '')}
    ${mergeItems.replace(/^import .*;\r?\n/gm, '')}
    const { isTwinCatEmbedded, isTwinCatAllowedLocalCommand, isTwinCatVisibleOpenCodeCommand, subscribeTwinCatEmbedding } = globalThis.api;
    const React = {
      useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
      useMemo: compute => compute(),
      useEffect: run => run(),
    };
    const isMobile = false, isVSCodeRuntime = () => false;
    const fuzzyMatch = (value, query) => value.includes(query);
    const t = key => key;
    ${section(autocomplete, 'const LOCAL_COMMAND_NAMES =', 'export interface CommandAutocompleteHandle')}
    export function suggestions(commandsWithMetadata, skills, fallback = false) {
      let commands;
      const searchQuery = '', hasSession = true, canStartSessionCommand = true, canUseReviewHandoffFlow = true;
      const useGuestCommands = () => [];
      const setLoading = () => {};
      const setCommands = value => { commands = value; };
      const mergeCommandAutocompleteItems = fallback ? () => { throw new Error('test fallback'); } : mergeItems;
      ${section(autocomplete, '  const twinCatEmbedded =', '  React.useEffect(() => {\n    setSelectedIndex(0);')}
      return [...commands];
    }
    const mergeItems = mergeCommandAutocompleteItems;
    export function highlights(availableCommands, availableSkills) {
      ${section(input, '    const twinCatEmbedded =', '    // Extension slash commands.')}
      return [...knownSlashNames];
    }
    ${section(input, 'function planComposerSlashCommand(', 'const ToolOutputDialog')}
    export { planComposerSlashCommand };
  `, { loader: 'ts', format: 'cjs', target: 'es2022' });
  const sandbox = { module: { exports: {} }, api };
  vm.runInNewContext(code, sandbox);
  const { suggestions, highlights, planComposerSlashCommand: plan } = sandbox.module.exports;
  const allowed = ['compact', 'redo', 'timeline', 'undo'];
  const hidden = ['init', 'btw', 'fork', 'summary', 'workspace-review', 'handoff-review', 'plan-feature',
    'craft-goal', 'schedule-task', 'catch-up', 'debug', 'weigh', 'explore'];
  const custom = ['explain', 'review', 'variable', 'docs', 'pou-docs'];
  const commands = [{ name: 'init' }, ...custom.map(name => ({ name, scope: 'project' }))];
  const skills = [{ name: 'plc-review', scope: 'project' }];
  const names = items => Array.from(items, item => item.name).sort();

  for (const name of hidden) {
    assert.ok(names(suggestions(commands, skills)).includes(name), 'standalone suggestion: ' + name);
    assert.ok(highlights(commands, skills).includes(name), 'standalone highlight: ' + name);
  }
  assert.equal(plan('/btw aside', 'normal', false, true)?.kind, 'prompt');
  assert.equal(plan('/debug fixture', 'normal', false, true)?.kind, 'prompt');

  api.twinCatSource.activate();
  const embedded = suggestions(commands, skills);
  const expected = [...allowed, ...custom, 'plc-review'].sort();
  assert.deepEqual(names(embedded), expected);
  assert.ok(embedded.every(item => !item.isOpenChamber));
  assert.equal(embedded.find(item => item.name === 'review').source, 'opencode');
  assert.deepEqual(names(suggestions(commands, skills, true)), allowed);
  assert.deepEqual(Array.from(highlights(commands, skills)).sort(), expected);
  for (const name of allowed) assert.equal(plan('/' + name.toUpperCase(), 'normal', true, true)?.kind, 'action');
  for (const name of [...hidden, ...custom, 'plc-review']) assert.equal(plan('/' + name + ' fixture', 'normal', false, true), null);
  assert.equal(plan('/undo', 'shell', false, true), null);
  assert.equal(plan('/compact', 'normal', false, false), null);
  assert.match(input, /if \(planComposerSlashCommand\(inputSnapshot.message, inputMode, hasDrafts, true\)/);
  assert.match(input, /\? planComposerSlashCommand\(inputSnapshot.message, inputMode, hasDrafts, Boolean\(currentSessionId\)\)/);
});

async function makeModelControls(t) {
  const load = await loadOpenChamberOverlay(t);
  if (!load) return;
  const controls = await load('components/chat/ModelControls.tsx');
  const { code } = await transform(`
    export function render(React, {
      twinCatProfile, currentAgentName, currentSessionId, currentProviderId, currentModelId, currentVariantSelection,
      contextHydrated, sessionSavedAgentName, agents, providers, useSelectionStore, setAgent, saveSessionAgentSelection,
      saveAgentModelForSession, saveAgentModelVariantForSession, getAgentModelForSession, tryApplyModelSelection,
    }) {
      const twinCatEmbedded = true, selection = undefined, primaryAgents = agents;
      const hasRenderableCurrentSessionSnapshot = true, latestLoadedUserChoice = undefined;
      const stickySessionAgentRef = { current: null }, sync = {};
      const getSessionModelSelection = () => null, isStaleAutoSelection = () => false;
      ${section(controls, '    const prevAgentNameRef = React.useRef', '    const currentSessionDirectory')}
      ${section(controls, '    React.useEffect(() => {\n        if (!currentSessionId) {\n            latestLoadedUserChoiceRestoreRef.current = null;\n            restoredSessionSelectionRef.current = null;',
        '    React.useEffect(() => {\n        if (selection) return;\n        // Missing discovery')}
    }
  `, { loader: 'ts', format: 'cjs', target: 'es2022' });
  const module = { exports: {} };
  let scheduled = 0;
  vm.runInNewContext(code, { module, exports: module.exports, AbortController, setTimeout() { scheduled++; } });
  const { render } = module.exports;
  const [analysis, editor, debug] = ['twincat-readonly', 'twincat-editor', 'twincat-debug'];
  const models = new Map([
    [`a/${analysis}`, { providerId: 'provider', modelId: 'model-x' }],
    [`a/${editor}`, { providerId: 'older-provider', modelId: 'older-model' }],
    [`a/${debug}`, { providerId: 'older-provider', modelId: 'older-model' }],
    [`b/${analysis}`, { providerId: 'provider', modelId: 'model-y' }],
  ]);
  const variants = new Map([
    [`a/${analysis}/provider/model-x`, 'high'], [`a/${editor}/provider/model-x`, 'low'],
    [`a/${debug}/provider/model-x`, 'low'], [`b/${analysis}/provider/model-y`, 'medium'],
  ]);
  const sessionAgents = new Map([['a', analysis], ['b', analysis]]);
  const writes = [];
  const effects = [], refs = [];
  let hook = 0;
  const React = {
    useRef(initial) {
      const index = hook++;
      return refs[index] ??= { current: initial };
    },
    useEffect(effect) { effects.push(effect); },
  };
  const state = {
    currentAgentName: analysis, currentSessionId: 'a', currentProviderId: 'provider', currentModelId: 'model-x',
    currentVariantSelection: { override: 'high' }, contextHydrated: true, providers: [{ id: 'provider' }],
    agents: [analysis, editor, debug].map(name => ({ name })),
    useSelectionStore: { getState: () => ({ getSessionAgentSelection: id => sessionAgents.get(id) }) },
    saveSessionAgentSelection(id, profile) { sessionAgents.set(id, profile); },
    getAgentModelForSession(id, profile) { return models.get(`${id}/${profile}`); },
    saveAgentModelForSession(id, profile, providerId, modelId) {
      writes.push([id, profile, providerId, modelId]);
      models.set(`${id}/${profile}`, { providerId, modelId });
    },
    saveAgentModelVariantForSession(id, profile, providerId, modelId, variant) {
      const key = `${id}/${profile}/${providerId}/${modelId}`;
      if (variant === undefined) variants.delete(key);
      else variants.set(key, variant);
    },
    setAgent(profile, options) {
      state.currentAgentName = profile;
      sessionAgents.set(state.currentSessionId, profile);
      if (options?.keepModel) return;
      const saved = state.getAgentModelForSession(state.currentSessionId, profile);
      if (saved) state.tryApplyModelSelection(saved.providerId, saved.modelId, profile);
    },
    tryApplyModelSelection(providerId, modelId, profile) {
      state.currentProviderId = providerId;
      state.currentModelId = modelId;
      state.currentVariantSelection = { override: variants.get(`${state.currentSessionId}/${profile}/${providerId}/${modelId}`) };
      return 'applied';
    },
  };
  function show(twinCatProfile) {
    for (let pass = 0; pass < 2; pass++) {
      hook = 0;
      render(React, { ...state, twinCatProfile, sessionSavedAgentName: sessionAgents.get(state.currentSessionId) });
      for (const effect of effects.splice(0)) effect();
    }
    assert.equal(scheduled, 0);
  }
  return { analysis, editor, debug, state, show, models, variants, writes };
}

test('switching profiles within a hydrated chat keeps its live model and effort', async t => {
  const fixture = await makeModelControls(t);
  if (!fixture) return;
  const { analysis, editor, debug, state, show, models, variants, writes } = fixture;
  show(analysis);
  assert.deepEqual(writes, []);
  for (const profile of [editor, debug, analysis]) {
    show(profile);
    assert.equal(state.currentAgentName, profile);
    assert.equal(state.currentModelId, 'model-x');
    assert.equal(state.currentVariantSelection.override, 'high');
    assert.deepEqual(models.get(`a/${profile}`), { providerId: 'provider', modelId: 'model-x' });
    assert.equal(variants.get(`a/${profile}/provider/model-x`), 'high');
  }
  assert.deepEqual(writes.map(([, profile]) => profile), [editor, debug, analysis]);

  state.currentVariantSelection = { override: null };
  show(editor);
  assert.equal(variants.get(`a/${editor}/provider/model-x`), null);
  state.currentVariantSelection = { override: undefined, inherited: 'medium' };
  show(debug);
  assert.equal(variants.has(`a/${debug}/provider/model-x`), false);
});

test('opening an Analysis chat preserves its saved model and effort after an Editor chat', async t => {
  const fixture = await makeModelControls(t);
  if (!fixture) return;
  const { analysis, editor, state, show, models, variants, writes } = fixture;
  show(analysis);
  show(editor);
  assert.equal(state.currentModelId, 'model-x');

  const providers = state.providers;
  state.currentSessionId = 'b';
  state.providers = [];
  show(analysis);
  assert.equal(state.currentModelId, 'model-x');
  state.providers = providers;
  show(analysis);
  assert.equal(state.currentAgentName, analysis);
  assert.equal(state.currentModelId, 'model-y');
  assert.equal(state.currentVariantSelection.override, 'medium');
  assert.deepEqual(models.get(`b/${analysis}`), { providerId: 'provider', modelId: 'model-y' });
  assert.equal(variants.get(`b/${analysis}/provider/model-y`), 'medium');
  assert.deepEqual(writes.map(([id]) => id), ['a']);
});

test('slash dispatch filters built-in /init only in embedded TwinCAT chat', async t => {
  const load = await loadOpenChamberOverlay(t);
  if (!load) return;
  const store = await load('sync/session-ui-store.ts');
  const { code } = await transform(section(store, 'export async function routeMessage(', 'type CapturedSendTarget'),
    { loader: 'ts', format: 'cjs', target: 'es2022' });
  const { api } = await makeBridge();
  const directory = 'C:/project';
  const params = { sessionId: 'a', directory, content: '/init fixture', providerID: 'provider', modelID: 'model' };
  let listCommandsCalls = 0;
  let loadCommandsCalls = 0;
  let cachedCommands = [];
  let cachedSkills = [];
  let configuredScope;
  const prompts = [];
  const commands = [];
  const rawCommand = { name: 'init', description: 'Initialize the project' };
  const opencodeClient = {
    async listCommands(requestedDirectory) {
      assert.equal(requestedDirectory, directory);
      listCommandsCalls++;
      return [rawCommand];
    },
    async sendCommand(command) { commands.push(command); },
    async sendMessage(prompt) { prompts.push(prompt); },
  };
  const commandStore = {
    async loadCommands(requestedDirectory) {
      loadCommandsCalls++;
      const liveCommands = await opencodeClient.listCommands(requestedDirectory);
      cachedCommands = liveCommands.map(command => configuredScope === undefined
        ? command : { ...command, scope: configuredScope });
      return true;
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(code, {
    ...api, module, exports: module.exports,
    resolveSendSelection: () => ({}),
    useCommandsStore: { getState: () => commandStore },
    selectCommandsForDirectory: (_state, requestedDirectory) => {
      assert.equal(requestedDirectory, directory);
      return cachedCommands;
    },
    useSkillsStore: { getState: () => ({ loadSkills: async () => true }) },
    selectSkillsForDirectory: () => cachedSkills,
    opencodeClient,
    async optimisticSend(input) {
      input.beforeOptimisticInsert?.();
      await input.send('prompt-id', input.context);
    },
  });
  const { routeMessage } = module.exports;
  for (const [label, embedded, scope, hasCachedSkill] of [
    ['standalone built-in', false, undefined],
    ['embedded built-in', true, undefined],
    ['embedded user command', true, 'user'],
    ['embedded project command', true, 'project'],
    ['embedded project command with a same-name cached skill', true, 'project', true],
  ]) {
    if (embedded && !api.isTwinCatEmbedded()) {
      api.twinCatSource.activate();
      api.publishTwinCatView('a', directory, true);
    }
    const command = scope === undefined ? rawCommand : { ...rawCommand, scope };
    const allowed = !embedded || scope !== undefined;
    for (const cached of [true, false]) {
      await t.test(`${label} with ${cached ? 'populated cache' : 'fresh lookup'}`, async () => {
        cachedCommands = cached ? [command] : [];
        cachedSkills = hasCachedSkill ? [{ name: 'init' }] : [];
        configuredScope = scope;
        listCommandsCalls = loadCommandsCalls = prompts.length = commands.length = 0;

        assert.equal(await routeMessage(params), allowed ? 'command' : 'prompt');
        assert.equal(listCommandsCalls, cached && allowed ? 0 : 1);
        assert.equal(loadCommandsCalls, embedded && !(cached && allowed) ? 1 : 0);
        assert.deepEqual(commands.map(({ command, arguments: args }) => [command, args]), allowed ? [['init', 'fixture']] : []);
        assert.deepEqual(prompts.map(({ text }) => text), allowed ? [] : ['/init fixture']);
      });
    }
  }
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
