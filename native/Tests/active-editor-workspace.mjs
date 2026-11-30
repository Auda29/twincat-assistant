import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { prepareNativeProject } from '../../src/native-mcp.mjs';
import { initializeState } from '../../src/state.mjs';

let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;
const rendered = JSON.parse(input);
const root = dirname(rendered.solution);
const { root: state } = await initializeState(join(root, 'state'), {});
const executable = join(root, 'knowledge.exe');
const entrypoint = join(root, 'engineering.mjs');
const mcpConfig = join(root, 'mcp.json');
await Promise.all([
  writeFile(rendered.solution, 'synthetic solution'),
  writeFile(rendered.project, '<Project/>'),
  writeFile(rendered.twincatProject, '<Project/>'),
  writeFile(executable, 'synthetic executable metadata'),
  writeFile(entrypoint, ''),
  writeFile(mcpConfig, JSON.stringify({ knowledge: { executable }, engineering: { entrypoint } })),
]);
const plcOnly = { state, mcpConfig, solution: rendered.solution, project: rendered.project };
const { workspace } = await prepareNativeProject(plcOnly);
const owner = join(root, 'Fixture.tsproj');
assert.equal((await prepareNativeProject({ ...plcOnly, twincatProject: owner })).workspace, workspace);
const prepared = await prepareNativeProject({ state, mcpConfig, ...rendered, workspace });
assert.equal(prepared.workspace, workspace);
const config = JSON.parse(await readFile(join(workspace, 'engineering.json'), 'utf8'));
assert.deepEqual(config.engineering.projectFiles, [
  { path: process.platform === 'win32' ? owner.toLowerCase() : owner, type: 'sysManager' },
  { path: process.platform === 'win32' ? rendered.project.toLowerCase() : rendered.project, type: 'plc' },
]);
