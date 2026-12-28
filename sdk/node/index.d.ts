// Type declarations for the `metacodes` Node package (index.js).

export const ABI_REVISION: number;
export const ABORT_USER_REQUEST: 1;
export const ABORT_TIMEOUT: 2;
export const PERMISSION_MODE_NAMES: Readonly<Record<number, string>>;
export function permissionModeCode(name: string): number | null;
export const BUILTIN_TOOLS: readonly string[];
export const DEFAULT_TOOLS: readonly ['Read', 'Glob', 'Grep'];

/** One AgentCore observation event: a single key (the tag) and its payload. */
export type AgentEvent = Record<string, unknown> & {
  teamwork_snapshot?: TeamworkSnapshot;
  teamwork_event?: { change: TeamworkChange; snapshot: TeamworkSnapshot };
  request_overrides_unsent?: RequestOverridesUnsent;
  session_title_updated?: SessionTitleUpdated;
};
export interface SessionTitleUpdated {
  session_id: string;
  title: string;
  display_label: string;
  title_source: 'user' | 'auto' | 'guess';
  usage?: {
    input_tokens: number;
    output_tokens: number;
    cost_usd: number;
  };
}
export interface RequestOverridesUnsent {
  fields: Array<'temperature' | 'top_p' | 'prompt_cache_key' | 'parallel_tool_calls' | 'response_format'>;
  protocol: 'anthropic_messages' | 'openai_chat' | 'openai_responses' | 'gemini_generate_content' | 'bedrock_converse';
  message: string;
}
export interface TeamworkSnapshot {
  run_id: string;
  goal: string;
  phase: string;
  done: number;
  total: number;
  seats: Array<{ id: string; role: string; harness: string; status: string }>;
  budget: { cap_usd: number; spent_usd: number };
  audit: { used: number; max: number; last: string | null };
  candidates: Array<{ candidate: number; status: string }>;
}
export type TeamworkChange =
  | { kind: 'seat'; seat: string; from: string | null; to: string }
  | { kind: 'phase'; from: string; to: string };
export type InputPart = { kind: 'text'; text: string } | { kind: 'image'; mediaType: string; data: string };

export interface ToolCallContext {
  sessionId: string;
  /** The Run that made the call; for a background sub-agent, the Run that started its job. */
  runId: bigint;
  /** The background sub-agent job making the call, as `listJobs()` reports it; null on the Run's own path. */
  jobId: string | null;
  callId: bigint;
  signal: AbortSignal;
}

export interface Tool<Args = Record<string, unknown>> {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  timeoutMs?: number;
  abortOnTimeout?: boolean;
  handler: (args: Args, context: ToolCallContext) => unknown | Promise<unknown>;
}

export function tool<Args = Record<string, unknown>>(spec: {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  timeoutMs?: number;
  abortOnTimeout?: boolean;
  handler: (args: Args, context: ToolCallContext) => unknown | Promise<unknown>;
}): Tool<Args>;

export interface StreamTool<Args = Record<string, unknown>> extends Omit<Tool<Args>, 'handler'> {
  mediaType: 'text_utf8' | 'json' | 'binary';
  handler(args: Args, context: ToolCallContext, sink: { write(chunk: Buffer | string): Promise<void> }): void | Promise<void>;
}

export function streamTool<Args = Record<string, unknown>>(
  spec: Omit<StreamTool<Args>, 'description' | 'inputSchema'> & { description?: string; inputSchema?: Record<string, unknown> }
): StreamTool<Args>;

export const HOST_FAILED: 1;
export const HOST_REJECTED: 2;
export const UI_CANCELLED: 3;
export const UI_UNRENDERABLE: 4;

export class ToolError extends Error {
  constructor(message?: string, options?: { cause?: unknown } | typeof HOST_FAILED | typeof HOST_REJECTED);
  readonly status: typeof HOST_FAILED | typeof HOST_REJECTED;
}

export type UiAnswer = object | typeof UI_CANCELLED | typeof UI_UNRENDERABLE | null | undefined;

export class UiRequest {
  readonly signal: AbortSignal;
  readonly kind: 'permission' | 'ask_question';
  readonly data: Record<string, any>;
  readonly reason: string | undefined;
  readonly toolServer: string | undefined;
  allowOnce(): object;
  allowSession(): object;
  denyOnce(): object;
  denySession(): object;
  allowTool(): object;
  denyTool(): object;
  answer(...values: string[][]): object;
}

