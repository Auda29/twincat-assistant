import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Config } from '@opencode/schema';
import { Schema } from 'effect';
import { knowledgeServerCommand, validateKnowledgeExecutable } from './knowledge-command.mjs';
import { PROJECT_DOCS_ACTIONS } from './project-docs-store.mjs';
import {
  ANALYSIS_PROFILE, EDITOR_PROFILE, DEBUG_PROFILE, previousAnalysisPrompts, analysisSystemPrompt,
  editorSystemPrompt, debugSystemPrompt, previousBeta9DebugSystemPrompt,
  previousC3EditorSystemPrompt, previousC4EditorSystemPrompt, previousBeta10EditorSystemPrompt,
  previousBeta11EditorSystemPrompt, previousBeta11DebugSystemPrompt,
  previousBeta12EditorSystemPrompt, previousBeta12DebugSystemPrompt, STATIC_TOPOLOGY_TOOLS, STATIC_REFERENCE_TOOLS,
  previousProjectDocsAnalysisSystemPrompt, previousProjectDocsEditorSystemPrompt, previousProjectDocsDebugSystemPrompt,
} from './agent-prompts.mjs';
import { C2_ANALYSIS_PROMPTS } from './analysis-prompts-c2.mjs';
import { BETA12_ANALYSIS_PROMPTS } from './analysis-prompts-beta12.mjs';
import { BETA13_ANALYSIS_PROMPTS, BETA13_EDITOR_PROMPT, BETA13_DEBUG_PROMPT } from './analysis-prompts-beta13.mjs';
import {
  ANALYSIS_ACTIONS, DEBUG_ACTIONS, DEVELOPMENT_EDITOR_ACTIONS, LEGACY_BUILD_ACTIONS,
  LEGACY_DEVELOPMENT_EDITOR_ACTIONS, BETA11_EDITOR_ACTIONS, LEGACY_DEBUG_ACTIONS,
  BETA12_EDITOR_ACTIONS, BETA12_DEBUG_ACTIONS, BEFORE_BATCH_EDITOR_ACTIONS,
} from './editor-tools.mjs';

function object(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) {
    throw new Error('Invalid settings object or unknown settings key');
  }
}
function absolute(value) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') || !isAbsolute(value)) {
    throw new Error('Settings paths must be nonempty absolute paths');
  }
}
export function validateSettings(settings) {
  object(settings, ['knowledge', 'engineering', 'projectDocs', 'provider', 'model', 'sourceCodeDisclosureAccepted']);
  if (settings.knowledge !== undefined) {
    object(settings.knowledge, ['executable', 'config', 'startupTimeout', 'bridge']);
    absolute(settings.knowledge.executable);
    validateKnowledgeExecutable(settings.knowledge.executable);
    if (settings.knowledge.config !== undefined) absolute(settings.knowledge.config);
    if (settings.knowledge.bridge !== undefined) absolute(settings.knowledge.bridge);
    if (settings.knowledge.startupTimeout !== undefined && (!Number.isInteger(settings.knowledge.startupTimeout)
      || settings.knowledge.startupTimeout < 15000 || settings.knowledge.startupTimeout > 600000)) throw new Error('Invalid knowledge startup timeout');
  }
  if (settings.engineering !== undefined) {
    object(settings.engineering, ['entrypoint', 'config']);
    absolute(settings.engineering.entrypoint); absolute(settings.engineering.config);
  }
  if (settings.projectDocs !== undefined) {
    object(settings.projectDocs, ['config']);
    absolute(settings.projectDocs.config);
  }
  if (settings.sourceCodeDisclosureAccepted !== undefined && typeof settings.sourceCodeDisclosureAccepted !== 'boolean') {
    throw new Error('Invalid source code disclosure settings');
  }
  if (settings.model !== undefined) {
    if (typeof settings.model !== 'string' || !/^[a-zA-Z0-9_-]+\/[^\s\0]+$/.test(settings.model) || settings.sourceCodeDisclosureAccepted !== true) {
      throw new Error('Model settings require provider/model and explicit source code disclosure acceptance');
    }
  }
  if (settings.provider !== undefined && (typeof settings.provider !== 'string'
      || !/^[a-zA-Z0-9_-]{1,80}$/.test(settings.provider) || settings.sourceCodeDisclosureAccepted !== true
      || (settings.model && settings.model.split('/')[0] !== settings.provider))) {
    throw new Error('Provider settings require an exact provider and explicit source code disclosure acceptance');
  }
  return structuredClone(settings);
}

