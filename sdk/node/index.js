'use strict';
// Embed the metacodes agent runtime (AgentCore C ABI) in Node.js.
// See README.md; the native bridge is src/addon.c.

const fs = require('node:fs');
const mcp = require('./mcp');
const { addonPath, candidateLibraryPaths } = require('./location');
const path = require('node:path');
const { isUint8Array } = require('node:util/types');

const ABI_REVISION = 39;
const AUTO_TITLE_DEFAULT = 0;
const AUTO_TITLE_ON = 1;
const AUTO_TITLE_OFF = 2;
const SYNC_GATE_OFF = 0;
const SYNC_GATE_ON = 1;
const BUILTIN_TOOLS = [
  'ExecuteCode',
  'Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'BashOutput', 'KillShell',
  'ListMcpResourcesTool', 'ReadMcpResourceTool',
  'EnterWorktree', 'ExitWorktree',
  'ToolSearch', 'CallTool',
  'Agent', 'Task', 'TaskBatch',
  'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'TaskStop',
  'WebSearch', 'WebFetch', 'AskUserQuestion', 'ReadArtifact',
  'KgRemember', 'KgRecall', 'KgContext',
];
const DEFAULT_TOOLS = ['Read', 'Glob', 'Grep'];
const SHELL_TOOLS = ['Bash', 'BashOutput', 'KillShell'];
// The CLI agent loop's own default (packages/coding/src/core/agent_loop.zig Options.max_turns).
const DEFAULT_MAX_TURNS = 400;
const MAX_TURNS = 1000;
// Revision 28: RunOptionsV1.stream_retry_budget runs from 0 to this.
const MAX_STREAM_RETRY_BUDGET = 8;
const PROVIDERS = { anthropic: 1, openai: 2, gemini: 3, bedrock: 4 };
const PERMISSION_MODE_NAMES = { 1: 'default', 2: 'acceptEdits', 3: 'auto', 4: 'dontAsk', 5: 'bypassPermissions' };
const PERMISSION_MODES = {
  default: 1, acceptEdits: 2, auto: 3, dontAsk: 4, bypassPermissions: 5,
  accept_edits: 2, dont_ask: 4, bypass_permissions: 5, prompt: 1, bypass: 5, full_access: 5,
};