/**
 * Why a Run stopped with `stopReason === 'api_error'`. `code` is the upstream's
 * identifier exactly as sent; the SDK attaches no meaning to it. `message` is
 * safe to display: redacted and bounded.
 */
export interface ModelError {
  run_id: number;
  category:
    | 'authentication' | 'permission' | 'payment_required' | 'not_found' | 'invalid_request'
    | 'context_window' | 'rate_limited' | 'overloaded' | 'server_error' | 'timeout'
    | 'connection' | 'stream_interrupted' | 'output_limit' | 'unknown';
  code: string | null;
  type: string | null;
  message: string;
  http_status: number | null;
  request_id: string | null;
  retry: 'retryable' | 'not_retryable' | 'unknown';
  retry_after_ms: number | null;
  attempts: number;
  truncated: boolean;
}

export interface ContextBlock {
  label: string;
  text: string;
}

export interface RunResult {
  runId: bigint;
  text: string;
  stopReason: string;
  turns: number;
  toolCalls: number;
  usage: {
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens: number;
    cache_creation_input_tokens: number;
  };
  segments: { disposition: string; group: number; text: string }[];
  inputAccepted: number;
  inputAdopted: number;
  /** Set exactly when the Run stopped on the model; null otherwise. */
  modelError: ModelError | null;
  transcriptOutcome: 'none' | 'written' | 'failed';
  transcriptError:
    | 'permission_denied' | 'no_space' | 'path_not_found'
    | 'path_too_long' | 'lock_busy' | 'out_of_memory' | 'io_error' | null;
  checkpointOutcome: 'none' | 'budget_exhausted' | 'resource_limit';
  compactionRecommended: boolean;
  durableUsageBytes: bigint;
  requiredCheckpointBytes: bigint;
}

export class AgentCoreError extends Error {
  readonly code: string;
  readonly status: number;
  readonly diagnostic: string;
  readonly failure?: { error: string; [key: string]: unknown };
  readonly refusal?: { error: string; [key: string]: unknown };
}

export type PromptProfileEntry =
  | { op: 'add'; id: string; text: string; order?: number; interpolate?: boolean }
  | { op: 'replace'; id: string; text: string; order?: 0; interpolate?: boolean }
  | { op: 'remove'; id: string; text?: ''; order?: 0; interpolate?: false };

export interface SkillInvocation {
  skillId: string;
  catalogRevision: string;
  values?: readonly string[];
}

export type RunInput = string | readonly InputPart[] | ({ kind: 'skill' } & SkillInvocation) | { kind: 'goal_continuation' } | { kind: 'continue_history' };

export interface DurableBudget {
  hardBytes: number | bigint;
  softBytes: number | bigint;
  inputCapBytes: number | bigint;
  providerRequestCapBytes: number | bigint;
  providerResultCapBytes: number | bigint;
  toolResultCapBytes: number | bigint;
  mcpResultCapBytes: number | bigint;
  auditReserveBytes: number | bigint;
  terminalReserveBytes: number | bigint;
}

export interface CompactResult {
  outcome: 'compacted' | 'no_change' | 'degraded' | 'aborted';
  beforeContextTokens: bigint;
  afterContextTokens: bigint;
  usage: {
    input_tokens: bigint;
    output_tokens: bigint;
    cache_read_input_tokens: bigint;
    cache_creation_input_tokens: bigint;
  };
}

export interface ModelCapability {
  model: string;
  imageInput?: boolean;
  maxInputTokens?: number;
  maxTokens?: number;
}

export interface WebSearchBackend {
  baseUrl: string;
  model?: string;
  apiKey?: string;
  authScheme?: string;
}