// Exact upstream tool names. New tools remain denied until reviewed.
const LEGACY_READ_TOOLS = Object.freeze([
  'knowledge_tc_browse_topics', 'knowledge_tc_get_corpus_status',
  'knowledge_tc_get_topic', 'knowledge_tc_search',
  'knowledge_tc_find_symbols', 'knowledge_tc_get_symbol', 'knowledge_tc_find_libraries',
  'knowledge_tc_get_library', 'knowledge_tc_lookup_error',
  'engineering_tc_list_workbenches', 'engineering_tc_list_projects',
  'engineering_tc_project_state', 'engineering_plc_list_pous',
  'engineering_plc_read_pou', 'engineering_plc_search_code',
  'engineering_plc_describe_pou', 'engineering_plc_list_libraries',
  'engineering_plc_describe_library',
]);
const BETA13_READ_TOOLS = Object.freeze([...LEGACY_READ_TOOLS, ...STATIC_TOPOLOGY_TOOLS]);
const BEFORE_PROJECT_DOCS_READ_TOOLS = Object.freeze([...BETA13_READ_TOOLS, ...STATIC_REFERENCE_TOOLS]);
export const READ_TOOLS = Object.freeze([...BEFORE_PROJECT_DOCS_READ_TOOLS, ...PROJECT_DOCS_ACTIONS]);
export const KNOWLEDGE_TIMEOUTS = Object.freeze({ catalog: 60000, execution: 90000 });
const LEGACY_KNOWLEDGE_TIMEOUTS = { catalog: 15000, execution: 30000 };

function createBaseOpenCodeConfig(settings, runtime, era) {
  const node = runtime.node ?? process.execPath;
  const knowledgeClient = runtime.knowledgeClient ?? fileURLToPath(new URL('./knowledge-client.mjs', import.meta.url));
  settings = validateSettings(settings);
  const servers = {};
  const historicalPrompts = { legacy: BETA12_ANALYSIS_PROMPTS, beta13: BETA13_ANALYSIS_PROMPTS }[era];
  const readTools = { legacy: LEGACY_READ_TOOLS, beta13: BETA13_READ_TOOLS }[era]
    ?? (era ? BEFORE_PROJECT_DOCS_READ_TOOLS : READ_TOOLS);
  const scope = { knowledge: Boolean(settings.knowledge), engineering: Boolean(settings.engineering) };
  if (settings.knowledge) {
    const backendCommand = knowledgeServerCommand(settings.knowledge, runtime.knowledgePackageRoot);
    servers.knowledge = {
      type: 'local', protocol: '2026-07-28', codemode: false,
      command: settings.knowledge.bridge
        ? [node, knowledgeClient, settings.knowledge.bridge]
        : backendCommand,
      timeout: { startup: settings.knowledge.startupTimeout ?? 15000,
        ...(['legacy', 'beta13', 'beta16'].includes(era) ? LEGACY_KNOWLEDGE_TIMEOUTS : KNOWLEDGE_TIMEOUTS) },
    };
  }
  if (settings.engineering) {
    servers.engineering = {
      type: 'local', protocol: 'legacy', codemode: false,
      command: [node, settings.engineering.entrypoint, '--config', settings.engineering.config],
      timeout: { startup: 15000, catalog: 15000, execution: 30000 },
    };
  }
  if (!era && settings.projectDocs) {
    const projectDocsClient = runtime.projectDocsClient ?? fileURLToPath(new URL('./project-docs-mcp.mjs', import.meta.url));
    servers.project_docs = {
      type: 'local', protocol: '2026-07-28', codemode: false,
      command: [node, projectDocsClient, settings.projectDocs.config],
      timeout: { startup: 15000, catalog: 15000, execution: 30000 },
    };
  }
  const permissions = [
    { action: '*', resource: '*', effect: 'deny' },
    ...readTools.map(action => ({ action, resource: '*', effect: 'allow' })),
    { action: 'question', resource: '*', effect: 'allow' },
  ];
  const config = {
    $schema: 'https://opencode.ai/config.json',
    default_agent: ANALYSIS_PROFILE, update: 'disable', share: 'disabled',
    snapshots: false, formatter: false, lsp: false, warming: false,
    permissions,
    agents: {
      [ANALYSIS_PROFILE]: {
        description: 'Read-only TwinCAT documentation and saved-project assistant',
        mode: 'primary',
        permissions: era === 'legacy' ? permissions : [
          ...permissions, ...ANALYSIS_ACTIONS.map(action => ({ action, resource: '*', effect: 'allow' })),
        ],
        system: historicalPrompts
          ? historicalPrompts.profile[2 * Number(scope.knowledge) + Number(scope.engineering)]
          : era ? previousProjectDocsAnalysisSystemPrompt(scope)
            : analysisSystemPrompt(scope, { projectDocs: Boolean(settings.projectDocs) }),
      },
    },
    experimental: {
      policies: [
        { action: 'permission', resource: '*', effect: 'deny' },
        ...[...readTools, 'question'].map(action => ({ action: 'permission', resource: `${action}:*`, effect: 'allow' })),
        { action: 'provider.use', resource: '*', effect: 'deny' },
      ],
    },
    mcp: { servers },
  };
  if (settings.model) config.model = settings.model;
  const provider = settings.provider ?? settings.model?.split('/')[0];
  if (provider) config.experimental.policies.push({ action: 'provider.use', resource: provider, effect: 'allow' });
  return config;
}