function permissionModeCode(name) {
  if (typeof name !== 'string' || name.length > 32) return null;
  const exact = Object.hasOwn(PERMISSION_MODES, name) ? PERMISSION_MODES[name] : null;
  if (exact !== null) return exact;
  const snake = name.replaceAll('-', '_');
  return Object.hasOwn(PERMISSION_MODES, snake) ? PERMISSION_MODES[snake] : null;
}
const LOG_LEVELS = { from_environment: 0, debug: 1, info: 2, warn: 3, error: 4 };
const LOG_STDERR = { allowed: 0, suppressed: 1 };
const INSTALL_LAYOUTS = { development: 0, release: 1 };
const SIGNAL_POLICIES = { default: 0, sigpipe_ignored: 1 };
const TELEMETRY = { off: 0, on: 1 };
const PROMPT_OPS = { add: 1, replace: 2, remove: 3 };
const SHELL_POLICIES = { disabled: 1, sandboxed: 2, unrestricted: 3 };
const OPENAI_PROTOCOL_RESPONSES = 1;
const RESTORE_OPTIONS = [
  'provider', 'apiKey', 'baseUrl', 'workspace', 'workspaceHome',
  'diagnosticEvents', 'extendedEvents', 'backgroundHostTools', 'hasPendingInput', 'tools', 'permissionMode',
  'shell', 'openaiProtocol', 'allow', 'ask', 'deny', 'modelCapabilities', 'webSearch', 'onEvent', 'onUiRequest',
  'limits', 'uiTimeoutMs', 'durableBudget', 'runJournalMode', 'mcpSelection', 'team', 'skillCatalog', 'skillPolicy',
];
const CAPABILITY_SUPPORTED = 1;
const CAPABILITY_UNSUPPORTED = 2;
const MAX_MODEL_CAPABILITIES = 256;
const STOP_REASONS = {
  1: 'end_turn', 2: 'max_turns', 3: 'aborted', 4: 'tool_error', 5: 'api_error',
  6: 'tool_loop', 7: 'checkpoint_budget_exhausted', 8: 'checkpoint_resource_limit',
  9: 'budget', 10: 'backgrounded',
};
const STOP_ABORTED = 3;
const ABORT_USER_REQUEST = 1;
const ABORT_TIMEOUT = 2;
const CHECKPOINT_OUTCOMES = { 0: 'none', 2: 'budget_exhausted', 3: 'resource_limit' };
const TRANSCRIPT_OUTCOMES = { 0: 'none', 1: 'written', 2: 'failed' };
const TRANSCRIPT_ERRORS = {
  0: null, 1: 'permission_denied', 2: 'no_space', 3: 'path_not_found',
  4: 'path_too_long', 5: 'lock_busy', 6: 'out_of_memory', 7: 'io_error',
  8: 'unsupported_format',
};
const API_KEY_ENV = {
  anthropic: ['ANTHROPIC_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  bedrock: ['AWS_BEARER_TOKEN_BEDROCK'],
};
const RUN_INPUT_TEXT = 1;
const RUN_INPUT_SKILL = 2;
const RUN_INPUT_MULTIMODAL = 3;
const RUN_INPUT_GOAL_CONTINUATION = 4;
const RUN_INPUT_CONTINUE_HISTORY = 5;
const HOST_OK = 0;
const HOST_FAILED = 1;
const HOST_REJECTED = 2;
const UI_ANSWERED = 0;
const UI_UNAVAILABLE = 1;
const UI_CANCELLED = 3;
const UI_UNRENDERABLE = 4;

let native = null;
let loadedLibrary = null;

function loadNative(explicit) {
  if (!native) {
    const addon = addonPath(ABI_REVISION);
    if (!fs.existsSync(addon)) {
      throw new Error(`metacodes: no native addon for ${process.platform}-${process.arch} at ${addon}`);
    }
    native = require(addon);
  }
  if (loadedLibrary) {
    if (explicit && path.resolve(explicit) !== loadedLibrary) {
      throw new Error(`metacodes: AgentCore is already loaded from ${loadedLibrary}`);
    }
    return native;
  }
  const tried = [];
  for (const candidate of candidateLibraryPaths(explicit)) {
    if (fs.existsSync(candidate)) {
      if (native.abiRevision !== ABI_REVISION || native.load(candidate) !== ABI_REVISION)
        throw new Error('AgentCore Node binding ABI revision mismatch');
      loadedLibrary = candidate;
      return native;
    }
    tried.push(candidate);
  }
  const error = new Error(
    'metacodes: AgentCore shared library not found. Set METACODES_AGENTCORE_LIB, or ' +
      `METACODES_AGENTCORE_SDK to an AgentCore bundle. Tried: ${tried.join(', ')}`,
  );
  error.code = 'LIBRARY_NOT_FOUND';
  throw error;
}

function webSearchBackend(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError('webSearch must be an object');
  for (const name of Object.keys(value)) {
    if (!['baseUrl', 'model', 'apiKey', 'authScheme'].includes(name)) throw new TypeError(`webSearch has no option ${name}`);
  }
  const { baseUrl, model, apiKey, authScheme } = value;
  if (typeof baseUrl !== 'string' || baseUrl === '') throw new TypeError('webSearch.baseUrl must be a non-empty string');
  const backend = { base_url: baseUrl };
  for (const [name, field, text] of [['model', 'model', model], ['apiKey', 'api_key', apiKey], ['authScheme', 'auth_scheme', authScheme]]) {
    if (text === undefined) continue;
    if (typeof text !== 'string' || text === '') throw new TypeError(`webSearch.${name} must be a non-empty string`);
    backend[field] = text;
  }
  return backend;
}

// JSON for a value a handler returned. A value JSON.stringify throws on (a
// BigInt, a cycle) or turns into undefined (a function, a symbol) is the
// handler's error: it must reach the rejection handler that completes the
// pending call, not escape as an unhandled rejection that kills the host or
// leaves AgentCore waiting for a call that never completes.
function toJson(value, what) {
  const text = JSON.stringify(value ?? null);
  if (typeof text !== 'string') throw new TypeError(`${what} is not JSON-serializable`);
  return text;
}

function integer64(value, signed) {
  if (Number.isSafeInteger(value)) value = BigInt(value);
  if (typeof value !== 'bigint' || (signed ? BigInt.asIntN(64, value) : BigInt.asUintN(64, value)) !== value)
    throw new RangeError('expected a 64-bit integer');
  return value;
}

function inputParts(input) {
  return Array.from(input, (part) => {
    const { kind, text, mediaType, data } = part ?? {};
    if (kind === 'text' && typeof text === 'string') return { kindCode: 1, text, mediaType: '', data: '' };
    if (kind === 'image' && typeof mediaType === 'string' && typeof data === 'string') return { kindCode: 2, text: '', mediaType, data };
    throw new TypeError("an input part is { kind: 'text', text } or { kind: 'image', mediaType, data }");
  });
}

function copyContextBlocks(blocks) {
  if (!Array.isArray(blocks)) throw new TypeError('contextBlocks must be an array');
  return Array.from(blocks, (block) => {
    const { label, text } = block ?? {};
    if (typeof label !== 'string' || typeof text !== 'string') throw new TypeError('a context block needs a label and a text');
    return { label, text };
  });
}

function copyPromptProfile(profile) {
  if (!Array.isArray(profile)) throw new TypeError('promptProfile must be an array');
  return Array.from(profile, (section) => {
    if (section === null || typeof section !== 'object') throw new TypeError('a promptProfile entry must be an object');
    const { op, id, order = 0, text = '', interpolate = false, ...rest } = section;
    const [unknown] = Object.keys(rest);
    if (unknown !== undefined) throw new TypeError(`a promptProfile entry has no field ${unknown}`);
    if (typeof op !== 'string' || !Object.hasOwn(PROMPT_OPS, op)) throw new TypeError(`promptProfile op must be one of ${Object.keys(PROMPT_OPS).join(', ')}`);
    if (typeof id !== 'string' || typeof text !== 'string') throw new TypeError('promptProfile id and text must be strings');
    if (!Number.isSafeInteger(order)) throw new TypeError('promptProfile order must be a safe integer');
    if (typeof interpolate !== 'boolean') throw new TypeError('promptProfile interpolate must be a boolean');
    return { opCode: PROMPT_OPS[op], id, order, text, interpolate: interpolate ? 1 : 0 };
  });
}

function copyModelPrices(prices) {
  if (!Array.isArray(prices)) throw new TypeError('modelPrices must be an array');
  return Array.from(prices, ({ model, ...rates }) => {
    if (typeof model !== 'string') throw new TypeError('model must be a string');
    const item = { model: Buffer.from(model) };
    for (const key of ['inputPerMtok', 'outputPerMtok', 'cacheReadPerMtok', 'cacheWritePerMtok']) {
      const value = rates[key] === undefined ? 0 : rates[key];
      if (typeof value !== 'number') throw new TypeError(key + ' must be a number');
      item[key] = value;
    }
    return item;
  });
}

function runtimeSettings(settings, runtimeSessionsDir) {
  if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) throw new TypeError('settings must be an object');
  const { stateDir, sessionsDir = runtimeSessionsDir, logLevel, logModules, logFile, logStderr,
    kgServiceExecutable, writerProduct, installLayout, signalPolicy, telemetry, modelPrices = [], ...rest } = settings;
  const [unknown] = Object.keys(rest);
  if (unknown !== undefined) throw new TypeError(`settings has no field ${unknown}`);
  if (runtimeSessionsDir !== undefined && runtimeSessionsDir !== sessionsDir) throw new TypeError('sessionsDir and settings.sessionsDir differ');
  const strings = { stateDir, sessionsDir, logModules, logFile, kgServiceExecutable, writerProduct };
  for (const [name, value] of Object.entries(strings)) {
    if (value !== undefined && typeof value !== 'string') throw new TypeError(`${name} must be a string`);
  }
  const choices = { logLevel: [logLevel, LOG_LEVELS], logStderr: [logStderr, LOG_STDERR], installLayout: [installLayout, INSTALL_LAYOUTS],
    signalPolicy: [signalPolicy, SIGNAL_POLICIES], telemetry: [telemetry, TELEMETRY] };
  const codes = {};
  for (const [name, [value, names]] of Object.entries(choices)) {
    if (value !== undefined && !Object.hasOwn(names, value)) throw new Error(`${name} must be one of ${Object.keys(names).join(', ')}`);
    codes[name] = value === undefined ? 0 : names[value];
  }
  const prices = copyModelPrices(modelPrices);
  if (!Object.values(strings).some(Boolean) && !prices.length && Object.values(choices).every(([value]) => value === undefined)) return null;
  const resolved = (value) => Buffer.from(value ? path.resolve(value) : '');
  return {
    ...codes,
    stateDir: resolved(stateDir),
    sessionsDir: resolved(sessionsDir),
    logModules: Buffer.from(logModules ?? ''),
    logFile: resolved(logFile),
    kgServiceExecutable: Buffer.from(kgServiceExecutable ?? ''),
    writerProduct: Buffer.from(writerProduct ?? ''),
    modelPrices: prices,
  };
}

function copyCapabilities(entries = []) {
  if (!Array.isArray(entries) || entries.length > MAX_MODEL_CAPABILITIES)
    throw new RangeError(`modelCapabilities allows up to ${MAX_MODEL_CAPABILITIES} models`);
  return Array.from(entries, ({ model, imageInput, maxInputTokens = 0, maxTokens = 0 }) => {
    if (typeof model !== 'string' || (imageInput !== undefined && typeof imageInput !== 'boolean'))
      throw new TypeError('invalid model capability');
    for (const limit of [maxInputTokens, maxTokens]) {
      if (!Number.isInteger(limit) || limit < 0 || limit > 0xffffffff)
        throw new RangeError('model token limits must be unsigned 32-bit integers');
    }
    if (imageInput === undefined && !maxInputTokens && !maxTokens)
      throw new TypeError('model capability requires imageInput or a nonzero token limit');
    const imageCode = imageInput === undefined ? 0 : (imageInput ? CAPABILITY_SUPPORTED : CAPABILITY_UNSUPPORTED);
    return { model: Buffer.from(model), imageInput: imageCode, maxInputTokens, maxTokens };
  });
}

function copyBudget(budget) {
  if (budget === undefined) return null;
  const fields = ['hardBytes', 'softBytes', 'inputCapBytes', 'providerRequestCapBytes', 'providerResultCapBytes',
    'toolResultCapBytes', 'mcpResultCapBytes', 'auditReserveBytes', 'terminalReserveBytes'];
  return Object.fromEntries(fields.map(key => [key, integer64(budget[key], false)]));
}

function copyCheckpointLimits({ hardBytes = 1 << 30, maxSectionBytes = 256 << 20,
  maxStringBytes = 16 << 20, maxMessages = 1000000, maxBlocksPerMessage = 4096, chunkBytes = 1 << 20 } = {}) {
  if (!Number.isInteger(chunkBytes) || chunkBytes < 0 || chunkBytes > 0xffffffff)
    throw new RangeError('chunkBytes must be an unsigned 32-bit integer');
  return { hardBytes: integer64(hardBytes, false), maxSectionBytes: integer64(maxSectionBytes, false),
    maxStringBytes: integer64(maxStringBytes, false), maxMessages: integer64(maxMessages, false),
    maxBlocksPerMessage: integer64(maxBlocksPerMessage, false), chunkBytes };
}