export interface SessionOptions {
  mcpSelection?: readonly McpSelector[];
  team?: TeamConfig;
  skillCatalog?: SkillCatalog;
  skillPolicy?: readonly string[];
  durableBudget?: DurableBudget;
  runJournalMode?: 'ephemeral' | 'durable_workspace';
  provider?: 'anthropic' | 'openai' | 'gemini' | 'bedrock';
  apiKey?: string;
  /** Full endpoint; empty means the provider's official one. */
  baseUrl?: string;
  workspace?: string;
  workspaceHome?: string;
  newSessionId?: string;
  /** Opens this saved session of `workspace` instead of a fresh one; implies `persistTranscript`. */
  savedSessionId?: string;
  initialGoalJson?: string;
  persistTranscript?: boolean;
  autoTitle?: boolean;
  syncGate?: boolean;
  diagnosticEvents?: boolean;
  extendedEvents?: boolean;
  backgroundHostTools?: boolean;
  hasPendingInput?: (run: { sessionId: string; runId: bigint }) => boolean;
  tools?: string[];
  permissionMode?: 'default' | 'acceptEdits' | 'accept_edits' | 'accept-edits' | 'auto' | 'dontAsk' | 'dont_ask' | 'dont-ask' | 'bypassPermissions' | 'bypass_permissions' | 'bypass-permissions' | 'prompt' | 'bypass' | 'full_access' | 'full-access';
  shell?: 'disabled' | 'sandboxed' | 'unrestricted';
  openaiProtocol?: 'chat_completions' | 'responses';
  allow?: string[];
  ask?: string[];
  deny?: string[];
  modelCapabilities?: readonly ModelCapability[];
  /** Edits to the named sections of the system prompt, in order. */
  promptProfile?: readonly PromptProfileEntry[] | null;
  webSearch?: WebSearchBackend;
  onEvent?: (event: AgentEvent) => void;
  onUiRequest?: (request: UiRequest) => UiAnswer | Promise<UiAnswer>;
  uiTimeoutMs?: number;
}

export interface Checkpoint {
  data: Uint8Array;
  checkpointGeneration: bigint;
  /** SHA-256 of the checkpoint, in hex. */
  digest: string;
}

/** What `runtime.session()` takes, without what the checkpoint itself holds. */
export type RestoreOptions = Pick<SessionOptions,
  | 'provider' | 'apiKey' | 'baseUrl' | 'workspace' | 'workspaceHome'
  | 'diagnosticEvents' | 'extendedEvents' | 'backgroundHostTools' | 'hasPendingInput' | 'tools' | 'permissionMode'
  | 'shell' | 'openaiProtocol' | 'allow' | 'ask' | 'deny' | 'modelCapabilities' | 'webSearch' | 'onEvent' | 'onUiRequest'
  | 'uiTimeoutMs' | 'durableBudget' | 'runJournalMode' | 'mcpSelection' | 'team' | 'skillCatalog' | 'skillPolicy'
> & { checkpoint: Uint8Array; limits?: CheckpointLimits };

export type RestoreReport = Record<string, unknown> & {
  health: 'complete' | 'degraded';
  session_id: string;
  checkpoint_generation: number;
};

export interface RunConstraints {
  policy?: Record<string, unknown> | null;
  journal?: boolean | null;
  project_rules?: boolean | null;
  progress_updates?: boolean | null;
  allowed_tools?: string[] | null;
}

export interface RequestBound {
  sessionId: string;
  runId: bigint;
  maxInputTokens: bigint;
  maxOutputTokens: bigint;
}

export interface RunOptions {
  constraints?: RunConstraints | null;
  requestGate?: ((bound: RequestBound) => boolean) | null;
  runId?: number | bigint;
  timeContext?: 'system' | 'utc_offset' | 'off';
  utcOffsetMinutes?: number;
  contextBlocks?: readonly ContextBlock[];
  maxTurns?: number;
  /** Revision 28: re-issues after a broken-off stream, beyond each request's own one (#461), 0 to 8 (default 0). */
  streamRetryBudget?: number;
  onEvent?: (event: AgentEvent) => void;
}

export type AbortReason = typeof ABORT_USER_REQUEST | typeof ABORT_TIMEOUT;
export type AbortStatus = 'OK' | 'STALE_RUN' | 'TOO_LATE' | 'INVALID_STATE' | 'BUSY' | 'SESSION_HANDOFF_IN_PROGRESS';

export interface EventStream extends AsyncIterable<AgentEvent> {
  result: Promise<RunResult>;
  abort(reason?: AbortReason | object): AbortStatus;
}

