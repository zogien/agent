# AgentCore for Node.js and Electron

Install `@zogien/agent-sdk` with npm. Its optional platform dependency supplies
the Node-API 8 addon, AgentCore shared library and ripgrep for Windows, macOS
and GNU/Linux on x64 and ARM64. The host needs Node 18 or later or a compatible
Electron main process.

```js
const { Runtime } = require('@zogien/agent-sdk');

async function summarize(model) {
  const runtime = new Runtime({ tools: ['Read'] });
  try {
    const session = runtime.session(model, { provider: 'anthropic', workspace: '.' });
    return await session.run('Summarize the repository in three lines.');
  } finally {
    runtime.close();
  }
}
```

A Run that stops on the model resolves normally with `stopReason === 'api_error'`,
and `result.modelError` says why: `category`, `code` and `type` (the provider's,
verbatim), `message` (safe to display), `http_status`, `request_id`, `retry`
(`'retryable'`, `'not_retryable'` or `'unknown'`), `retry_after_ms` and
`attempts`. It is `null` on any other stop. The SDK attaches no meaning to
`code`; whether it means "add funds" is yours to decide.

`result.runId` is the id tool handlers see as `context.runId`.
`result.durableUsageBytes` is the size of the session's durable state after the
Run (`0n` when an abort ended the Run before it started), and
`result.compactionRecommended` says that it reached the soft limit.
When `stopReason` is `'checkpoint_budget_exhausted'` or
`'checkpoint_resource_limit'`, `result.checkpointOutcome` (`'budget_exhausted'`
or `'resource_limit'`, otherwise `'none'`) and `result.requiredCheckpointBytes`
say what did not fit.

Values that are `uint64_t` in the C ABI, such as Run ids and these two sizes, are
`bigint`. `JSON.stringify` throws on a `bigint`, so give it a replacer to store a
result:

```js
JSON.stringify(result, (key, value) => (typeof value === 'bigint' ? String(value) : value));
```

Events, `result.usage`, `result.modelError`, `describe()`, `getGoal()`,
`describeMcp()` and the saved-session results are JSON from the library, so the
integers in them are numbers: `BigInt(result.modelError.run_id) === result.runId`.

The API key comes from `apiKey`, else the provider's usual variable
(`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`), else
`METACODES_API_KEY`. `baseUrl` is the full endpoint; empty means the
provider's official one. A `baseUrl` ending in another protocol's endpoint
path than the one `provider` and `openaiProtocol` select, such as
`openaiProtocol: 'responses'` with `.../v1/chat/completions`, throws an
`Error` with `code` `INVALID_ARGUMENT` whose message names both protocols.

Preview features default to disabled. `new Runtime({ preview: true })`
opts in and includes the `ExecuteCode` JavaScript orchestration tool; Session
tool selection and ordinary permission checks still apply. Selecting
`ExecuteCode` with preview disabled is rejected. `preview: true` sets every `PREVIEW_*` bit. This requires AgentCore ABI revision 39.

Set `new Runtime({ progressUpdates: true })` to ask the model for a progress
note after at least three consecutive tool rounds and ten seconds without
visible model text. The next model request carries a `[progress update]`
reminder, at most twice per Run. The option defaults to `false`.

The default tools are `Read`, `Glob` and `Grep`. Pass `tools: ['Read']` for a read-only file viewer without a ripgrep dependency.

## Saved sessions

Supply an absolute state directory in `settings.stateDir`, or set
`METACODES_HOME` before creating the Runtime. Settings apply process-wide.
Pass them on the first Runtime. Later Runtimes can omit them or pass equal
settings. Different settings raise `AgentCoreError` with code `INVALID_ARGUMENT`,
and a field `settings` does not have throws a `TypeError`.
`settings.sessionsDir`, or `new Runtime({ sessionsDir })`, keeps saved sessions
apart from the state directory; `settings.writerProduct` names the product
recorded in each saved session.