function copyTeam(team) {
  if (team == null) return null;
  const role = ['lead', 'member'].indexOf(team.role) + 1;
  if (!role) throw new TypeError('team role must be lead or member');
  const fields = { role };
  for (const key of ['teamName', 'memberName', 'leadSessionId', 'memberLease']) {
    const value = team[key] ?? '';
    if (typeof value !== 'string') throw new TypeError(`team.${key} must be a string`);
    fields[key] = Buffer.from(value);
  }
  return fields;
}

function runInput(prompt, kind) {
  if (kind !== RUN_INPUT_TEXT) return { kind };
  if (Array.isArray(prompt)) return { kind: RUN_INPUT_MULTIMODAL, parts: inputParts(prompt) };
  if (prompt === null || typeof prompt !== 'object') return { kind, text: String(prompt) };
  if (prompt.kind === 'continue_history') return { kind: RUN_INPUT_CONTINUE_HISTORY };
  if (prompt.kind === 'goal_continuation') return { kind: RUN_INPUT_GOAL_CONTINUATION };
  if (prompt.kind !== 'skill') throw new TypeError("run input is text, an array of parts or a { kind: 'skill' | 'goal_continuation' | 'continue_history' } object");
  const { skillId, catalogRevision, values = [] } = prompt;
  if (typeof skillId !== 'string' || typeof catalogRevision !== 'string' ||
      !Array.isArray(values) || values.length > 64 || !Array.from(values).every(v => typeof v === 'string'))
    throw new TypeError('invalid skill invocation');
  const argumentsJson = JSON.stringify({ values });
  if (Buffer.byteLength(argumentsJson) > 1048576) throw new RangeError('skill arguments exceed the byte limit');
  return { kind: RUN_INPUT_SKILL, skillId, catalogRevision, argumentsJson };
}

function busyError() {
  return Object.assign(new Error('a Run is active on this session'), { code: 'BUSY' });
}

// A rejection value can be anything, including one String() throws on
// (Object.create(null)); the text must never throw.
function errorText(error) {
  try {
    return `${error && error.name ? error.name : 'Error'}: ${error && error.message ? error.message : String(error)}`;
  } catch (_) {
    return 'Error: the handler rejected with a value that has no string form';
  }
}


/** Define a tool implemented in JavaScript. `handler(args, context)` may be async. */
function tool({ name, description, inputSchema, timeoutMs, abortOnTimeout, handler }) {
  if (!name || typeof handler !== 'function') throw new TypeError('tool needs a name and a handler');
  return {
    name,
    description: description || name,
    inputSchema: inputSchema || { type: 'object', properties: {} },
    ...toolDeadline(timeoutMs, abortOnTimeout),
    handler,
  };
}

function timeoutOption(ms, name) {
  if (ms !== undefined && (!Number.isSafeInteger(ms) || ms < 1))
    throw new RangeError(name + ' must be a positive safe integer');
  return ms;
}

function toolDeadline(timeoutMs, abortOnTimeout) {
  if (abortOnTimeout !== undefined && (typeof abortOnTimeout !== 'boolean' || timeoutMs === undefined))
    throw new TypeError('abortOnTimeout requires a boolean and timeoutMs');
  return { timeoutMs: timeoutOption(timeoutMs, 'timeoutMs'), abortOnTimeout };
}

function abortCalls(calls, ids = calls.keys(), message = 'Run ended') {
  for (const id of ids) {
    const controller = calls.get(id);
    calls.delete(id);
    controller?.abort(new DOMException(message, 'AbortError'));
  }
}

function streamMediaCode(mediaType) {
  const code = ['text_utf8', 'json', 'binary'].indexOf(mediaType) + 1;
  if (!code) throw new TypeError('mediaType must be text_utf8, json or binary');
  return code;
}

function streamTool({ mediaType, ...spec }) {
  streamMediaCode(mediaType);
  return { ...tool(spec), mediaType };
}

function streamSink(session, calls, { callId, signal }) {
  return {
    async write(chunk) {
      if (signal.aborted) throw new Error('host sink aborted');
      if (!calls.has(callId)) throw new Error('host sink closed');
      if (typeof chunk === 'string') chunk = Buffer.from(chunk);
      if (!Buffer.isBuffer(chunk)) throw new TypeError('chunk must be a Buffer or string');
      const status = await session._native.writeChunk(session._handle, callId, chunk);
      if (status) throw new Error('host sink ' + (['ok', 'aborted', 'too large', 'failed', 'closed'][status] ?? status));
    },
  };
}

class ToolError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'ToolError';
    const status = options == null || typeof options === 'object' ? HOST_FAILED : options;
    if (status !== HOST_FAILED && status !== HOST_REJECTED) throw new TypeError('ToolError status must be HOST_FAILED or HOST_REJECTED');
    Object.defineProperty(this, 'status', { value: status });
  }
}

class UiRequest {
  constructor(kind, data, signal) {
    this.kind = kind;
    this.data = data;
    this.signal = signal;
  }

  get reason() {
    return this.data.reason;
  }

  get toolServer() {
    return this.data.tool ? this.data.tool.server : undefined;
  }

  _permission(choice) {
    if (this.kind !== 'permission') throw new Error('not a permission request');
    const response = {
      permission: choice,
      request_id: this.data.request_id,
      policy_generation: this.data.policy_generation,
    };
    if (choice.endsWith('_session')) {
      if (!this.data.candidate) throw new Error('this request offers no session-scoped answer');
      response.rule_id = this.data.candidate.rule_id;
    }
    return response;
  }

  allowOnce() { return this._permission('allow_once'); }
  allowSession() { return this._permission('allow_session'); }
  denyOnce() { return this._permission('deny_once'); }
  denySession() { return this._permission('deny_session'); }
  allowTool() { return this._permission('allow_tool'); }
  denyTool() { return this._permission('deny_tool'); }

  /** Answer an ask_question request: one array of chosen labels per question. */
  answer(...values) {
    if (this.kind !== 'ask_question') throw new Error('not a question request');
    return { answers: values.map((chosen) => ({ values: [...chosen] })) };
  }
}

/** Rebuilds the final answer from output-segment events (see the ABI document). */
class RunState {
  constructor() {
    this.open = [];
    this.pending = new Map();
    this.finalText = '';
    this.segments = [];
    this.modelError = null;
    this.usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  }

  observe(tag, payload) {
    if (tag === 'output_segment_begin') {
      this.open = [];
    } else if (tag === 'text_chunk') {
      this.open.push(payload);
    } else if (tag === 'output_segment_end') {
      const text = this.open.join('');
      this.open = [];
      const group = payload.group ?? 0;
      this.segments.push({ disposition: payload.disposition, group, text });
      if (payload.disposition === 'continued') {
        if (!this.pending.has(group)) this.pending.set(group, []);
        this.pending.get(group).push(text);
      } else if (payload.disposition === 'final') {
        this.finalText = (this.pending.get(group) || []).join('') + text;
        this.pending.delete(group);
      }
    } else if (tag === 'model_error' && payload && typeof payload === 'object') {
      this.modelError = payload;
    } else if (tag === 'usage' && payload && typeof payload === 'object') {
      for (const key of Object.keys(this.usage)) this.usage[key] += payload[key] ?? 0;
    }
  }
}