export interface SessionDescription extends Record<string, unknown> {
  mcp: { selection_fingerprint: string; tools: { model_name: string; namespace: string; canonical_name: string;
    server_binding_identity: string; schema_fingerprint: string; permission_binding: string; negotiated_protocol: string }[] };
  goal: Goal | null;
  session_id: string;
  model: string;
  max_input_tokens?: number;
  max_tokens?: number;
  per_result_bytes?: number;
  per_turn_bytes?: number;
  last_run_id: number;
  last_compact_id: number;
  checkpoint_generation: number;
  policy_generation: number;
  catalog_generation: number;
  conversation: { message_count: number; compact_boundary: number };
  artifacts?: { root: string | null; earlier_root: string | null };
}

export interface CheckpointLimits {
  hardBytes?: number | bigint;
  maxSectionBytes?: number | bigint;
  maxStringBytes?: number | bigint;
  maxMessages?: number | bigint;
  maxBlocksPerMessage?: number | bigint;
  chunkBytes?: number;
}

export class Session {
  updateMcpSelection(selectors: readonly McpSelector[]): void;
  describeTeam(): TeamDescription | null;
  pollTeam(): string | null;
  /** The library's report on a session `restoreSession()` made; null for any other. */
  readonly restoreReport: RestoreReport | null;
  exportCheckpoint(options?: { limits?: CheckpointLimits }): Checkpoint;
  exportState(options?: { limits?: CheckpointLimits }): Checkpoint;
  readonly runtime: Runtime;
  model: string;
  run(prompt: RunInput, options?: RunOptions): Promise<RunResult>;
  runSkill(input: SkillInvocation, options?: RunOptions): Promise<RunResult>;
  continueGoal(options?: RunOptions): Promise<RunResult>;
  bindPolicy(catalog: SkillCatalog | null, grantedSkillIds: readonly string[]): void;
  getGoal(): Goal | null;
  setGoal(objective: string, tokenBudget?: number | bigint): void;
  updateGoal(changes: { objective?: string; tokenBudget?: number | bigint; action?: 'pause' | 'activate' | 'complete' | 'block' }): void;
  clearGoal(): void;
  stream(prompt: RunInput, options?: Omit<RunOptions, 'onEvent'>): EventStream;
  abort(reason?: AbortReason | object): AbortStatus;
  abortShell(operationId: number): void;
  submit(text: string, options?: { inputId?: number | bigint }): number;
  /** Revision 25: replace the provider credential in place, also mid-Run. */
  updateCredential(apiKey: string): void;
  describe(): SessionDescription;
  /** Replaces the prompt profile while no Run is active; null clears it. */
  setPromptProfile(profile: readonly PromptProfileEntry[] | null): void;
  updatePermissionRules(rules: Pick<SessionOptions, 'allow' | 'ask' | 'deny'>): void;
  compact(options?: { compactId?: number | bigint }): Promise<CompactResult>;
  abortCompact(): Promise<void>;
  renameSession(customTitle: string): Record<string, unknown>;
  handoff(request: Record<string, unknown>): Record<string, unknown>;
  setRunPolicy(policy: Record<string, unknown>): Record<string, unknown>;
  abortTeamworkInterview(runId: string): void;
  listJobs(): Record<string, unknown>;
  listTasks(): Record<string, unknown>;
  stopBackgroundWork(): void;
  stopBackgroundWorkAsync(): Promise<void>;
  closeAsync(): Promise<void>;
  pollEvents(): void;
  appendInput(input: string | readonly InputPart[]): void;
  continueHistory(options?: Omit<RunOptions, 'contextBlocks'>): Promise<RunResult>;
  setModel(model: string): void;
  setPermissionMode(mode: NonNullable<SessionOptions['permissionMode']>): void;
  /** Revision 27: drop the user message at a 1-based position and everything after it. */
  rewindToUserMessage(position: bigint | number): void;
  close(): void;
}

export interface RuntimeSettings {
  stateDir?: string;
  logLevel?: 'from_environment' | 'debug' | 'info' | 'warn' | 'error';
  logModules?: string;
  logFile?: string;
  logStderr?: 'allowed' | 'suppressed';
  installLayout?: 'development' | 'release';
  signalPolicy?: 'default' | 'sigpipe_ignored';
  telemetry?: 'off' | 'on';
  kgServiceExecutable?: string;
  writerProduct?: string;
  sessionsDir?: string;
  modelPrices?: readonly {
    model: string;
    inputPerMtok?: number;
    outputPerMtok?: number;
    cacheReadPerMtok?: number;
    cacheWritePerMtok?: number;
  }[];
}