const editorDescription = 'Native-approved ST source edits, object creation and local PLC builds';
const debugDescription = 'Approved live PLC reads and local PLC builds';

export function createOpenCodeConfig(settings = {}, runtime = {}) {
  return createModernProfileConfig(settings, runtime);
}

export function previousBeta16OpenCodeConfig(settings, runtime) {
  return createModernProfileConfig(settings, runtime, 'beta16');
}

export function previousFocusOpenCodeConfig(settings, runtime) {
  return createModernProfileConfig(settings, runtime, 'before-focus');
}

export function previousBatchOpenCodeConfig(settings, runtime) {
  return createModernProfileConfig(settings, runtime, 'before-batch');
}

export function previousProjectDocsOpenCodeConfig(settings, runtime) {
  return createModernProfileConfig(settings, runtime, 'before-project-docs');
}

function createModernProfileConfig(settings, runtime, era) {
  const stagedChangeSet = era === undefined || era === 'before-project-docs';
  const prompt = { activeObjectFocus: stagedChangeSet || era === 'before-batch', stagedChangeSet };
  const editorActions = prompt.stagedChangeSet ? DEVELOPMENT_EDITOR_ACTIONS : BEFORE_BATCH_EDITOR_ACTIONS;
  const editor = era ? previousProjectDocsEditorSystemPrompt : editorSystemPrompt;
  const debug = era ? previousProjectDocsDebugSystemPrompt : debugSystemPrompt;
  return createNativeProfileConfig(settings, runtime, [
    [EDITOR_PROFILE, editorDescription, editorActions, () => editor(prompt)],
    [DEBUG_PROFILE, debugDescription, DEBUG_ACTIONS, () => debug(prompt)],
  ], [...ANALYSIS_ACTIONS, ...editorActions, ...DEBUG_ACTIONS], era);
}

function createNativeProfileConfig(settings, runtime, nativeAgents, nativeActions, era) {
  const config = createBaseOpenCodeConfig(settings, runtime, era);
  for (const [id, description, actions, system] of nativeAgents) {
    config.agents[id] = {
      description, mode: 'primary',
      permissions: [...config.permissions, ...actions.map(action => ({ action, resource: '*', effect: 'allow' }))],
      system: system(),
    };
  }
  // Core applies these as a global ceiling. Agent policy and the ephemeral
  // native broker both enforce the narrower active catalog.
  const insertion = config.experimental.policies.findIndex(rule => rule.action === 'provider.use');
  config.experimental.policies.splice(insertion, 0,
    ...nativeActions.map(action => ({ action: 'permission', resource: `${action}:*`, effect: 'allow' })));
  Schema.decodeUnknownSync(Config.Info)(config);
  return config;
}