```js
async function continueConversation(cwd, stateDir, model) {
  const runtime = new Runtime({ settings: { stateDir } });
  try {
    const options = { workspace: cwd, persistTranscript: true };
    const session = runtime.session(model, options);
    await session.run('Remember the current milestone.');
    const id = session.describe().session_id;
    session.close();

    const { sessions } = await runtime.listSessions({ cwd });
    const saved = sessions.find(entry => entry.session_id === id);
    const next = runtime.session(model, { workspace: cwd, savedSessionId: saved.session_id });
    return await next.run('What was the milestone?');
  } finally {
    runtime.close();
  }
}
```

`savedSessionId` opens that session under its own id and saves later runs to it; it
implies `persistTranscript`. The model and every other option come from the new
`session()` call. An id with no saved session for `workspace` throws with code
`INVALID_ARGUMENT`, and one that is open anywhere with `LOGICAL_SESSION_CONFLICT`.

The calls below run on a worker thread and return Promises. Each takes the
request of the `transcript` table in
[AGENTCORE_BINARY_ABI.md](https://github.com/zogien/agent/blob/main/doc/AGENTCORE_BINARY_ABI.md)
with its field names, and resolves to its result. A refusal's wire error is on
`error.refusal` and `error.failure`.

- `listSessions({ cwd })` also takes `query`, `include_archived` and the other
  filters. `cwd` is an absolute existing directory.
- `resolveSessionId({ cwd, query })` takes a whole ID or an exact title, and
  `{ cwd, latest: true }` finds the newest session.
- `readMessages({ cwd, session_id, offset, limit })` returns a page of messages,
  by default the first 100. It also reads a session that is open.
- `exportSession({ cwd, session_id, dest_dir })` writes masked session files to an
  existing absolute directory. Import its `transcript.jsonl` with
  `importSession({ cwd, source: 'metacodes', path, report_id })` to create a new
  session; `report_id` is optional, and `importProgress({ copy_id })` follows an
  import that was given a `copy_id`.
- `deleteSession({ cwd, session_id, expected_content_id })` deletes a session that
  is closed. The optional `expected_content_id` refuses the delete when the session
  changed since `readMessages` or `describe().transcript` reported that `content_id`.
- `renameSession({ cwd, session_id, custom_title })` and
  `setArchived({ cwd, session_id, archived })` change a saved session no process
  holds; an open one takes `session.renameSession(title)`.
- `migrateSessions({ source_state_dir, dry_run })` copies the sessions of another
  state directory, and `describeDirectories()` names the shared sessions directory.
- `sessionOccupancy({ cwd, session_ids })` reports who holds a session,
  `requestHandoff({ cwd, session_id, action: 'request' })` asks the holder to let go,
  and the holder answers through `session.handoff({ action: 'poll', … })`.

Create a persisted Session with `autoTitle: true` to have it titled after its
first answer; `extendedEvents` delivers `session_title_updated`. `syncGate: true`
opens a saved session that cannot change until
`session.handoff({ action: 'confirm_synced', content_id })`.

## Session configuration and input

Pass a section edit list as `promptProfile` when creating a Session. Each edit
names an `id` and an `op`. Use `add` for a new `host:<name>` section with
`text` and a signed `order`, `replace` for a built-in section's text, or
`remove` for a removable section. Set `interpolate: true` to expand
`{{model}}`, `{{workspace_root}}` and `{{platform}}`. A profile the library
refuses throws with code `INVALID_ARGUMENT` or `RESOURCE_LIMIT` and changes nothing.
The sections and the limits are in
[doc/AGENTCORE_BINARY_ABI.md](../../doc/AGENTCORE_BINARY_ABI.md#system-prompt-profiles-and-context-blocks).

```js
session.setPromptProfile([{ op: 'replace', id: 'metacodes:identity', text: 'You are a shopkeeper.' }]);
session.updatePermissionRules({ allow: ['Read'], ask: ['Write'], deny: ['Bash'] });
await session.run([
  { kind: 'text', text: 'Describe this image.' },
  { kind: 'image', mediaType: 'image/png', data: pngBytes.toString('base64') },
]);
```

Both setters require an idle Session. The next Run uses the new profile and
rules. A checkpoint preserves the profile. Pass `null` to `setPromptProfile`
to restore the kernel prompt. Each rules update replaces all three lists.
`run` and `stream` accept 1–64 ordered parts, the ones `appendInput()` takes. Image
data uses standard base64 with a limit of 5,000,000 encoded bytes per image.

Creation and restore both accept these host options.

- `modelCapabilities` takes entries such as `{ model: 'vision-model', imageInput: true }`.
  Set `imageInput: false` to reject image input. You can also declare
  `{ model: 'custom', maxInputTokens: 1000000, maxTokens: 32000 }`.
  Each entry needs an image declaration or a nonzero token limit. Limits are
  unsigned 32-bit integers. Set `maxInputTokens` to the provider's full context
  window (Anthropic's `max_input_tokens` in `/v1/models`). Set `maxTokens` to
  the maximum output so the kernel reserves reply space within that window.
  Omitting it uses the model or protocol default, which may reserve too little.
  If only separate input and output limits are published, use the input limit
  as the window. The reply reserve then gives a conservative input budget.
  Anthropic sends `maxTokens` as `max_tokens`. OpenAI-compatible routes use it
  for the local output reserve.
  `describe()` returns `max_input_tokens`, `max_tokens`, `per_result_bytes`
  and `per_turn_bytes`.
- `runJournalMode` defaults to `'ephemeral'`. Choose `'durable_workspace'` to write
  the Session's run journal below `workspaceHome`.
- `durableBudget` takes a complete byte budget. Supply `hardBytes`, `softBytes`,
  `inputCapBytes`, `providerRequestCapBytes`, `providerResultCapBytes`,
  `toolResultCapBytes`, `mcpResultCapBytes`, `auditReserveBytes` and
  `terminalReserveBytes` as unsigned bigints or safe integers. Omit the
  profile to use AgentCore defaults.

`webSearch` gives the built-in `WebSearch` tool a search backend of its own,
`{ baseUrl, model, apiKey, authScheme }`: `baseUrl` is the full Anthropic
Messages endpoint (https, or http on loopback). With it an OpenAI Chat
Completions, Responses, Gemini or Bedrock Session offers `WebSearch` too, and
every search goes to the backend; without it only an Anthropic Session offers
`WebSearch`. On the Session's own origin `model` and `apiKey` may be left out,
and the search follows the Session's model and credential; on another origin
both are required. `authScheme` takes the values `set_route`'s `auth_scheme`
takes; without it an own key is sent as `authorization: Bearer`. The Session
passes it to AgentCore with `set_route` right after creation, so it needs
`apiKey`. `describe().web_search` reports it without the key. Sub-agents
(`Task`, `Agent`, `TaskBatch`) search at the same backend; without `model`
they search with their own model.

```js
const session = runtime.session('gpt-5', {
  provider: 'openai',
  apiKey: process.env.OPENAI_API_KEY,
  webSearch: { baseUrl: 'https://search.example.com/v1/messages', model: 'search-model', apiKey: process.env.SEARCH_API_KEY },
});
```

`await session.compact()` summarizes eligible history on a separate thread.
Pass `{ compactId: 7 }` to choose the operation ID. AgentCore requires a
nonzero unsigned 64-bit ID greater than the last admitted compact ID. After
accepting 7, the next automatic compact uses 8.
The result contains `outcome` (`compacted`, `no_change`, `degraded` or `aborted`),
`beforeContextTokens`, `afterContextTokens` and provider `usage`.
All token counts are bigints. Call `await session.abortCompact()` to request
cancellation and await the original compact promise for the outcome.

## Tools written in JavaScript

```js
const { Runtime, tool } = require('@zogien/agent-sdk');
const lookupOrder = tool({
  name: 'lookup_order',
  description: 'Look up an order by id.',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  handler: async ({ id }) => ({ id, status: 'shipped' }),   // string or anything JSON-serialisable
});
const runtime = new Runtime({ tools: ['Read'], hostTools: [lookupOrder] });
```

Handlers may be async. A thrown error or rejected promise is returned to the
model as an ordinary tool error, `Name: message`, and the run goes on. So is a result
`JSON.stringify` cannot encode, such as a BigInt, a cycle or a function. An
`onUiRequest` answer that cannot be encoded is not answered: the run's promise
rejects with that error.

Import `ToolError`, `HOST_FAILED`, `HOST_REJECTED` and `UI_CANCELLED` alongside
`Runtime`. Use `throw new ToolError(text)`, which also takes `{ cause }`, to report
`HOST_FAILED` or
`throw new ToolError(text, HOST_REJECTED)` to report a rejection.
These are the two accepted tool statuses. Both pass the supplied UTF-8 detail
to AgentCore, which reports code `other` to the model. Ordinary errors retain
their name prefix. Return `UI_CANCELLED` from `onUiRequest` when the user
closes the prompt.
A question ends with `InputAborted`. A permission prompt denies that call
with a recoverable explanation, and the Run continues. Return `UI_UNRENDERABLE`
when the connected frontend cannot display the request.

Both `tool` and `streamTool` accept an optional positive integer `timeoutMs`.
Time starts at native dispatch and includes time waiting for JavaScript.
The SDK skips expired calls and discards late results. On expiry it returns
`HOST_FAILED` with detail `<name> timed out`. A running handler receives a
`DOMException` named `TimeoutError` through `context.signal.reason`.
Omit `timeoutMs` for unlimited time.

By default the Run continues after a tool timeout. For a tool with side effects,
set `abortOnTimeout: true` alongside `timeoutMs` to stop the Run before the model
can retry. If the host did not call `abort()` and the Run ends with `aborted`
after this tool expires, the tool deadline stopped it. The next Run on the
same Session includes the timeout result in its first model request.

Set the Session option `uiTimeoutMs` to a positive integer to give each
`onUiRequest` the same dispatch-time deadline semantics. Omit it for unlimited
time. The SDK skips expired requests, discards late answers and returns
`UI_CANCELLED` on timeout. A running UI handler can listen to `request.signal`
to dismiss its prompt. Its reason is a `TimeoutError` on expiry. When a Run is
aborted or ends, outstanding UI and tool signals receive an `AbortError`.

```js
const { streamTool } = require('@zogien/agent-sdk');
const exportRows = streamTool({
  name: 'export_rows', mediaType: 'text_utf8', timeoutMs: 30000,
  async handler({ rows }, { signal }, sink) {
    for (const row of rows) {
      signal.throwIfAborted();
      await sink.write(row + '\n');
    }
  },
  inputSchema: { type: 'object', properties: { rows: { type: 'array', items: { type: 'string' } } }, required: ['rows'] },
});
```

Register the descriptor in `hostTools`. Use `text_utf8`, `json` or `binary` for
`mediaType`. Each `await sink.write(chunk)` accepts a Buffer or UTF-8 string
and rejects on a sink failure. On success, AgentCore commits all chunks as
one artifact, up to 128 MiB. If the full content fits the result budget,
the model sees the content inline. Otherwise it receives a receipt and can
use `ReadArtifact` with the SHA-256 artifact ID to read the full content
in ranges. A thrown `ToolError` uses the same status and detail as
a buffered tool and discards partial output.

On macOS and Linux, load a pinned process tool package with
`new Runtime({ processPlugins: [{ root: './review', layer: 'project' }] })`.
The SDK resolves the package root against the current directory. Choose
`builtin`, `personal`, `project`, `session` or `managed` for the layer and
select the registered tool name in the Session's `tools` list.

## Events and streaming

```js
const stream = session.stream('Fix the failing test');
for await (const event of stream) {
  const [[tag, payload]] = Object.entries(event);   // "text_chunk", "tool_start", "usage", ...
  if (tag === 'text_chunk') process.stdout.write(payload);
}
const result = await stream.result;
```

With teamwork preview and `extendedEvents: true`, the Session's `onEvent`
listener can redraw from `event.teamwork_snapshot ?? event.teamwork_event?.snapshot`.
Call `session.pollEvents()` while idle to deliver worker changes in order.

`session.run(prompt, { onEvent })` delivers the same events to a callback;
every event of a Run arrives before its promise settles. `result.text` is the
final answer rebuilt from the `output_segment_*` events. The event vocabulary
is listed in [doc/AGENTCORE_BINARY_ABI.md](../../doc/AGENTCORE_BINARY_ABI.md).
`session.abort()` stops the active run; a stream's `abort()` stops only the run
that stream started and does nothing once that run has ended or when the
session refused to start it. Both return the library's status for that run
(`session.abort()` between runs asks about the latest one): `'OK'` when the run
is stopping, `'TOO_LATE'` when it has ended and no run came after it,
`'STALE_RUN'` when a later run came or the library never saw it, and
`'INVALID_STATE'` when the session is closed or an error has made it unusable;
`'BUSY'` and `'SESSION_HANDOFF_IN_PROGRESS'` name what else the session is doing
between runs. Both take a reason, `ABORT_USER_REQUEST` (the default) or
`ABORT_TIMEOUT` for a host deadline; another number throws a `RangeError`, and
anything else, such as the event of a listener, counts as no reason. The first
reason given for a run stays. A run starts natively at the next turn of the
event loop, so an abort in the same synchronous code as `run()` or `stream()`
ends it `aborted` before it starts: it has no events (no `run_state`), `turns`
is 0 and `transcriptOutcome` is `none`. An abort that arrives later but before
the run's first request still ends it `aborted` without a request. An abort does
not wait for the run's tool handlers or for `onUiRequest`: a tool call without an
answer fails with a text that says its outcome is unknown, a prompt is cancelled,
and a handler that has not been called yet is not called. The handler itself keeps
running until it acts on its `signal`, and what it returns or throws after the
abort is ignored. Terminating a Node Worker detaches its callbacks and lets native
cleanup finish on the running thread.
`session.submit(text, { inputId: 42 })`
adds user input and returns its acceptance sequence. The `input_adopted`
event carries `input_id: 42`. IDs are nonzero unsigned 64-bit integers and
must be unique within the Run. Omitting `inputId` assigns 1 for the first
input or one more than the largest accepted ID. A new Run can reuse 42.
`session.updateCredential(apiKey)` replaces the provider key in place,
also during a run and from inside a tool or handler: every request sent
afterwards (the run's next turn, a retry) carries it, and a request already
sent keeps the old one. `session.rewindToUserMessage(position)` edits and
reruns: while idle it drops the user message at `position` (counted from 1 over
the whole history, as `describe().conversation.message_count` counts) and
everything after it, and the next `run()` takes its place; a refused position
throws with code `NOT_USER_MESSAGE`, `MESSAGE_POSITION_OUT_OF_RANGE` or
`MESSAGE_POSITION_COMPACTED` and changes nothing. Separate sessions run concurrently; one session runs one prompt at a
time. `session.close()` throws while a run is active, and the session stays
open; await the run, or `abort()` it, first. A background sub-agent's Host tool call still
waiting for its handler is answered `session closing` before the Session is
destroyed, so `close()` returns even if the handler never does; the handler's
signal is aborted and its late answer ignored. `stopBackgroundWork()` does the
same with `background jobs stopped`. A handler that calls `session.close()` or
`stopBackgroundWork()` synchronously, before it returns, gets a `BUSY` error
instead; its own call still answers with its result. A call made after an
`await` in the handler is an ordinary close while a call is pending.

A gateway stream sometimes breaks off mid-answer, and a reasoning model has
usually shown thinking by then. Every request is sent again once by itself when
its stream broke off without an answer (a stall, a dropped connection, a stream
that ended before its stop reason) and no tool call had started.
`run(prompt, { streamRetryBudget: n })` (and `stream(...)`, 0 to 8, default 0)
lets the run send a request again up to `n` more times, after a started tool
call too; a server's error is never re-sent. Before each retry of an attempt
that showed output the run tells you what to take back: the attempt's
`output_segment_end` has disposition `'discarded'` (its text is not part of
`result.text`), a `thinking_discarded` event `{ index, turn, group, bytes }`
names the thinking shown while that segment was open, and a `retry_notice`
follows before a short wait.

`session.setRunPolicy({ request_overrides: {...} })` sets `temperature`,
`top_p`, `prompt_cache_key`, `parallel_tool_calls` and `response_format`. Those
the Session's route leaves out (Anthropic Messages takes none of them) are named
once, before the next run's first request, in a `request_overrides_unsent`
event `{ fields, protocol, message }`; it comes again only when that set
changes. Event tags this package does not know reach `onEvent` unchanged.

## Permissions

Sessions start in `permissionMode: 'default'` with the shell disabled. A tool
call that needs approval reaches `onUiRequest`, which may be async; return an
answer or `null` (no answer means the call is not allowed):

```js
const session = runtime.session('…', {
  onUiRequest: async (request) =>
    request.kind === 'permission' && request.data.tool.name === 'Write' ? request.allowOnce() : null,
  allow: ['Read'],
  deny: ['Bash(rm *)'],
});
```

## Run context

`timeContext` defaults to `'system'` on both `run` and `stream`. Use
`{ timeContext: 'utc_offset', utcOffsetMinutes: 345 }` for UTC+05:45, or
`{ timeContext: 'off' }` to omit the runtime's `currentDate` block for this
Run. The offset is an integer from -840 to 840 minutes east of UTC. Only
`'utc_offset'` accepts a nonzero offset.

`run(prompt, { contextBlocks: [{ label, text }] })` and `stream` copy the blocks
when called. Each Run accepts up to 32 blocks, a 64-byte label and 64 KiB of text
per block, and 256 KiB total, measured in UTF-8.

Pass `{ runId: 5n }` to `run` or `stream` to assign an ID. IDs are positive
unsigned 64-bit integers and increase within the Session. The next automatic
ID after 5 is 6. Both the tool context and the result expose the assigned ID.

A host tool receives `handler(args, { sessionId, runId, jobId, callId, signal })`.
`jobId` is `null` on the Run's own path. A background sub-agent's call carries
the ID `listJobs()` reports for its job, and the `runId` of the Run that started
the job, which may have returned. It needs the Session's
`backgroundHostTools: true` (the default) and is independent of the active Run:
aborting that Run leaves the call alone, and its `timeoutMs` fails only the call
even with `abortOnTimeout`.
Forward the signal to cancellable work.

## Checkpoints

A checkpoint is a session as bytes: the conversation, the model, the prompt profile,
the goal and the answers given for the session. Keep it wherever your program keeps
its data and restore it later, also in another process:

```js
const { data, checkpointGeneration, digest } = session.exportState();
session.close();

const restored = runtime.restoreSession({ checkpoint: data, workspace: '.', apiKey, onUiRequest });
await restored.run('Where were we?');
```

`exportState()` keeps every message; `exportCheckpoint()` keeps what the model
still sees, so messages a compaction folded are left with their summary only.
`digest` is the SHA-256 the library computed, in hex, and `checkpointGeneration`,
a `bigint`, counts the session's exports. Both throw `BUSY` during a run. The bytes
are opaque, and only the library reads them. They hold the conversation as it is, a
secret someone typed included, but not the session's API key.

`restoreSession()` takes the options of `runtime.session()` except those the
checkpoint answers itself, such as the model, the prompt profile and the session id,
and those about saving (`persistTranscript`, `autoTitle` and `syncGate`): a restored
session does not save its conversation. It keeps its session id, so close the original
first, or the same runtime answers `LOGICAL_SESSION_CONFLICT`. Register its host tools
on the new Runtime. `restored.restoreReport` tells what became of the old session's
grants: `health` is `'degraded'` when some no longer apply. Data that is not a whole
checkpoint throws with a `CHECKPOINT_*` code.

A checkpoint does not contain the large tool results the session moved to files. They
are in `tool-results/sha256` below the directories `describe().artifacts` names: `root`
and, when it is not null, `earlier_root`. Copy those files with the checkpoint, and into
the restored session's `artifacts.root` before its first run; without them the model can
no longer read those results. On macOS and Linux the library refuses a store that other
users can open, so create it with mode `0o700`; a copy keeps the files' own `0o600`:

```js
const { root, earlier_root } = session.describe().artifacts;
for (const from of [earlier_root, root].filter(Boolean).map((dir) => path.join(dir, 'tool-results', 'sha256')))
  if (fs.existsSync(from)) fs.cpSync(from, keptFiles, { recursive: true });

// after restoreSession()
const store = path.join(restored.describe().artifacts.root, 'tool-results', 'sha256');
if (fs.existsSync(keptFiles)) {
  fs.mkdirSync(store, { recursive: true, mode: 0o700 });
  fs.cpSync(keptFiles, store, { recursive: true });
}
```

`exportCheckpoint({ limits })`, `exportState({ limits })` and `limits` among the
`restoreSession` options set the codec limits for that operation. Each omitted field
uses its default, independently of `durableBudget`.

| Field | Default |
| --- | ---: |
| `hardBytes` | 1 GiB |
| `maxSectionBytes` | 256 MiB |
| `maxStringBytes` | 16 MiB |
| `maxMessages` | 1,000,000 |
| `maxBlocksPerMessage` | 4,096 |
| `chunkBytes` | 1 MiB |

The first five fields accept unsigned bigints or safe integers. `chunkBytes` takes an
unsigned 32-bit number. The defaults of `hardBytes` and `chunkBytes` are the most
AgentCore allows.

## Packaged files

Glob and Grep use the packaged ripgrep before searching `PATH`. Set `RG_BIN` to choose a different executable.

The installed package locates the addon and shared library in the platform
package. Keep that package's native files unpacked when bundling an Electron
application; its library, helpers and manifest must remain accessible as files.

## Workspace skills

`resolveWorkspaceSkillCatalog` returns the descriptor for a workspace. Each
entry includes its invocation name, concrete skill ID and argument schema.
Pass the catalog and an array of granted skill IDs together to create or
restore a Session. An empty grant list denies all skills.

```js
const catalog = runtime.resolveWorkspaceSkillCatalog({ workspace });
try {
  const skill = catalog.skills.find(s => s.invocation_name === 'review');
  if (!skill) throw new Error('review skill is unavailable');
  const session = runtime.session(model, { workspace, skillCatalog: catalog, skillPolicy: [skill.skill_id] });
  const input = { skillId: skill.skill_id, catalogRevision: catalog.catalog_revision, values: ['the changes'] };
  await session.runSkill(input);
  session.bindPolicy(catalog, []);
} finally {
  runtime.releaseCatalog(catalog);
}
```

For streaming, pass `{ kind: 'skill', ...input }` to `session.stream()`.
An idle Session can replace its catalog and grants together with `bindPolicy`.
After release the Session retains its binding. Use `bindPolicy(null, grants)`
to update grants against the retained catalog. Resolving a new catalog requires
granting IDs from that descriptor. To configure discovery, pass `workspaceHome`,
`workspaceEpoch`, `defaultUserSourcePriority`, `defaultWorkspaceSourcePriority`
or `additionalSources` entries with `{ scope, root, sourceInstanceId, priority }`.

## Goals

```js
session.setGoal('Review the importer changes', 10000n);
await session.continueGoal();
console.log(session.getGoal().tokens_used);
session.updateGoal({ tokenBudget: 20000n, action: 'pause' });
```

`getGoal()` and `describe().goal` return the current goal or `null`.
`setGoal` and `updateGoal` take the budget as a `bigint` or a safe integer.
A zero budget removes the cap. An update can replace the objective, change the
budget and apply one action (`pause`, `activate`, `block` or `complete`)
atomically. An active goal can also be continued with
`session.stream({ kind: 'goal_continuation' })`. The runtime supplies the
input, accounts for usage and preserves the goal across checkpoint restore.
Use `clearGoal()` to remove it.

## MCP servers

Configure a server with its stable 32-byte binding identity and configuration
fingerprint, each encoded as 64 hex digits. The fingerprint identifies the
endpoint and authenticated principal. Change it when either changes. Keep it
when rotating a credential for the same principal.

```js
const runtime = new Runtime({
  mcpServers: [{ namespace: 'inventory', command, args, serverBindingIdentity, configurationFingerprint }],
  mcpCatalogLimits: { maxServers: 8, maxNamespaceBytes: 24, maxIssues: 32 },
});
try {
  await runtime.refreshMcp();
  const catalog = runtime.describeMcp();
  const tool = catalog.tools.find(entry => entry.canonical_name === 'lookup');
  if (!tool) throw new Error('lookup unavailable');
  const session = runtime.session(model, { workspace, mcpSelection: [
    { serverBindingIdentity: tool.server_binding_identity, toolName: tool.canonical_name },
  ] });
  await session.run('Look up the stock count');
  session.updateMcpSelection([]);
} finally {
  runtime.close();
}
```

`refreshMcp()` discovers the current tools and returns the catalog generation
as a `bigint`. Inspect the catalog from `describeMcp()` for server issues and negotiated
versions. `applyMcpConfiguration({ desiredRevision, servers })` reconciles a
complete replacement set. Its report includes the disposition (`applied`,
`superseded` or `rejected`), desired and active revisions, and catalog generation.
Await outstanding operations before closing the Runtime. An idle Session can
replace its selection with `updateMcpSelection`. Its description lists the
selected tools and the names sent to the model.

The stdio connector launches `command` with `args`, optional `cwd` and optional
`env`. It uses the host environment by default. On Windows, a bare name such as
`npx` is looked up in `PATH` order, trying the `PATHEXT` extensions in each
directory. Relative paths such as `.\bin\server.cmd` start at `cwd`. A resolved
`.cmd` or `.bat` runs through the system `cmd.exe` with delayed expansion
disabled. Pass each argument as a separate string, including spaces and
literal quotes. Windows executables and commands on other platforms launch
directly.

For a launcher that needs a different interpreter or custom argument
processing, supply `open({ purpose, era, timeoutMs })` and choose `stdio` or
`streamable_http` as the transport. Each open returns a fresh connection with `request`, `notify`,
`requestToolStream` and `close`. Control requests return the body and, for
HTTP, the HTTP status. The tool stream yields chunks of the complete JSON-RPC
response from its first byte. Honor the per-call timeout and abort signal.
Keep HTTP protocol versions and session IDs local to each connection. A
connector can throw an error with a `code` of `timeout`, `network_error`,
`auth_error`, `server_error`, `child_exit`, `cancelled`, `indeterminate` or
`fatal`. Use `indeterminate` if a tool invocation may have reached the server.
See the [connector contract](../../doc/AGENTCORE_BINARY_ABI.md#mcp-runtime-catalog-and-session-view).

## Knowledge graph

`KgRemember`, `KgRecall` and `KgContext` work through `metacodes-kgd`, a
service the platform package carries with the TinyKG binaries it runs.
Nothing starts it unless the Runtime names it in `settings.kgServiceExecutable`:

```js
const { Runtime, resolve } = require('@zogien/agent-sdk');

const runtime = new Runtime({
  tools: ['Read', 'KgRemember', 'KgRecall', 'KgContext'],
  settings: { kgServiceExecutable: resolve().kgServiceExecutable },
});
```

A Session that names one of these tools starts the service on first use. The
graph lives under the state directory, and the service keeps running after
the Runtime closes, for the next Runtime with the same state directory.

## Host-scheduled teams

Create a Runtime with `enableTeams: true`. Give the lead Session
`team: { role: 'lead' }` and select its team tools in the Session's `tools`.
After `TeamCreate` and `SpawnTeammate`, `lead.describeTeam().pending_spawns`
contains the work for the host to schedule. Open the member in the same
workspace home with `team: { role: 'member', teamName, memberName,
leadSessionId, memberLease }`. Use `lead.describe().session_id` and a fresh
24-digit lowercase hex lease. A member with `SendMessage` can reply to
`team-lead`. Both Sessions can inspect the roster with `describeTeam()`.
`lead.pollTeam()` takes unread messages as input for the next Run and returns
`null` when the inbox is empty. Member polling also returns `null`.
`session.abortTeamworkInterview(runId)` targets an active interview on the same
Session. `session.listJobs().teamwork` reports the pending proposal ID and the
liveness of workers started by this Session.

## Building and testing

```sh
zig build agentcore:bundle test:harness -Dtarget=aarch64-macos -Doptimize=ReleaseSafe
npm ci --prefix sdk/node --ignore-scripts
node sdk/node/scripts/build.js --bundle zig-out/agentcore/<resolved-target>
node --test sdk/node/test/metacodes.test.js
```

The build uses Zig 0.16 and the pinned Node-API headers. Set `NODE_INCLUDE_DIR`
to use an existing set of headers. Consumer tests run against a local scripted
provider. Set `METACODES_NODE_SDK_REQUIRE_LIB=1` to require the native build.
The knowledge-graph test runs the `metacodes-kgd` of the bundle built for this
machine, or the one `METACODES_TEST_KGD` names.