export interface SavedSession {
  session_id: string;
  title: string;
  display_label: string;
  title_guess: string;
  auto_title: string;
  custom_title: string;
  title_source: 'user' | 'auto' | 'guess';
  model: string;
  created_at_ms: number;
  /** Past 2 ** 53, so a rounded number. */
  last_modified_ns: number;
  message_count: number;
  byte_size: number;
  archived: boolean;
  format_version: number;
  writer_product: string;
  creator_product: string;
  kernel_version: string;
}

export interface SessionOccupancy {
  session_id: string;
  exists: boolean;
  deleted: boolean;
  last_modified_ns?: number;
  [field: string]: unknown;
}

export type TranscriptBlock =
  | { type: 'text'; text: string; host_injected: boolean }
  | { type: 'tool_use'; id: string; name: string; input: string }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error: boolean }
  | { type: 'thinking'; thinking: string }
  | { type: 'image'; media_type: string; data: string }
  | { type: 'reasoning_item'; model: string };

export interface TranscriptPage {
  session_id: string;
  content_id: string;
  total: number;
  offset: number;
  next_offset: number | null;
  compact_boundary: number;
  compact_summary: string | null;
  messages: { index: number; role: string; origin: 'participant' | 'host'; blocks: TranscriptBlock[] }[];
}

export interface RuntimeOptions {
  settings?: RuntimeSettings;
  processPlugins?: readonly { root: string; layer: 'builtin' | 'personal' | 'project' | 'session' | 'managed' }[];
  enableTeams?: boolean;
  progressUpdates?: boolean;
  mcpServers?: readonly McpServer[];
  mcpCatalogLimits?: { maxServers: number; maxNamespaceBytes: number; maxIssues: number };
  tools?: string[];
  hostTools?: (Tool<any> | StreamTool<any>)[];
  library?: string;
  preview?: boolean;
  sessionsDir?: string;
}

export type TeamConfig = { role: 'lead'; teamName?: string } | {
  role: 'member'; teamName: string; memberName: string; leadSessionId: string; memberLease: string;
};

export interface TeamDescription {
  name: string;
  role: 'lead' | 'member';
  members: { name: string; session_id: string; lease_id: string; status: 'active' | 'idle' }[];
  pending_spawns: { name: string; prompt: string; agent_type: string | null; effort: string | null }[];
}

export interface McpSelector {
  serverBindingIdentity: string;
  toolName: string;
}

export interface McpExchangeOptions { timeoutMs: number; signal: AbortSignal }
export interface McpConnection {
  request(frame: string, options: McpExchangeOptions):
    { httpStatus?: number; body: string | Uint8Array } | Promise<{ httpStatus?: number; body: string | Uint8Array }>;
  requestToolStream(frame: string, options: McpExchangeOptions): AsyncIterable<Uint8Array> | Promise<AsyncIterable<Uint8Array>>;
  notify(frame: string, options: McpExchangeOptions): void | Promise<void>;
  close(): void | Promise<void>;
}

export type McpServer = {
  namespace: string;
  serverBindingIdentity: string;
  configurationFingerprint: string;
  protocolLimits?: { maxFrameBytes: number; maxTools: number; maxToolNameBytes: number; maxTextBytes: number;
    maxSchemaBytes: number; maxJsonDepth: number; maxJsonNodes: number; maxCursorBytes: number; maxVersions: number };
  timeoutMs?: number;
  negotiationPolicy?: 'auto' | 'modern_only' | 'legacy_only' | 'legacy_2025_06_only';
  clientName?: string;
  clientVersion?: string;
} & ({
  transport?: 'stdio'; command: string; args?: readonly string[]; cwd?: string; env?: Record<string, string>;
} | {
  transport: 'stdio' | 'streamable_http';
  open(context: { purpose: 'probe' | 'actual'; era: '2026-07-28' | '2025-11-25' | '2025-06-18'; timeoutMs: number }):
    McpConnection | Promise<McpConnection>;
});

export interface McpCatalog {
  schema: string;
  catalog_generation: number;
  catalog_fingerprint: string;
  servers: { server_binding_identity: string; namespace: string; negotiated_protocol: string; server_fingerprint: string;
    cache_scope: string; fresh: boolean; ttl_remaining_ms: number; tool_offset: number; tool_count: number }[];
  tools: { server_binding_identity: string; canonical_name: string; schema_fingerprint: string; permission_binding: string }[];
  issues: { issue_id: string; server_binding_identity: string; tool_name: string | null; kind: string; detail: string }[];
}