// Construct a previously generated policy, including its exact permissions. The
// five typed tools were added after the first managed configurations.
const TYPED_KNOWLEDGE_TOOLS = new Set([
  'knowledge_tc_find_symbols', 'knowledge_tc_get_symbol', 'knowledge_tc_find_libraries',
  'knowledge_tc_get_library', 'knowledge_tc_lookup_error',
]);
export function previousPolicyConfig(settings = {}, runtime = {}, system, { typedKnowledge = false, beta13 = false } = {}) {
  const config = createBaseOpenCodeConfig(settings, runtime, beta13 ? 'beta13' : 'legacy');
  config.agents[ANALYSIS_PROFILE].system = system;
  if (!typedKnowledge && !beta13) {
    config.permissions = config.permissions.filter(rule => !TYPED_KNOWLEDGE_TOOLS.has(rule.action));
    config.agents[ANALYSIS_PROFILE].permissions = config.permissions;
    config.experimental.policies = config.experimental.policies.filter(rule =>
      ![...TYPED_KNOWLEDGE_TOOLS].some(name => rule.action === 'permission' && rule.resource === `${name}:*`));
  }
  return config;
}

// Match complete earlier configurations only, including the old policy and the
// historical prompt for this exact settings scope.
export function previousOpenCodeConfigs(settings = {}, runtime = {}) {
  const scope = { knowledge: Boolean(settings.knowledge), engineering: Boolean(settings.engineering) };
  const c2 = C2_ANALYSIS_PROMPTS.profile[2 * Number(scope.knowledge) + Number(scope.engineering)];
  const legacyConfig = (description, editorActions, editorPrompt, debugPrompt) => {
    const agents = [[EDITOR_PROFILE, description, editorActions, editorPrompt]];
    const debugActions = debugPrompt ? LEGACY_DEBUG_ACTIONS : [];
    if (debugPrompt) agents.push([DEBUG_PROFILE, debugDescription, debugActions, debugPrompt]);
    return createNativeProfileConfig(settings, runtime, agents, [...new Set([...LEGACY_BUILD_ACTIONS, ...editorActions, ...debugActions])], 'legacy');
  };
  const c3 = legacyConfig('Native-approved source review, unsaved buffer edits and project builds',
    LEGACY_DEVELOPMENT_EDITOR_ACTIONS, previousC3EditorSystemPrompt);
  const beta6 = legacyConfig('Native-approved project builds and diagnostics', LEGACY_BUILD_ACTIONS, previousC4EditorSystemPrompt);
  // Beta 7, 8 and 9 shipped the same managed configuration.
  const previousEditorDescription = 'Native-approved XML buffer edits and local PLC builds';
  const beta9 = legacyConfig(previousEditorDescription, LEGACY_DEVELOPMENT_EDITOR_ACTIONS, previousBeta10EditorSystemPrompt, previousBeta9DebugSystemPrompt);
  const beta10 = legacyConfig(previousEditorDescription, LEGACY_DEVELOPMENT_EDITOR_ACTIONS, previousBeta10EditorSystemPrompt, previousBeta11DebugSystemPrompt);
  const beta11 = legacyConfig(editorDescription, BETA11_EDITOR_ACTIONS, previousBeta11EditorSystemPrompt, previousBeta11DebugSystemPrompt);
  const beta12 = createNativeProfileConfig(settings, runtime, [
    [EDITOR_PROFILE, editorDescription, BETA12_EDITOR_ACTIONS, previousBeta12EditorSystemPrompt],
    [DEBUG_PROFILE, debugDescription, BETA12_DEBUG_ACTIONS, previousBeta12DebugSystemPrompt],
  ], [...BETA12_EDITOR_ACTIONS, ...BETA12_DEBUG_ACTIONS], 'legacy');
  const beta13 = createNativeProfileConfig(settings, runtime, [
    [EDITOR_PROFILE, editorDescription, BEFORE_BATCH_EDITOR_ACTIONS, () => BETA13_EDITOR_PROMPT],
    [DEBUG_PROFILE, debugDescription, DEBUG_ACTIONS, () => BETA13_DEBUG_PROMPT],
  ], [...ANALYSIS_ACTIONS, ...BEFORE_BATCH_EDITOR_ACTIONS, ...DEBUG_ACTIONS], 'beta13');
  const earlierPrompts = previousAnalysisPrompts(scope, { includeBeta12: false });
  return [c3, beta6, beta9, beta10, beta11, beta12, beta13, ...earlierPrompts.map(system => previousPolicyConfig(settings, runtime, system)),
    ...(scope.knowledge ? [previousBeta16OpenCodeConfig(settings, runtime)] : []),
    previousPolicyConfig(settings, runtime, c2, { typedKnowledge: true }), previousFocusOpenCodeConfig(settings, runtime),
    previousBatchOpenCodeConfig(settings, runtime), previousProjectDocsOpenCodeConfig(settings, runtime)];
}