class AgentCoreError extends Error {
  constructor(operation, status, statusName, diagnostic) {
    super(`${operation} failed: ${statusName}${diagnostic ? `: ${diagnostic}` : ''}`);
    this.name = 'AgentCoreError';
    this.code = statusName;
    this.status = status;
    this.diagnostic = diagnostic || '';
  }
}

function copyGrants(policy) {
  if (!Array.isArray(policy) || policy.length > 1024)
    throw new TypeError('skillPolicy must be an array of granted skill IDs');
  return Array.from(policy, id => {
    if (typeof id !== 'string') throw new TypeError('each granted skill ID must be a string');
    return id;
  });
}

class Runtime {
  #catalogs = new Map();

  constructor({ tools = DEFAULT_TOOLS, hostTools = [], library, preview = false, progressUpdates = false,
    enableTeams = false, mcpServers = [], mcpCatalogLimits, processPlugins = [], settings = {}, sessionsDir } = {}) {
    if (typeof preview !== 'boolean') throw new TypeError('preview must be a boolean');
    if (typeof progressUpdates !== 'boolean') throw new TypeError('progressUpdates must be a boolean');
    const processSettings = runtimeSettings(settings, sessionsDir);
    if (preview) tools = [...new Set([...tools, 'ExecuteCode'])];
    const unknown = tools.filter((name) => !BUILTIN_TOOLS.includes(name));
    if (unknown.length) throw new Error(`unknown built-in tools: ${unknown.join(', ')}`);
    this._native = loadNative(library);
    this.tools = [...tools];
    this.hostTools = [...hostTools];
    this.sessions = new Set();
    const specs = this.hostTools.map(hostTool => {
      const { timeoutMs, abortOnTimeout } = toolDeadline(hostTool.timeoutMs, hostTool.abortOnTimeout);
      return {
        name: hostTool.name,
        description: hostTool.description,
        schema: JSON.stringify(hostTool.inputSchema),
        timeoutMs: BigInt(timeoutMs ?? 0),
        abortOnTimeout: abortOnTimeout ?? false,
        mediaCode: hostTool.mediaType === undefined ? 0 : streamMediaCode(hostTool.mediaType),
      };
    });
    if (typeof enableTeams !== 'boolean') throw new TypeError('enableTeams must be a boolean');
    const limits = mcpCatalogLimits == null ? null : Object.fromEntries(
      ['maxServers', 'maxNamespaceBytes', 'maxIssues'].map(key => [key, integer64(mcpCatalogLimits[key], false)]));
    if (!Array.isArray(processPlugins) || processPlugins.length > 64)
      throw new RangeError('processPlugins allows up to 64 sources');
    const plugins = Array.from(processPlugins, ({ root, layer }) => {
      const code = ['builtin', 'personal', 'project', 'session', 'managed'].indexOf(layer) + 1;
      if (!code || typeof root !== 'string' || !root.length) throw new TypeError('invalid process plugin root or layer');
      return { root: Buffer.from(path.resolve(root)), layer: code };
    });
    this._mcpJobs = 0;
    this._transcriptJobs = 0;
    this._handle = this._native.runtimeCreate(this.tools, specs, preview,
      { enableTeams, progressUpdates, plugins, servers: mcp.servers(mcpServers, this._native), limits,
        settings: processSettings, AgentCoreError });
  }