export interface Goal {
  id: string;
  objective: string;
  status: 'active' | 'paused' | 'blocked' | 'complete' | 'usage_limited' | 'budget_limited';
  token_budget: number | null;
  tokens_used: number;
  time_used_ms: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface SkillCatalogQuery {
  workspace?: string;
  workspaceHome?: string;
  workspaceEpoch?: string;
  defaultUserSourcePriority?: number;
  defaultWorkspaceSourcePriority?: number;
  additionalSources?: readonly { scope: 'user' | 'workspace'; root: string; sourceInstanceId: string; priority?: number }[];
}

export interface SkillCatalog {
  readonly schema: string;
  readonly catalog_scope_id: string;
  readonly catalog_revision: string;
  readonly health: 'healthy' | 'degraded';
  readonly skills: readonly {
    skill_id: string;
    skill_policy_key: string;
    invocation_name: string;
    display_name: string;
    description: string;
    content_revision: string;
    argument_schema: { schema: string; max_values: number; names: string[] };
    source: { provider_id: string; source_scope: 'user' | 'workspace'; source_instance_id: string; contribution_id: string };
  }[];
  readonly issues: readonly Record<string, unknown>[];
}

export class Runtime {
  applyMcpConfiguration(config: { desiredRevision: number | bigint; servers: readonly McpServer[] }):
    Promise<{ disposition: 'applied' | 'superseded' | 'rejected'; desiredRevision: bigint; activeRevision: bigint; catalogGeneration: bigint }>;
  listSessions(request: { cwd: string; scope?: string; query?: string; match_mode?: string; source?: string; sort?: string; include_archived?: boolean }):
    Promise<{ project_dir: string; sessions: SavedSession[] }>;
  resolveSessionId(request: { cwd: string; query?: string; latest?: boolean; include_archived?: boolean }): Promise<SavedSession>;
  readMessages(request: { cwd: string; session_id: string; offset?: number; limit?: number; include_image_data?: boolean }): Promise<TranscriptPage>;
  importSession(request: { cwd: string; source: string; path: string; report_id?: string; copy_id?: string }): Promise<SavedSession>;
  importProgress(request: { copy_id: string }): Promise<{ state: string } & Record<string, unknown>>;
  deleteSession(request: { cwd: string; session_id: string; expected_content_id?: string }):
    Promise<{ session_id: string; deleted: true; legacy_retained?: string }>;
  renameSession(request: { cwd: string; session_id: string; custom_title: string }): Promise<Record<string, unknown>>;
  setArchived(request: { cwd: string; session_id: string; archived: boolean }): Promise<{ session_id: string; archived: boolean }>;
  migrateSessions(request: { source_state_dir: string; legacy_blobs_only?: boolean; session_cwd_map?: { session_id: string; cwd: string }[]; dry_run?: boolean }):
    Promise<{ outcome: string } & Record<string, unknown>>;
  sessionOccupancy(request: { cwd: string; session_ids: string[] }): Promise<{ sessions: SessionOccupancy[] }>;
  requestHandoff(request: { cwd: string; session_id: string; action: 'request' | 'cancel'; request_id?: string }): Promise<{ outcome: string } & Record<string, unknown>>;
  describeDirectories(): Promise<Record<string, unknown>>;
  exportSession(request: { cwd: string; session_id: string; dest_dir: string }): Promise<{
    session_id: string; dest_dir: string; total_bytes: number;
    files: Array<{ name: string; bytes: number; masked_lines: number }>;
  }>;
  refreshMcp(): Promise<bigint>;
  connectConfigured(request: { workspace_root: string; cwd?: string; server?: string }): Record<string, unknown>;
  describeMcp(): McpCatalog;
  constructor(options?: RuntimeOptions);
  readonly tools: string[];
  readonly hostTools: (Tool<any> | StreamTool<any>)[];
  resolveWorkspaceSkillCatalog(query?: SkillCatalogQuery): SkillCatalog;
  releaseCatalog(catalog: SkillCatalog): void;
  session(model: string, options?: SessionOptions): Session;
  restoreSession(options: RestoreOptions): Session;
  close(): void;
}

export function candidateLibraryPaths(explicit?: string): string[];