  async #transcript(operation, request) {
    if (!this._handle) throw new Error('runtime is closed');
    this._transcriptJobs++;
    try {
      const result = await this._native[operation](this._handle, toJson(request, `${operation} request`));
      if (result.status) {
        const error = new AgentCoreError(operation, result.status, result.statusName, result.diagnostic);
        if (result.document) error.failure = error.refusal = JSON.parse(result.document);
        throw error;
      }
      return JSON.parse(result.document);
    } finally { this._transcriptJobs--; }
  }

  async listSessions(request) { return this.#transcript('listSessions', request); }

  async readMessages(request) { return this.#transcript('readMessages', request); }

  async resolveSessionId(request) { return this.#transcript('resolveSessionId', request); }

  async deleteSession(request) { return this.#transcript('deleteSession', request); }

  async renameSession(request) { return this.#transcript('renameSession', request); }

  async setArchived(request) { return this.#transcript('setArchived', request); }

  async migrateSessions(request) { return this.#transcript('migrateSessions', request); }

  async sessionOccupancy(request) { return this.#transcript('sessionOccupancy', request); }

  async requestHandoff(request) { return this.#transcript('requestHandoff', request); }

  async describeDirectories() { return this.#transcript('describeDirectories', {}); }

  async exportSession(request) { return this.#transcript('exportSession', request); }

  async importSession(request) { return this.#transcript('importSession', request); }

  async importProgress(request) { return this.#transcript('importProgress', request); }

  async applyMcpConfiguration({ desiredRevision, servers }) {
    this._mcpJobs++;
    try {
      return await this._native.applyMcp(this._handle, { desiredRevision: integer64(desiredRevision, false),
        servers: mcp.servers(servers, this._native) });
    } finally { this._mcpJobs--; }
  }

  async refreshMcp() {
    this._mcpJobs++;
    try { return await this._native.refreshMcp(this._handle); } finally { this._mcpJobs--; }
  }

  describeMcp() {
    return JSON.parse(this._native.runtimeDescribeMcp(this._handle));
  }

  resolveWorkspaceSkillCatalog({ workspace = '.', workspaceHome = workspace, workspaceEpoch = '',
    additionalSources = [], defaultUserSourcePriority = 0, defaultWorkspaceSourcePriority = 0 } = {}) {
    function priority(value = 0) {
      if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647)
        throw new RangeError('skill source priority must fit int32');
      return value;
    }
    if (!Array.isArray(additionalSources) || additionalSources.length > 64) throw new RangeError('additionalSources allows up to 64 sources');
    if (typeof workspaceEpoch !== 'string') throw new TypeError('workspaceEpoch must be a string');
    const query = {
      workspace: Buffer.from(path.resolve(workspace)), workspaceHome: Buffer.from(path.resolve(workspaceHome)),
      workspaceEpoch: Buffer.from(workspaceEpoch), defaultUserSourcePriority: priority(defaultUserSourcePriority),
      defaultWorkspaceSourcePriority: priority(defaultWorkspaceSourcePriority),
      sources: Array.from(additionalSources, source => {
        const scope = ['user', 'workspace'].indexOf(source.scope) + 1;
        if (!scope || typeof source.sourceInstanceId !== 'string') throw new TypeError('invalid skill source');
        return { scope, root: Buffer.from(path.resolve(source.root)), id: Buffer.from(source.sourceInstanceId),
          priority: priority(source.priority) };
      }),
    };
    const { handle, json } = this._native.resolveCatalog(this._handle, query);
    try {
      const catalog = JSON.parse(json);
      this.#catalogs.set(catalog, handle);
      return catalog;
    } catch (error) { this._native.releaseCatalog(handle); throw error; }
  }

  _catalogHandle(catalog) {
    const handle = this.#catalogs.get(catalog);
    if (!handle) throw new Error('skill catalog was released or belongs to another runtime');
    return handle;
  }

  releaseCatalog(catalog) {
    this._native.releaseCatalog(this._catalogHandle(catalog));
    this.#catalogs.delete(catalog);
  }

  /** Create a Session; see README.md for the options. */
  session(model, options = {}) {
    return new Session(this, model, options);
  }

  restoreSession({ checkpoint, ...options } = {}) {
    if (!isUint8Array(checkpoint) || checkpoint.length === 0) throw new TypeError('checkpoint must be a non-empty Uint8Array');
    const unknown = Object.keys(options).find((name) => options[name] !== undefined && !RESTORE_OPTIONS.includes(name));
    if (unknown !== undefined) throw new TypeError(`restoreSession has no option ${unknown}`);
    return new Session(this, undefined, options, new Uint8Array(checkpoint));
  }

  close() {
    if (!this._handle) return;
    if (this._transcriptJobs) throw new Error('transcript operation in progress');
    if (this._mcpJobs) throw new Error('MCP operation in progress');
    for (const session of [...this.sessions]) session.close();
    for (const catalog of this.#catalogs.keys()) this.releaseCatalog(catalog);
    this._native.runtimeDestroy(this._handle);
    this._handle = null;
  }

  connectConfigured(request) {
    return JSON.parse(this._native.runtimeConnectConfigured(this._handle, toJson(request, 'configured MCP request')));
  }
}

class Session {
  constructor(runtime, model, options = {}, checkpoint = null) {
    const {
      provider = 'anthropic',
      apiKey,
      baseUrl = '',
      workspace = '.',
      workspaceHome = '',
      newSessionId = '',
      savedSessionId,
      initialGoalJson = '',
      persistTranscript = savedSessionId !== undefined,
      autoTitle = undefined,
      syncGate = false,
      diagnosticEvents = false,
      extendedEvents = false,
      backgroundHostTools = true,
      hasPendingInput,
      tools,
      permissionMode = 'default',
      shell = 'disabled',
      openaiProtocol,
      allow = [],
      ask = [],
      deny = [],
      modelCapabilities = [],
      promptProfile,
      webSearch,
      onEvent,
      onUiRequest,
      uiTimeoutMs,
      skillCatalog,
      skillPolicy,
    } = options;
    const capabilities = copyCapabilities(modelCapabilities);
    const backend = webSearchBackend(webSearch);
    const profile = promptProfile == null ? null : copyPromptProfile(promptProfile);
    if (typeof persistTranscript !== 'boolean') {
      throw new TypeError('persistTranscript must be a boolean');
    }
    if (savedSessionId !== undefined) {
      if (typeof savedSessionId !== 'string' || savedSessionId === '') throw new TypeError('savedSessionId must be a non-empty string');
      if (newSessionId) throw new TypeError('savedSessionId and newSessionId cannot be used together');
      if (!persistTranscript) throw new TypeError('savedSessionId needs persistTranscript');
    }
    if (autoTitle !== undefined && autoTitle !== null && typeof autoTitle !== 'boolean') {
      throw new TypeError('autoTitle must be a boolean');
    }
    if (typeof syncGate !== 'boolean') throw new TypeError('syncGate must be a boolean');
    if (typeof diagnosticEvents !== 'boolean' || typeof extendedEvents !== 'boolean') {
      throw new TypeError('diagnosticEvents and extendedEvents must be booleans');
    }
    if (typeof backgroundHostTools !== 'boolean') {
      throw new TypeError('backgroundHostTools must be a boolean');
    }
    if (hasPendingInput !== undefined && typeof hasPendingInput !== 'function') {
      throw new TypeError('hasPendingInput must be a function');
    }
    this._hasPendingInput = hasPendingInput;
    if (!(provider in PROVIDERS)) throw new Error(`provider must be one of ${Object.keys(PROVIDERS).join(', ')}`);
    const permissionCode = permissionModeCode(permissionMode);
    if (permissionCode === null) throw new Error(`permissionMode must be one of ${Object.keys(PERMISSION_MODES).join(', ')}`);
    if (!(shell in SHELL_POLICIES)) throw new Error(`shell must be one of ${Object.keys(SHELL_POLICIES).join(', ')}`);
    let protocol = 0;
    if (openaiProtocol === 'responses') {
      if (provider !== 'openai') throw new Error("openaiProtocol applies to provider 'openai' only");
      protocol = OPENAI_PROTOCOL_RESPONSES;
    } else if (openaiProtocol && openaiProtocol !== 'chat_completions') {
      throw new Error('openaiProtocol must be chat_completions or responses');
    }
    let key = apiKey;
    if (key === undefined) {
      for (const name of [...API_KEY_ENV[provider], 'METACODES_API_KEY']) {
        if (process.env[name]) { key = process.env[name]; break; }
      }
    }
    if (backend && !key) throw new Error("webSearch needs the Session's apiKey");
    let selected = tools;
    if (!selected) {
      selected = [...runtime.tools, ...runtime.hostTools.map((hostTool) => hostTool.name)];
      if (shell === 'disabled') selected = selected.filter((name) => !SHELL_TOOLS.includes(name));
    }
    this.runtime = runtime;
    this.model = model;
    this._native = runtime._native;
    this._onEvent = onEvent;
    this._onUiRequest = onUiRequest;
    this._jobCalls = new Map();
    this._nextRunId = 1n;
    this._nextCompactId = 1n;
    this._compact = null;
    this._active = null;
    this._constraintCallbacks = new Map();
    this._nextConstraintId = 1;
    const journal = ['ephemeral', 'durable_workspace'].indexOf(options.runJournalMode ?? 'ephemeral');
    if (journal < 0) throw new TypeError('invalid runJournalMode');
    const bindSkills = skillCatalog !== undefined || skillPolicy !== undefined;
    const config = {
      newSessionId, savedSessionId, initialGoalJson,
      callbackFlags: (diagnosticEvents ? 1 : 0) | (extendedEvents ? 2 : 0) | (backgroundHostTools ? 4 : 0),
      pendingInputEnabled: hasPendingInput ? 1 : 0,
      hasUiHandler: Boolean(onUiRequest),
      uiTimeoutMs: BigInt(timeoutOption(uiTimeoutMs, 'uiTimeoutMs') ?? 0),
      mcpSelection: options.mcpSelection === undefined ? null : mcp.selection(options.mcpSelection),
      team: copyTeam(options.team),
      grants: bindSkills ? copyGrants(skillPolicy) : null,
      catalog: bindSkills ? runtime._catalogHandle(skillCatalog) : null,
      promptProfile: profile,
      autoTitleCode: autoTitle == null ? AUTO_TITLE_DEFAULT : autoTitle ? AUTO_TITLE_ON : AUTO_TITLE_OFF,
      syncGateCode: syncGate ? SYNC_GATE_ON : SYNC_GATE_OFF,
      AgentCoreError, persistTranscript: Number(persistTranscript),
      modelCapabilities: capabilities,
      durableBudget: copyBudget(options.durableBudget),
      checkpoint,
      limits: checkpoint ? copyCheckpointLimits(options.limits) : null,
      restoreReport: null,
      runJournalMode: journal,
      provider: PROVIDERS[provider],
      protocol,
      permissionMode: permissionCode,
      shell: SHELL_POLICIES[shell],
      apiKey: key || '',
      baseUrl,
      workspaceRoot: path.resolve(workspace),
      workspaceHome: workspaceHome ? path.resolve(workspaceHome) : '',
      model,
      tools: selected,
      allow,
      ask,
      deny,
    };
    this._handle = this._native.sessionCreate(runtime._handle, config, (...args) => this._dispatch(...args));
    try {
      this.restoreReport = config.restoreReport === null ? null : JSON.parse(config.restoreReport);
      if (checkpoint) {
        const restored = this._native.sessionDescribe(this._handle);
        const next = (field) => BigInt(new RegExp(`"${field}":\\s*(\\d+)`).exec(restored)[1]) + 1n;
        this.model = JSON.parse(restored).model;
        this._nextRunId = next('last_run_id');
        this._nextCompactId = next('last_compact_id');
      }
      if (backend) {
        this._native.sessionSetRoute(this._handle, JSON.stringify({
          provider_kind_code: PROVIDERS[provider],
          protocol_kind_code: protocol,
          base_url: baseUrl,
          api_key: key,
          model: this.model,
          web_search: backend,
        }));
      }
    } catch (error) { this.close(); throw error; }
    runtime.sessions.add(this);
  }

  _dispatch(kind, a, b, index, runId, sessionId, hasDeadline, jobId) {
    if (kind === 'event') this._event(a, b);
    else if (kind === 'constraint_release') {
      this._constraintCallbacks.delete(a);
    } else if (kind === 'request_gate') {
      const finish = (status) => this._native.completeCall(this._handle, a, status, '');
      try {
        const callback = this._constraintCallbacks.get(b.constraintId);
        if (!callback) throw new Error('request gate context is unavailable');
        const allowed = callback(b);
        if (typeof allowed !== 'boolean') {
          if (allowed && typeof allowed.then === 'function') Promise.resolve(allowed).catch(() => {});
          throw new TypeError('requestGate must return a synchronous boolean');
        }
        finish(allowed ? 1 : 0, '');
      } catch (error) {
        if (this._active && this._active.runId === b.runId) this._active.error = this._active.error || error;
        else this._idleCallbackError = this._idleCallbackError || error;
        finish(2, '');
      }
    } else if (kind === 'pending_input') {
      const finish = (status) => this._native.completeCall(this._handle, a, status, '');
      try {
        const pending = this._hasPendingInput(b);
        if (typeof pending !== 'boolean') throw new TypeError('hasPendingInput must return a boolean');
        finish(pending ? 1 : 0, '');
      } catch (error) {
        if (this._active && !this._active.error) this._active.error = error;
        finish(2, '');
      }
    }
    else if (kind === 'run_thread_hold') {
      try {
        this._runThreadHook(b);
      } catch (error) {
        if (this._active && !this._active.error) this._active.error = error;
      }
      this._native.completeCall(this._handle, a, 0, '');
    } else if (kind === 'timeout') {
      const calls = this._jobCalls.has(a) ? this._jobCalls : this._active?.calls;
      if (calls) {
        calls.get(a)?.abort(new DOMException('Request timed out', 'TimeoutError'));
        calls.delete(a);
        if (b) abortCalls(calls);
      }
    } else if (kind === 'compact') {
      const { resolve, reject } = this._compact;
      this._compact = null;
      if (a.status) reject(new AgentCoreError('session.compact', a.status, a.statusName, a.diagnostic));
      else resolve({ outcome: ['compacted', 'no_change', 'degraded', 'aborted'][a.outcomeCode - 1],
        beforeContextTokens: a.beforeContextTokens, afterContextTokens: a.afterContextTokens, usage: a.usage });
    } else if (kind === 'done') this._done(a);
    else if (kind === 'ui' || kind === 'tool') {
      // A background sub-agent's call belongs to its job, whatever Run is active.
      const active = jobId ? null : this._active;
      if (!jobId && (!active || active.runId !== runId || active.abortRequested)) return;
      const calls = jobId ? this._jobCalls : active.calls;
      const controller = new AbortController();
      calls.set(a, controller);
      const finish = (status, text) => {
        if (!calls.has(a) || (active && this._active !== active) || !this._handle) return false;
        if (this._native.completeCall(this._handle, a, status, text) === false) {
          if (!hasDeadline) {
            calls.delete(a);
            controller.abort(new DOMException('Call closed', 'AbortError'));
          }
          return false;
        }
        calls.delete(a);
        return true;
      };
      if (kind === 'ui') return this._uiRequest(finish, b, active, controller.signal);
      const hostTool = this.runtime.hostTools[index];
      const context = { sessionId, runId, jobId: jobId || null, callId: a, signal: controller.signal };
      const execute = async () => {
        const args = JSON.parse(b || '{}');
        if (hostTool.mediaType !== undefined) {
          await hostTool.handler(args, context, streamSink(this, calls, context));
          return '';
        }
        const value = await hostTool.handler(args, context);
        if (context.signal.aborted) return '';
        return typeof value === 'string' ? value : toJson(value, hostTool.name + ' result');
      };
      execute().then(text => finish(HOST_OK, text), error => {
        try {
          if (error instanceof ToolError && typeof error.message === 'string') return finish(error.status, error.message);
        } catch {}
        finish(HOST_FAILED, errorText(error));
      });
    }
  }

  _event(json, isRunEvent) {
    const active = isRunEvent ? this._active : null;
    let event;
    try {
      event = JSON.parse(json);
    } catch (error) {
      if (active && !active.error) active.error = error;
      this.abort();
      return;
    }
    const keys = Object.keys(event);
    if (active && keys.length === 1) active.state.observe(keys[0], event[keys[0]]);
    for (const listener of [this._onEvent, active && active.onEvent]) {
      if (!listener) continue;
      try {
        listener(event);
      } catch (error) {
        // A broken listener must not poison the Session: stop the Run and
        // reject its Promise once AgentCore has returned.
        if (active) {
          if (!active.error) active.error = error;
          this.abort();
        }
      }
    }
  }

  async _uiRequest(finish, json, active, signal) {
    let request;
    try {
      const data = JSON.parse(json);
      request = 'ask_question' in data
        ? new UiRequest('ask_question', { questions: data.ask_question }, signal)
        : new UiRequest('permission', data.permission || data, signal);
    } catch (error) {
      return finish(UI_UNAVAILABLE, '');
    }
    try {
      const answer = await this._onUiRequest(request);
      if (signal.aborted) return;
      if (answer === UI_CANCELLED || answer === UI_UNRENDERABLE) return finish(answer, '');
      if (answer == null) return finish(UI_UNAVAILABLE, '');
      finish(UI_ANSWERED, toJson(answer, 'onUiRequest answer'));
    } catch (error) {
      if (finish(UI_UNAVAILABLE, '') && active && !active.error) active.error = error;
    }
  }

  _done(outcome) {
    const active = this._active;
    this._active = null;
    if (!active) return;
    abortCalls(active.calls);
    if (active.error) return active.reject(active.error);
    if (outcome.status !== 0) {
      return active.reject(new AgentCoreError('session.run_input', outcome.status, outcome.statusName, outcome.diagnostic));
    }
    active.resolve({
      runId: active.runId,
      text: active.state.finalText,
      stopReason: STOP_REASONS[outcome.stopReasonCode] || String(outcome.stopReasonCode),
      turns: outcome.turns,
      toolCalls: outcome.toolCalls,
      checkpointOutcome: CHECKPOINT_OUTCOMES[outcome.checkpointOutcomeCode] || String(outcome.checkpointOutcomeCode),
      compactionRecommended: outcome.compactionRecommended,
      durableUsageBytes: outcome.durableUsageBytes,
      requiredCheckpointBytes: outcome.requiredCheckpointBytes,
      usage: active.state.usage,
      segments: active.state.segments,
      inputAccepted: outcome.inputAccepted,
      inputAdopted: outcome.inputAdopted,
      modelError: active.state.modelError,
      transcriptOutcome: TRANSCRIPT_OUTCOMES[outcome.transcriptOutcomeCode] || String(outcome.transcriptOutcomeCode),
      transcriptError: Object.hasOwn(TRANSCRIPT_ERRORS, outcome.transcriptErrorCode)
        ? TRANSCRIPT_ERRORS[outcome.transcriptErrorCode]
        : String(outcome.transcriptErrorCode),
    });
  }

  /**
   * Run one prompt to completion. Every request is sent once more by itself
   * when its stream breaks off without an answer before any tool call started;
   * `streamRetryBudget` (0 to 8, default 0) is how many more times the Run may
   * send a request again after that. Each retry of an attempt that showed
   * output ends its segment `discarded`, takes back its thinking with a
   * `thinking_discarded` event and is announced by `retry_notice`.
   * @returns {Promise<{runId: bigint, text: string, stopReason: string, turns: number, toolCalls: number, usage: object, segments: object[]}>}
   */
  run(prompt, options = {}) {
    return this._runInput(prompt, RUN_INPUT_TEXT, options).result;
  }

  continueHistory(options = {}) {
    return this._runInput('', RUN_INPUT_CONTINUE_HISTORY, options).result;
  }

  _runInput(prompt, kindCode, { maxTurns, streamRetryBudget = 0, onEvent, constraints, requestGate, contextBlocks = [],
    runId: requestedId, timeContext = 'system', utcOffsetMinutes = 0 } = {}) {
    const refuse = (error) => ({ run: null, result: Promise.reject(error) });
    let input;
    let blocks;
    try {
      input = runInput(prompt, kindCode);
      blocks = copyContextBlocks(contextBlocks);
    } catch (error) {
      return refuse(error);
    }
    if (this._idleCallbackError) {
      const error = this._idleCallbackError; this._idleCallbackError = null;
      return refuse(error);
    }
    if (!this._handle) return refuse(new Error('session is closed'));
    if (this._compact) return refuse(new Error('compaction in progress'));
    if (this._active) return refuse(new Error('a Run is already active on this session'));
    if (this._nextRunId >= 2n ** 64n) return refuse(new RangeError('the session has used its last Run id'));
    const turns = maxTurns === undefined ? DEFAULT_MAX_TURNS : Number(maxTurns);
    if (!Number.isInteger(turns) || turns < 1 || turns > MAX_TURNS) {
      return refuse(new RangeError(`maxTurns must be between 1 and ${MAX_TURNS}`));
    }
    const budget = Number(streamRetryBudget);
    if (!Number.isInteger(budget) || budget < 0 || budget > MAX_STREAM_RETRY_BUDGET) {
      return refuse(new RangeError(`streamRetryBudget must be between 0 and ${MAX_STREAM_RETRY_BUDGET}`));
    }
    let run = null;
    const result = new Promise((resolve, reject) => {
      const timeCode = ['system', 'utc_offset', 'off'].indexOf(timeContext);
      if (timeCode < 0) throw new TypeError('invalid timeContext');
      const runId = requestedId === undefined ? this._nextRunId : integer64(requestedId, false);
      if (runId < this._nextRunId) throw new RangeError('runId must be positive and strictly increasing');
      let json;
      let token = 0;
      if (constraints != null || requestGate != null) {
        if (constraints != null && (typeof constraints !== 'object' || Array.isArray(constraints))) throw new TypeError('constraints must be an object');
        if (requestGate != null && typeof requestGate !== 'function') throw new TypeError('requestGate must be a function');
        json = JSON.stringify(constraints || {});
      }
      if (requestGate) { token = this._nextConstraintId++; this._constraintCallbacks.set(token, requestGate); }
      this._nextRunId = runId + 1n;
      run = {
        runId, nextInputId: 1n, state: new RunState(), onEvent, resolve, reject, error: null,
        abortRequested: false, started: false, calls: new Map(),
      };
      this._active = run;
      // Start natively once the caller's synchronous code has run, so an abort
      // made right after run() or stream() ends the Run before AgentCore sees it.
      queueMicrotask(() => this._startRun(run, input, {
        constraints: json, constraintId: token, turns, budget, timeCode, utcOffsetMinutes, blocks,
        hold: typeof this._runThreadHook === 'function' ? 1 : 0,
      }));
    });
    return { run, result };
  }

  _startRun(active, input, options) {
    if (active.abortRequested || !this._handle) {
      if (options.constraintId) this._constraintCallbacks.delete(options.constraintId);
      if (!this._handle) {
        this._active = null;
        active.reject(new Error('session is closed'));
        return;
      }
      this._done({
        status: 0, statusName: 'OK', stopReasonCode: STOP_ABORTED, turns: 0, toolCalls: 0, inputAccepted: 0,
        inputAdopted: 0, transcriptOutcomeCode: 0, transcriptErrorCode: 0, checkpointOutcomeCode: 0,
        compactionRecommended: false, durableUsageBytes: 0n, requiredCheckpointBytes: 0n, diagnostic: '',
      });
      return;
    }
    active.started = true;
    try {
      this._native.sessionRun(this._handle, active.runId, input, options);
    } catch (error) {
      if (options.constraintId) this._constraintCallbacks.delete(options.constraintId);
      this._active = null;
      active.reject(error);
    }
  }

  /** Run `prompt` and iterate over its events; `stream.result` resolves to the RunResult. */
  stream(prompt, options = {}) {
    const queue = [];
    let wake = null;
    let finished = false;
    let failure = null;
    const push = (event) => {
      queue.push(event);
      if (wake) { wake(); wake = null; }
    };
    const started = this._runInput(prompt, RUN_INPUT_TEXT, { ...options, onEvent: push });
    const result = started.result.then(
      (value) => { finished = true; if (wake) wake(); return value; },
      (error) => { finished = true; failure = error; if (wake) wake(); throw error; },
    );
    result.catch(() => {});
    return {
      result,
      abort: (reason) => this._abortRun(started.run, reason),
      async *[Symbol.asyncIterator]() {
        while (true) {
          if (queue.length) { yield queue.shift(); continue; }
          if (finished) break;
          await new Promise((resolve) => { wake = resolve; });
        }
        if (failure) throw failure;
      },
    };
  }

  /** Ask the active Run to stop; it settles with stopReason 'aborted'. */
  abort(reason) {
    const latest = this._nextRunId - 1n;
    return this._abortRun(this._active ?? (latest > 0n ? { runId: latest } : null), reason);
  }

  _abortRun(run, reason) {
    const code = typeof reason === 'number' ? reason : ABORT_USER_REQUEST;
    if (code !== ABORT_USER_REQUEST && code !== ABORT_TIMEOUT) throw new RangeError('reason must be ABORT_USER_REQUEST or ABORT_TIMEOUT');
    if (!this._handle) return 'INVALID_STATE';
    if (!run) return 'STALE_RUN';
    if (run !== this._active) {
      try {
        return this._native.sessionAbort(this._handle, run.runId, code);
      } catch (error) {
        return error.code;
      }
    }
    run.abortRequested = true;
    if (!run.started) return 'OK';
    const answered = [];
    const status = this._native.sessionAbort(this._handle, run.runId, code, answered);
    abortCalls(run.calls, answered);
    // The addon sends it again once the Run is admitted.
    return status === 'STALE_RUN' ? 'OK' : status;
  }

  abortShell(operationId) {
    this._native.sessionAbortShell(this._handle, operationId);
  }

  /** Hand the active Run more user text; returns its acceptance sequence. */
  submit(text, { inputId } = {}) {
    if (!this._active) throw new Error('no active Run');
    const active = this._active;
    const value = String(text);
    const id = integer64(inputId === undefined ? active.nextInputId : inputId, false);
    const sequence = this._native.sessionSubmit(this._handle, active.runId, id, value);
    if (id >= active.nextInputId) active.nextInputId = id + 1n;
    return sequence;
  }

  /**
   * Replace the provider credential in place (AgentCore Revision 25). Every
   * request sent afterwards uses it: the next turn of a Run already going, a
   * retry, a compaction, a Skill, a request still waiting for a connection. A
   * request already sent keeps the old key. Callable from this Session's own tool and
   * UI handlers. 1 to 16384 bytes of printable ASCII; anything else throws and
   * keeps the previous key.
   */
  updateCredential(apiKey) {
    this._native.sessionUpdateCredential(this._handle, String(apiKey));
  }

  describe() {
    const description = JSON.parse(this._native.sessionDescribe(this._handle));
    description.goal = this.getGoal();
    return description;
  }

  getGoal() {
    return JSON.parse(this._native.getGoal(this._handle)).goal;
  }

  updateMcpSelection(selectors) {
    this._requireIdle();
    this._native.updateMcpSelection(this._handle, mcp.selection(selectors));
  }

  describeTeam() {
    return JSON.parse(this._native.describeTeam(this._handle)).team;
  }

  pollTeam() {
    return JSON.parse(this._native.pollTeam(this._handle)).input;
  }

  setGoal(objective, tokenBudget = 0n) {
    this._requireIdle();
    if (typeof objective !== 'string') throw new TypeError('objective must be a string');
    this._native.setGoal(this._handle, { objective: Buffer.from(objective), tokenBudget: integer64(tokenBudget, false) });
  }

  updateGoal({ objective, tokenBudget, action }) {
    this._requireIdle();
    const fields = (objective !== undefined ? 1 : 0) | (tokenBudget !== undefined ? 2 : 0) | (action !== undefined ? 4 : 0);
    const actionCode = ['pause', 'activate', 'complete', 'block'].indexOf(action) + 1;
    if (!fields || (objective !== undefined && typeof objective !== 'string') || (action !== undefined && !actionCode))
      throw new TypeError('invalid goal update');
    this._native.updateGoal(this._handle, { fields, objective: Buffer.from(objective ?? ''),
      tokenBudget: integer64(tokenBudget === undefined ? 0n : tokenBudget, false), action: actionCode });
  }

  clearGoal() {
    this._requireIdle();
    this._native.clearGoal(this._handle);
  }

  continueGoal(options) {
    return this.run({ kind: 'goal_continuation' }, options);
  }

  runSkill(input, options) {
    return this.run({ ...input, kind: 'skill' }, options);
  }

  bindPolicy(catalog, grantedSkillIds) {
    this._requireIdle();
    const grants = copyGrants(grantedSkillIds);
    this._native.bindPolicy(this._handle, { grants, catalog: catalog === null ? null : this.runtime._catalogHandle(catalog) });
  }

  exportCheckpoint({ limits } = {}) {
    if (this._active) throw busyError();
    return this._native.sessionExportCheckpoint(this._handle, copyCheckpointLimits(limits));
  }

  exportState({ limits } = {}) {
    if (this._active) throw busyError();
    return this._native.sessionExportState(this._handle, copyCheckpointLimits(limits));
  }

  _requireIdle() {
    if (!this._handle) throw new Error('session is closed');
    if (this._active) throw busyError();
    if (this._compact) throw Object.assign(new Error('compaction in progress'), { code: 'BUSY' });
  }

  setPromptProfile(profile) {
    if (this._active) throw busyError();
    this._native.sessionSetPromptProfile(this._handle, profile === null ? null : copyPromptProfile(profile));
  }

  updatePermissionRules({ allow = [], ask = [], deny = [] }) {
    this._requireIdle();
    this._native.sessionUpdatePermissionRules(this._handle, { allow, ask, deny });
  }

  async compact({ compactId } = {}) {
    this._requireIdle();
    const id = integer64(compactId === undefined ? this._nextCompactId : compactId, false);
    return new Promise((resolve, reject) => {
      this._compact = { id, resolve, reject };
      try {
        this._native.sessionCompact(this._handle, id);
        if (id >= this._nextCompactId) this._nextCompactId = id + 1n;
      }
      catch (error) { this._compact = null; reject(error); }
    });
  }

  async abortCompact() {
    const operation = this._compact;
    while (operation && operation === this._compact) {
      try { this._native.sessionAbortCompact(this._handle, operation.id); return; }
      catch (error) {
        if (error.code === 'TOO_LATE') return;
        if (error.code !== 'INVALID_ARGUMENT') throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 1));
    }
  }

  renameSession(customTitle) {
    if (typeof customTitle !== 'string') throw new TypeError('customTitle must be a string');
    return JSON.parse(this._native.sessionRenameSession(this._handle, JSON.stringify({ custom_title: customTitle })));
  }

  handoff(request) {
    return JSON.parse(this._native.sessionHandoff(this._handle, toJson(request, 'handoff request')));
  }

  setRunPolicy(policy) {
    return JSON.parse(this._native.sessionSetRunPolicy(this._handle, toJson(policy, 'Run policy')));
  }

  pollEvents() {
    this._native.sessionPollEvents(this._handle);
  }

  appendInput(input) {
    this._native.sessionAppendInput(this._handle, typeof input === 'string' ? input : inputParts(input));
  }

  stopBackgroundWork() {
    this._native.sessionStopBackground(this._handle);
    abortCalls(this._jobCalls, undefined, 'Background jobs stopped');
  }

  abortTeamworkInterview(runId) {
    this._native.sessionAbortTeamworkInterview(this._handle, JSON.stringify({ run_id: runId }));
  }

  listJobs() {
    return JSON.parse(this._native.sessionListJobs(this._handle));
  }

  listTasks() {
    return JSON.parse(this._native.sessionListTasks(this._handle));
  }

  setModel(model) {
    if (this._compact) throw new Error('compaction in progress');
    this._native.sessionSetModel(this._handle, model);
    this.model = model;
  }

  setPermissionMode(mode) {
    if (this._compact) throw new Error('compaction in progress');
    const permissionCode = permissionModeCode(mode);
    if (permissionCode === null) throw new Error(`permissionMode must be one of ${Object.keys(PERMISSION_MODES).join(', ')}`);
    this._native.sessionSetPermissionMode(this._handle, permissionCode);
  }

  /**
   * Drop the user message at `position` and everything after it (AgentCore
   * Revision 27): the next Run takes its place, after exactly the context that
   * preceded it. `position` counts the full history from 1, as
   * `describe().conversation.message_count` counts, so a Run's own message is
   * `message_count + 1` read just before it. Only the Conversation changes;
   * files and other effects of the dropped turns stay. A refused position
   * throws with code `NOT_USER_MESSAGE`, `MESSAGE_POSITION_OUT_OF_RANGE` or
   * `MESSAGE_POSITION_COMPACTED` and changes nothing.
   */
  rewindToUserMessage(position) {
    if (this._compact) throw new Error('compaction in progress');
    if (Number.isSafeInteger(position)) position = BigInt(position);
    if (typeof position !== 'bigint' || position < 1n) throw new TypeError('position must be a positive integer');
    this._native.sessionRewindToUserMessage(this._handle, position);
  }

  async stopBackgroundWorkAsync() {
    if (!this._handle) return;
    await this._native.sessionStopBackgroundAsync(this._handle);
    abortCalls(this._jobCalls, undefined, 'Background jobs stopped');
    this._constraintCallbacks.clear();
  }

  async closeAsync() {
    if (!this._handle) return;
    if (this._active && !this._active.started) throw new Error('a Run is active on this session');
    await this._native.sessionDestroyAsync(this._handle);
    this._handle = null;
    abortCalls(this._jobCalls, undefined, 'Session closed');
    this._constraintCallbacks.clear();
    this.runtime.sessions.delete(this);
  }

  close() {
    if (!this._handle) return;
    if (this._active && !this._active.started) throw new Error('a Run is active on this session');
    this._native.sessionDestroy(this._handle);
    this._constraintCallbacks.clear();
    this._handle = null;
    abortCalls(this._jobCalls, undefined, 'Session closed');
    this.runtime.sessions.delete(this);
  }
}

module.exports = {
  ABI_REVISION,
  ABORT_TIMEOUT,
  ABORT_USER_REQUEST,
  AgentCoreError,
  BUILTIN_TOOLS,
  DEFAULT_TOOLS,
  HOST_FAILED,
  HOST_REJECTED,
  UI_CANCELLED,
  UI_UNRENDERABLE,
  Runtime,
  Session,
  ToolError,
  UiRequest,
  candidateLibraryPaths,
  PERMISSION_MODE_NAMES,
  permissionModeCode,
  tool,
  streamTool,
};
