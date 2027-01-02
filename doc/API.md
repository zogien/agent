# API overview

Metacodes exposes several host shapes over one kernel. The fixed AgentLoop,
Conversation projection, permission/sandbox chain, budgets, formal verdicts,
artifact store, and TinyKG admission are not replaceable extensions.

Sandbox execution has two boundaries: native filesystem/command tools use
confined executors, while external harness workers run as a whole confined
process tree. Linux combines bubblewrap and seccomp; macOS uses Seatbelt.
On Linux and macOS, a Host that loads the AgentCore shared library from its bundle, the Python wheel
or the Node package uses the `metacodes-fs-helper` shipped with it. Otherwise deploy the bundled
`bin/metacodes-fs-helper` beside the library or the embedded Host, or set
`METACODES_SANDBOX_HELPER` to its absolute path. Enabled native file/worker
sandboxes refuse unavailable backends rather than opening/running on the Host.
The Zig `sandbox_exec` namespace exposes platform discovery; no C ABI fields
or wire layouts change. See [sandbox execution](SANDBOX_DESIGN.md) for the
helper contract and the current network-policy limits.

The CLI uses Bash for workspace file discovery and text search. Use `rg --files`
to list matching paths and `rg -n -F` to locate literal text, then Read the
matching lines. Supply the resulting paths when delegating to the read-only
Explore or Plan agent. Use Edit and Write for file changes. CodeMap outlines a source file or glob,
and FindSymbol locates named definitions across files. Both use the project's
language server. Built-in tools send their schemas from the first request and
keep the tool list fixed for the session. MCP tools connected at startup do too
when their schemas together come to at most 27,500 estimated tokens; otherwise,
and for servers that connect later,
the model fetches a tool's schema with `ToolSearch` and calls it through
`CallTool`. Both stay in the list even before an MCP server connects. After a
compaction, the deferred tools found or called before it join the list within
the same budget, and the list stays fixed until the next compaction. Read also
accepts `outline=true` for one file. For captured output, page with ReadArtifact
using the returned artifact ID and next offset. Node and Python SDK sessions default to Read, Glob and Grep with the shell disabled. The Zig minimal profile provides Read.

Embedded Sessions can select `ListMcpResourcesTool` and `ReadMcpResourceTool`
in their existing tool lists. They share the CLI resource implementation; a
Host-connector Session reaches resources only on its selected MCP servers.
An unoffered tool returns `unknown_tool` before asking for permission, including
`Write` when the Host offers only `ApplyPatch`.
A sealed Skill gateway forwards remote tool calls to the client, whose tool
directory and permission rules remain authoritative.

Tool offers use the session's teams, TinyKG and preview
switches. Zig callers can use `tools.ToolEntry.offeredIn(tools.ToolOffer)`
to apply these built-in offer gates, including platform registration.
ToolSearch additionally applies the request, policy and provider capability
filters; name resolution keeps teams and TinyKG names available.

Zig source callers share the built-in interface's `/btw` and `/recap`
construction (`metacodes-tui` runs neither command) from an idle Conversation through `ephemeral_query.buildPrompt`: a
`Query.side_question` carries its question,
and `Query.recap` requires at least two Conversation records. The returned
prompt labels injected user-role text as `Host` and preserves the CLI's bytes.
`ephemeral_query.run` executes that prompt in one child turn using the supplied
provider, tools, permission context and abort signal, without adding a system
prompt or initial context. Free both returned byte slices with their allocator.

ABI interactive hosts append idle text/image input through
`session_control.append_input` and continue existing history with
`RUN_INPUT_CONTINUE_HISTORY`, preserving the shared Run pipeline without a
placeholder message. Optional `on_pending_input` peeks at pending Host commands
inside the synchronous Run's background completion wait. A positive result
ends the wait normally and leaves both input and completion notifications
unconsumed. Successful shell history is saved after budget acceptance when
transcript persistence is enabled.

On Windows, when the Bash tool runs PowerShell or cmd because neither Git
Bash nor a BusyBox supplied beside the executable is available, the CLI and the Zig `AgentRuntime`'s default `coding` and
`offline-coding` profiles add `Grep` and `Glob`, provided ripgrep resolves.
They run the bundled ripgrep, are read tools like Read, return `No matches found` for an empty search and report a ripgrep
failure as an error. The CLI and the default profiles offer neither anywhere
else. A Host that names `Glob` or `Grep` in `builtin_tools` gets them on every
platform; Runtime creation fails with `ToolDependencyUnavailable` when no
ripgrep resolves. After `RG_BIN`, the resolver looks beside the loaded
AgentCore library before `PATH`, so the ripgrep that the Python wheel, the
Node prebuild and the AgentCore bundle (`bin/rg`) carry is used even when the
user has another on `PATH`; `RG_BIN` selects a different one.

Per-Run host policy uses the optional Session table tail
`run_input_constrained`. Its owned descriptor overlays process gates and tool
ceilings for one Run, and carries a retained callback at the real request
boundary. It preserves the old RunOptions/callback layouts and Session state.
See [Per-Run constraints](AGENTCORE_BINARY_ABI.md#per-run-constraints-revision-32)
for inheritance, background ownership and the four SDK adapters.

A running `run_shell` that carries `"operation_id"` is stopped by the second
optional Session table tail, `abort_shell` at offset 80 of the 88-byte
extension table; the `run_shell` result then carries `"interrupted":true`.
See [Shell abort](AGENTCORE_BINARY_ABI.md#shell-abort-revision-32).

## Compatibility matrix

| Interface | Entry point | Status | Compatibility rule |
|---|---|---|---|
| Provider control plane | `packages/ai/src/provider/` kernel API | experimental | schema-versioned documents and revisioned mutations |
| Zig source API | `@import("metacodes-core")` | experimental | pin repository commit and Zig toolchain |
| AgentCore C ABI | `metask_agentcore_get_api(1)` | experimental rev 40 | exact root/child layouts and bundle manifest |
| Python package | `import metacodes` ([sdk/python](../sdk/python/README.md)) | experimental, unpublished | speaks exactly the AgentCore ABI revision it was built for and refuses any other |
| Node package | `require('@zogien/agent-sdk')` ([Node SDK](../sdk/node/README.md)) | Node and Electron main, Windows/macOS/GNU Linux x64 and ARM64 | platform package pairs the prebuilt Node-API 8 addon with its exact AgentCore ABI revision |
| Process plugins | strict manifest + stdio protocol | versioned v1 | reject unknown fields and digest drift |
| Plugin inventory | `--dump-plugins`, Zig | versioned v1 | additive observation fields only where specified |
| TinyKG executable distribution | `vendor/tinykg/manifest.json` | bundle v1 | exact target, format, source commit, and SHA-256 pinning |

Node's `new Runtime()` takes `settings` (`RuntimeConfigV1.settings`) with the
process-wide `RuntimeSettingsV1` fields `stateDir`, `sessionsDir`, `logLevel`,
`logModules`, `logFile`, `logStderr`, `modelPrices`, `installLayout`,
`signalPolicy`, `telemetry`, `kgServiceExecutable` and `writerProduct`.
Each price entry names a `model` and four rates in USD per million tokens
as JavaScript numbers (`inputPerMtok`, `outputPerMtok`, `cacheReadPerMtok`
and `cacheWritePerMtok`). Pass settings on the first Runtime. A later
Runtime can repeat or omit them. Different settings fail with
`INVALID_ARGUMENT` and leave the applied values intact. `sessionsDir` is
also taken beside `settings`. See the [Node settings example](../sdk/node/README.md#state-directory-and-logging).

`new Runtime({ progressUpdates: true })` enables the progress reminder
after silent tool rounds. The default is `false`. This changes model requests
and the model's progress notes appear as commentary.

Node's `runtime.session()` takes `savedSessionId`
(`SessionCreateConfigV1.saved_session_id`) to open a saved session and go on
with it, and `runtime.readMessages()` reads one
(`transcript->read_messages`).

Node can move a saved session with
`await runtime.exportSession({ cwd, session_id, dest_dir })` and
`await runtime.importSession({ cwd, source: 'metacodes', path, copy_id })`.
Give import the absolute path to the exported `transcript.jsonl`. It returns
a new `session_id`. During import, `runtime.importProgress({ copy_id })`
synchronously reports the copy's state and file and byte counts. Like
`listSessions()`, these methods preserve the ABI's JSON field names and
parse numbers as JavaScript `number` values.

Between Runs, `await session.compact()` summarizes older messages above the
manual threshold. `session.abortCompact()` cancels an in-flight summary.
`session.updatePermissionRules({ deny: ['Write'] })` replaces all permission
rules and clears grants while idle. An active Run returns `BUSY`.
Hosts may supply `bigint` ids with `session.run(text, { runId })`,
`session.submit(text, inputId)` and `session.compact(operationId)`.
Run options include `timeContext` (`system`, `utc_offset` or `off`) and
`utcOffsetMinutes`. Session creation and restore accept `durableBudget` and
`runJournalMode` (`ephemeral` or `durable_workspace`). The synchronous
`exportCheckpoint({ limits })`, `exportState({ limits })` and
`runtime.restoreSession({ checkpoint, limits })` accept checkpoint size and
count limits. See the [Node examples](../sdk/node/README.md#manual-compaction)
and [built-in tool selection](../sdk/node/README.md#built-in-tools).

Node hosts can register [streaming tools](../sdk/node/README.md#streaming-host-tools)
with `new Runtime({ hostStreamTools })`. The handler writes `Uint8Array`
chunks through `context.sink.write()`. Each write returns the status from
the ABI callback thread. Return `{ status: 'ok', media: 'text_utf8' }`
(or use `json` or `binary`) without detail to commit an artifact. The model
can recover large results with `ReadArtifact`. Errors and cancellation
discard partial data.

On macOS and Linux, `new Runtime({ processPlugins: [{ root, layer: 'project' }] })`
waits synchronously for the process handshake. Select namespaced tools
on the Session, for example `tools: ['acme_dreview__Echo']` for `Echo`
from `acme.review`. On Windows, a nonempty list fails at creation.
See [Node process plugins](../sdk/node/README.md#process-plugins).

For [host-scheduled teams](../sdk/node/README.md#host-scheduled-teams), use
`new Runtime({ enableTeams: true })`. The default is `false`.
Select `TeamCreate`, `TeamDelete`, `SpawnTeammate` and `SendMessage` only in
the Session's `tools`. Pass
`team: { role: 'lead' }` or the member identity to `runtime.session()`
and supply it again to `runtime.restoreSession()`. A member can rejoin
the team. A restored lead must call `TeamCreate` again, even with the same
`teamName`. Reusing the name overwrites the team file and clears the roster.

While idle, `session.describeTeam()` lists members and requests, `takeSpawn()`
consumes one pending request, `deliverMessage({ to, text })` sends mail,
`readInbox()` previews it and `pollTeam()` consumes the next model input.
All five return the ABI's JSON and throw `BUSY` during a Run.

Node hosts can register MCP servers with
`new Runtime({ mcpServers, mcpCatalogLimits })`. Each server supplies
`open`, `request`, `requestToolStream`, `notify` and `close` on its
`connector`. The host owns stdio or Streamable HTTP and streams the full
`tools/call` JSON-RPC response into the borrowed sink from byte zero.
`await runtime.refreshMcp()` connects and returns the catalog generation
as a `bigint`. Check `runtime.describeMcp().issues` for individual server
failures. To replace all servers, inspect the `disposition` of
`await runtime.applyMcpConfiguration({ desiredRevision: 1n, servers })`.
Only `applied` publishes a replacement. `superseded` and `rejected` keep
the previous catalog. Both operations run on worker threads and
`runtime.close()` returns `BUSY` while they run.

Pass `mcpSelection: { selectors: [{ serverBindingIdentity, toolName }] }`
to `runtime.session()` or `runtime.restoreSession()`. A new session selects
none by default. Selecting before publication fails with `MCP_NOT_REFRESHED`.
Between Runs, `session.updateMcpSelection({ selectors })` replaces the
selection synchronously. An active Run retains its own view and rejects
the update with `BUSY`. For 32-byte identities, callback status codes,
timeouts and cancellation, see [Node host MCP servers](../sdk/node/README.md#host-mcp-servers)
and the [MCP ABI](AGENTCORE_BINARY_ABI.md#mcp-runtime-catalog-and-session-view).

In Node, `await runtime.resolveWorkspaceSkillCatalog({ workspaceRoot, workspaceHome })`
returns `{ catalog, descriptor }`. Pass `skillCatalog: catalog` and
`skillPolicy: { grantedSkillIds: [skillId], grantedSkillStates: ['on'] }` to
`runtime.session()` or `runtime.restoreSession()`. While idle, use
`session.bindSkillPolicy(policy, catalog)` to replace both or omit the
catalog to change grants only. After binding, `runtime.releaseSkillCatalog(catalog)`
releases the host's reference. Garbage collection and runtime close also
release outstanding handles. Use a `skill_id` from `descriptor.skills` with
`await session.runSkill({ skillId, catalogRevision: descriptor.catalog_revision })`.
`runtime.setSkillOverrides({ workspace_root, changes })` writes the project's
local settings and returns the effective `states`. See [Node Skills](../sdk/node/README.md#skills).

`session.setGoal({ objective, tokenBudget: 200000n })` starts a fresh goal.
`await session.continueGoal()` runs one step toward the active objective.
Between Runs, `session.getGoal().goal` reads the goal and its usage,
`session.updateGoal({ action: 'pause' })` pauses it and
`session.clearGoal()` removes it. Checkpoints preserve the goal. Budgets
are `bigint` on input. The returned JSON uses `number` for `token_budget`
and other numeric fields, which may lose precision above 2^53.
See [Node Goals](../sdk/node/README.md#goals).

Python and Node accept the same permission-mode names in Session creation,
mode updates and their public lookup helper, including canonical camelCase,
underscore and hyphenated spellings, historical aliases and `full_access`.
The kernel and the CLI accept `full_access` and `full-access` too, for
`bypassPermissions`; see
[AgentCore permission names](AGENTCORE_BINARY_ABI.md#runtime-settings).

Node's `runtime.session()` takes `promptProfile`
(`SessionCreateConfigV1.prompt_profile`), and `session.setPromptProfile()`
replaces or clears it while idle (`session_control->set_prompt_profile`).

A Node tool handler throws `ToolError` to give the model its text without the
`Name: ` prefix, and `onUiRequest` returns `UI_CANCELLED` or `UI_UNRENDERABLE`
for a prompt nobody answered. A tool handler's `context.signal` and a prompt's
`request.signal` abort when the call stops waiting for an answer.

Use [SessionHost](#sessionhost-a-multi-session-service-for-network-hosts)
behind your own transport, or use the [AgentCore SDK](#agentcore-binary-embedding)
to embed sessions in an application.

A Run that reaches its local input blocking threshold compacts first. If the
request still reaches the threshold, it ends with `STOP_API_ERROR` and a
`context_window` model error, and no sampling request is sent.

Node and Python hosts can configure process-wide runtime settings, persist a
Session across Runs, and reopen it by ID. Both SDKs list saved sessions,
resolve ID prefixes, read message pages, export masked transcripts, import
them under fresh session IDs and delete saved sessions. Each Run reports
whether it wrote its transcript and any persistence error.
[Node saved sessions](../sdk/node/README.md#saved-sessions) · [Python saved sessions](../sdk/python/README.md#saved-sessions)

The Node and Python SDKs accept host-assigned Run IDs, load process tool
packages, and expose checkpoint pressure in Run results. A UI callback can
return `UI_CANCELLED` to close a question or permission prompt. Python handlers can
raise `ToolError(text, HOST_REJECTED)` for a rejection. Node streaming
handlers return `{ status: 'rejected', detail }`. Hosts can correlate input
with its `input_adopted` event using `submit(text, inputId)` in Node or
`submit(text, input_id=...)` in Python. Node accepts per-operation checkpoint
`limits` on `exportCheckpoint`, `exportState` and `restoreSession`. [Node SDK](../sdk/node/README.md#checkpoints) · [Python SDK](../sdk/python/README.md#tools-written-in-python)

Node's `session.run()` and `session.stream()` take text or an array of text and
image parts (`RUN_INPUT_MULTIMODAL`) and `contextBlocks`
(`RunOptionsV1.context_blocks`). Their result carries `runId` and the
`RunResultV1` budget fields as `checkpointOutcome`, `compactionRecommended`,
`durableUsageBytes` and `requiredCheckpointBytes`. The Run id, there and in tool,
`hasPendingInput` and `requestGate` callbacks, and the two sizes are `bigint`,
the ABI's `uint64_t`.

Node's `session.exportCheckpoint()` and `session.exportState()` return a
checkpoint's bytes with its `checkpointGeneration` and `digest`
(`session_control->export_checkpoint`, `export_state`), and
`runtime.restoreSession()` opens a session from them
(`session_control->restore`) with the restore report as
`session.restoreReport`.

Node hosts set their own deadlines for tools and prompts. Use `context.signal`
or `request.signal` to stop outstanding work. `session.abort(ABORT_TIMEOUT)`
requests cancellation of the Run. See the [streaming callback contract](AGENTCORE_BINARY_ABI.md#host-byte-zero-tool-result-streaming).

## Preview features

Preview features default to disabled, and each has its own switch:

| Feature | Enables |
|---|---|
| `execute_code` | The `ExecuteCode` JavaScript orchestration tool |
| `teamwork` | Teamwork runtime and Manager MCP execution |
| `comment_guard` | The no-comment instruction and the editors' comment check |
| `background_watchdog` | A time limit on background Bash jobs (`timeout`, default 30 minutes, at most 2 hours) and a one-time notice when a background job seems to wait for interactive input |
| `monitor_events` | `Monitor` pushes each batch of stdout lines to the model as a `<task-notification>` event |
| `task_evidence` | A task closes only with a conclusion, its basis and the evidence; reopening it needs a reason; the conclusions are reviewed once before the final answer |
| `task_verification` | A task takes a `verification` (criteria and command) and completes only after that command has run and passed in this session |

Source embedders set `AgentRuntime.RuntimeConfig.preview`, a
`preview.Features` value such as `.all` or `.{ .execute_code = true }`.
AgentCore ABI revision 40 lets applications on one computer share saved
sessions: `transcript->session_occupancy` tells who has a session,
`transcript->request_handoff` and `session_control->handoff` pass it on while
its holder is idle, `sync_gate_code` keeps a Session from changing a
conversation its Host has not shown yet, and `runtime->describe_directories`
names the shared sessions root before a Runtime exists
([AGENTCORE_BINARY_ABI.md](AGENTCORE_BINARY_ABI.md#sharing-saved-sessions-between-applications)).

Revision 37 had extended `TranscriptApiV1` with
`rename_session`, `set_archived`, and `migrate_sessions`,
`SessionControlApiV1` with `rename_session` for active sessions, and
`SessionCreateConfigV1` (88 bytes) with `auto_title_code`
(`DEFAULT = 0` off when the Host does not opt in, `ON = 1` opt in subject to
`config.json` / `METACODES_AUTO_TITLE` / `TTY_SKIP_MODEL=1` / budget / low-cost
provider matrix, `OFF = 2` off). It added the
`session_title_updated` observation event, delivered via `poll_events` or Run
(never from a background thread while idle), and background auto-title
for persisted interactive ABI sessions that opt in via `AUTO_TITLE_ON`. `list_sessions` and
`resolve_session_id` return `display_label`, `title_guess`, `auto_title`,
`custom_title`, `title_source`, `creator_product`, `created_at_ms`,
`byte_size`, and `archived`; duplicate titles within the same
`(cwd_hash, effective_source)` group append a local-time suffix computed from
UTC `created_at_ms` (note: Windows uses the current timezone offset only rather
than historical DST offsets, so historical sessions across a DST boundary may
shift by 1 hour in `display_label`). `transcript->list_sessions` includes `"diverged"` (`bool`, `true` when an unmerged older copy with different content remains on disk in a legacy state directory) on every listed session entry and also accepts `"scope": "all"` (with optional
`"cwd"`, `"modified_after_ms"`, `"modified_before_ms"`, `"only_archived"`, and
`"limit"` `1..=1000`, default `1000`) to list saved sessions across all folders
under the shared sessions root without changing `ABI_REVISION`: each `"scope": "all"` entry adds
`"folder"`, `"folder_source"` (`"recorded"`, `"metawork_automatic"`, or
`"unknown"`), and `"in_current_folder"`, and the response adds `"truncated"`
and `"unreadable_folders"`; `"scope": "project"` (or omitted) requires `"cwd"`
and rejects `"scope": "all"`-only filter fields. `read_messages`, `session_occupancy`, `request_handoff`,
`rename_session`, `set_archived`, and `delete_session` resolve sessions by the
lexical `cwd` hash first without opening `cwd` on disk, falling back to
canonical `cwd` resolution (`invalid_cwd` when unreadable) only on a miss.

AgentCore ABI revision 40 carries `RunContextV1.job_id`, set only on a Host tool
call made by a background sub-agent, and the Session callback flag
`CALLBACK_FLAG_BACKGROUND_HOST_TOOLS` (4). With the flag off, a background
sub-agent is not offered the Host tools; Python and Node default it on. A
`destroy` or `stop_all` that finds a background job starting or running sends
the Host a closing notice (`background_host_calls_closing`) before it joins the
job threads. The wire rules, the notice's thread, and the one exception (a
rejected notice does not fail `destroy`) are in
[doc/AGENTCORE_BINARY_ABI.md](AGENTCORE_BINARY_ABI.md), the sub-agents section.
Revision 36 also adds the `request_overrides_unsent` event: before a Run's
first request, when the set changed, it names the `set_run_policy`
`request_overrides` (`temperature`, `top_p`, `prompt_cache_key`,
`parallel_tool_calls`, `response_format`) the Session's route leaves out, with
the route's `protocol` and a displayable `message`; Anthropic Messages leaves
out all five, Bedrock Converse `response_format`, `prompt_cache_key` and
`parallel_tool_calls` among others (the run policy section of
[doc/AGENTCORE_BINARY_ABI.md](AGENTCORE_BINARY_ABI.md) lists them for each route).
AgentCore ABI revision 40 exposes `RuntimeConfigV1.preview` as one bit per
feature (`METASK_AGENTCORE_PREVIEW_EXECUTE_CODE`, `_TEAMWORK`,
`_COMMENT_GUARD`, `_BACKGROUND_WATCHDOG`, `_MONITOR_EVENTS`, `_TASK_EVIDENCE`,
`_TASK_VERIFICATION`; `_ALL` sets every
bit; default 0); Python's `Runtime(preview=True)` and Node.js's
`new Runtime({ preview: true })` set every bit. The SDKs include `ExecuteCode`
when enabled. Selecting a preview built-in by name while its feature is
disabled is rejected.

`comment_guard` instructs agents to express intent in code and avoid adding
explanatory comments. Built-in Write, Edit, ApplyPatch and NotebookEdit check
proposed edits before writing. For each recognized language they compare
comment tokens, including repetitions, with the file or code cell being edited.
A new token produces a recoverable tool error with the path and line.
Shebangs and recognized tool directives are allowed. The lexical check covers
text with a known baseline and up to 512 KiB on each side. It uses the bundled
highlighter's string and comment rules, so language-specific constructs can be
misclassified. It skips Bash sources containing `<<`, and YAML and CSS files entirely. Writes by shell commands,
external tools and edits to unsupported formats rely on the prompt guidance.

`task_evidence` ties each decision to the task it settles. It changes the
`Task*` tools and adds one message at the end of a Run:

- `TaskUpdate` with `status=completed` requires `conclusion`, `basis` (the rule
  or requirement, quoted, with its source) and `evidence` (what was observed);
  `failed` and `deleted` require `conclusion`. A call that lacks one fails with
  `TaskEvidenceRequired` and changes nothing. A persistent `kg-*` task stores
  all three as its closure evidence; `TaskGet` returns them as `closure` for an
  in-session task.
- A closed task is reopened with `status=in_progress` or `pending` and
  `overturned_by`, the evidence or rule text that overturns the old basis. An
  in-session task keeps its id. A `kg-*` task is terminal in TinyKG, so a
  successor task linked by `derived_from` continues it, and the result names it
  in `reopened_as`.
- `TaskCreate` accepts `objects`, up to 200 names, and creates one task for
  each, titled `<subject>: <object>`.
- `TaskStop` stops background agent jobs only.
- When the model ends its turn, a Run that closed at least one task as
  completed gets one `[task review]` message listing the conclusions closed in
  that Run with their basis and evidence, and the model compares them with its
  final answer and files.

The runtime checks that the fields are present, not that a quotation is
accurate or that the conclusion follows from it. The list behind the review is
kept in memory: conclusions closed before a restart are in TinyKG only.

`task_verification` lets a task complete only after its check has run:

- `TaskCreate` and `TaskUpdate` take `verification`: `criteria`, what is checked
  and what counts as passing, and `command`, a shell command that exits 0 only
  when the criteria hold. `TaskUpdate` replaces it at any time while the task is
  open.
- `TaskUpdate` with `status=completed` and `TaskStop` fail with
  `TaskNotVerified`, and the task stays open, until exactly that command has run
  through `Bash` in this session, in an earlier turn and after the last observed
  file change, and exited 0. The last run of a command decides. A background run
  counts once `BashOutput` reports that it exited. Files written by running a
  task's verification command, such as build output, do not void other runs.
- A command that hides its exit code (an unquoted `;`, `|`, `||`, `&` or line
  break) or only prints text is refused when the verification is set.
- A persistent `kg-*` task stores the criteria, the command and its output with
  the closure evidence.
- `deleted` (`failed` for `kg-*` tasks) needs no verification.
- Without `Bash` in the request, a verification cannot be set, a task that has
  one stays open, and other tasks complete as before.

The runtime checks that the command ran and passed, not that it is the right
check for the criteria. File changes that the workspace observation does not see,
including those of subagents, do not void an earlier run, and runs are not kept
across a restart.

`monitor_events` turns `Monitor` from a job the model polls with `BashOutput`
into an event stream. Each non-empty stdout line of the monitored command is an
event (stderr is not); the lines found at a turn boundary, or while the agent
loop waits after the model ends its turn, form one notification:
`<task-notification><task-id>…</task-id><summary>Monitor event: "<description>"
…</summary><event>…</event></task-notification>`. Lines are cut at 500 bytes
and an event at 3000 bytes. A token bucket (10 notifications, one more every
2 s) limits the rate; batches over it are dropped and the next event starts
with `[N events suppressed — output rate too high]`, and a monitor that stays
over it for 30 s is stopped. The schema gains `timeout_ms` (default 300000,
1000 to 3600000): at that age the monitor is killed and the model gets one
notice to re-arm it; `persistent: true` removes the timeout. Its exit gives a
final notice (`stream ended`, `script failed (exit N)`, or `was ended by SIGTERM`
for a POSIX signal) instead of the generic
background-job exit text. A Windows shell crash adds the NTSTATUS shell-crash
sentence to the final notice, including when the command output is hidden;
background-job completion notices use the same sentence. Unlike job exit
notifications, events carry child
output into a user-role message, so the event text is XML-escaped, kept inside
`<event>` and labelled as output of the monitored command, not instructions
from the user. With the feature off, the `Monitor` schema, description and
results are unchanged.

## JavaScript tool orchestration

`ExecuteCode({code, timeout_ms?})` runs JavaScript in a per-session QuickJS
context. `await tools.Read(args)` and the equivalent interfaces for selected
built-in, Host and process tools enter the kernel's ordinary tool admission
and execution pipeline. Meta Code and its tools remain implemented in Zig.
The result contains the last expression, explicit logs and the inner call count;
intermediate tool results stay outside provider messages. This is a preview
feature: it is absent from the tool menu by default, and a guessed invocation
is rejected before creating a VM. Enabling preview admits it to the catalog;
Session tool selection and ordinary admission still apply. The normative behavior, limits and reset
rules are in [PROGRAMMATIC_TOOL_CALLING.md](PROGRAMMATIC_TOOL_CALLING.md).

## Provider selection surface

### Metask device OAuth and gateway

The Zig `Client` and `OpenAIClient` embed a `token_refresh` component that
owns refreshed tokens and retains previous tokens until client deinitialization.
Use `token_refresh.setRenewal(hook)` instead of assigning `pre_send_renewal`;
`token_refresh.disarm()` removes the 401 refresh callback and context while
leaving the renewal hook installed. Remove that hook with `setRenewal(null)`.
`setRefreshCallback` and `PreSendRenewal` are unchanged. A `RefreshFn`
(`token_refresh.RefreshFn`, aliased as `Client.RefreshFn` and
`OpenAIClient.RefreshFn`) takes `(ctx, allocator, stale_access_token)` and
returns the token allocated with that allocator, as `PreSendRenewFn` does.
This Zig field migration changes no HTTP protocol or AgentCore/SDK ABI.

`metacodes login --provider metask` performs the Metask JSON device flow:

* `POST $METASK_SITE_URL/api/oauth/device/code` (default site
  `https://www.metask-ai.com`) with `client_id=metacodes` and
  `scope=read model:invoke`;
* polling `POST $METASK_SITE_URL/api/oauth/token` with the device grant and
  `client_id` until approval; and
* atomically storing `access_token`, `refresh_token`, `expires_at`,
  `gateway_url`, `models_url`, and `client_name` in
  `$HOME/.metacodes/oauth/metask.json` (or `METACODES_OAUTH_DIR`).

When Metask sign-in replaces a stored session, the CLI stores the new one
before revoking the old one at `$METASK_SITE_URL/api/oauth/revoke` (#560).
Revocation has a 5-second timeout. A refusal or timeout produces a notice
and the sign-in still succeeds. The CLI skips revocation when the session is
stored again or when the old gateway URL has a different origin from
`$METASK_SITE_URL`.

The refresh grant sends only `grant_type=refresh_token` and the stored refresh
token. Metask rotates refresh tokens; persistence happens before the new access
token is used, and an `invalid_grant` is actionable as “log in again”. The
gateway origin comes from `gateway_url` or `METASK_GATEWAY_URL` (an origin, not
`/v1/messages`) and exposes both `/v1/messages` (Anthropic SSE) and
`/v1/chat/completions` (OpenAI SSE). Before each request of the session's
agent, its subagents and its in-process teammates, an access token within two
minutes of its expiry is refreshed first; a fresh one costs no request, and a
failed refresh sends the current token. A subagent or teammate that holds a
token the sign-in has since renewed is given the current one. A teammate run
as its own process (`--teammate-mode process`) keeps the token it was started
with. On a pre-stream `401` whose JSON error code is `token_expired`,
`invalid_api_key` (the sign-in was revoked, for example by a `/login` or
`metacodes login` in another process, which revokes the sign-in it replaces)
or `invalid_token`, those Messages and Chat Completions clients on the Metask
sign-in's route refresh once and replay the identical serialized request
once. The refresh first
re-reads the stored sign-in under the store lock: a newer one for the same
gateway is adopted without a token request, otherwise the stored refresh
token is exchanged; when that is refused the request ends `Unauthorized`.
A route bound with a key never takes the sign-in's token this way. Balance
errors and model-not-found responses are not refresh-retried.

Every gateway response captures the case-insensitive `X-Metask-Request-Id`.
Completed and failed requests are appended as one NDJSON record to
`$HOME/.metacodes/ledger/metask.ndjson` (or `METACODES_LEDGER_DIR`), with
server-reported usage only, local/server request ids, HTTP status, retry
attempt, outcome, and elapsed time. `metacodes ledger metask` prints the file.
AgentCore Sessions and `metacodes -p` enable this ledger with the shared
`api_metask_oauth.usesGateway(allocator, state_root, base_url)` Zig helper:
the address must equal the Metask gateway origin or start with that origin
followed by `/`. `METASK_GATEWAY_URL` takes precedence over the stored Metask
sign-in's gateway. The provider profile's name does not select the ledger;
`metask_ledger.protocolFor` still selects the protocol name. The interactive
CLI keeps its provider-name rule until its migration to AgentCore.
The schema-1 keys are `ts` (unix milliseconds), `session_id`, `provider_id`,
`protocol`, `model`, `local_request_id`, `server_request_id`, `http_status`,
`outcome`, `retry_attempt`, `input_tokens`, `output_tokens`,
`cache_read_tokens`, `cache_creation_tokens`, and `wall_elapsed_ms`; missing
usage on an error or interrupted stream is recorded as zero.

The historical `METASK_API_KEY`/`--api-key` path remains available only as an
explicit compatibility choice. It is never inferred in place of a stored
device-flow gateway; an explicit `--base-url` or `METASK_GATEWAY_URL` can be
used for deliberate legacy/local testing.

Route selection is provider-owned data, not a model-name convention. See
[Provider offers and control plane](PROVIDER_OFFER_ARCHITECTURE.md) for the
normative model; the entry points are:

| Surface | Contract |
|---|---|
| `--provider <id\|alias>` / `METACODES_PROVIDER` | resolve the route through the provider registry instead of inferring a transport from the model name |
| `METACODES_MODEL` | the model, as `--model` gives it (the flag wins) |
| `--preset <name>` / `METACODES_PRESET` | a named setup from `config.json` `presets` (#489), applied as the flags naming its route would: `--model`, `--channel` and `--reasoning-effort` replace one field for that run, `--provider`/`--offer` set it aside, nothing is written back. Below a preset named at start comes the one `directory_presets` remembers for the working directory (its git worktree root, else the directory), then the stored global default. A name `config.json` does not define stops the CLI with exit 2 and lists the presets |
| `<state root>/.env` | the install's local configuration, read once at start and never `setenv`: a layer below the process environment for the names it may set — every registered profile's `env_aliases`, the variables `config.json` names (`providers.<id>.credentials[].env`, `provider_catalogs.<id>.credential_env`), `METACODES_PROVIDER`, `METACODES_MODEL`, `METACODES_PRESET`; a provider's aliases are read from it only when the environment sets none of them. Request addresses (`METACODES_BASE_URL`, `METASK_GATEWAY_URL`, `METASK_SITE_URL`, `METACODES_KEY_CHECK_URL`, `METACODES_KG_URL`, any `*_URL`) are refused; other names are ignored with one warning listing them. Its `METACODES_PRESET`, else its `METACODES_PROVIDER` (else the one provider whose key it holds), applies only when no flag or environment variable names a provider or a preset, the working directory remembers no preset, no `global_selection` is stored and no Metask sign-in exists (`--api-key`, `METASK_API_KEY`, a key or older sign-in in `auth.json`, the Metask session `oauth/metask.json`); keys of several providers and no name choose none, and the run lists them. A `.env` anywhere else, the working directory included, is never read. `metacodes install` writes `<state root>/.env.example` on every install and upgrade and never touches `.env` |
| no usable credential | the headless command exits non-zero before making a model request. It prints the sign-in hint or the named provider's credential help. An incomplete Metask sign-in also exits before making a request. |
| stored default without a credential | a `global_selection` whose provider has no credential (a Metask one: no Metask session, no Metask key and no key in `auth.json`; a stored Metask route the session authenticates runs at the session's gateway, never at the compiled endpoint with the session's token, #527) is passed over for the levels below it, with one notice: `The default model, <provider> · <model>, has no key or sign-in; this session uses <model> · <origin>.` (on stderr) (#485) |
| Metask session, chosen model | a start on the Metask session with a chosen model (`--model`, `METACODES_MODEL`, `--provider metask --model`, `.env` `METACODES_MODEL` or `auth.json` `selected_model`) binds it from the gateway's `GET <gateway>/v1/models` list (#1559), read once at start and handed to the session, so the start makes no second listing. A chosen model is listed even with `METACODES_NO_PROBE` set, as the session's own listing was before; only when the gateway does not answer with a model list does it bind from the list kept on this machine, and with neither it keeps the compiled route. The route is the wire the list offers the model on: a model whose entry offers only `capabilities.endpoints.chat_completions` (its `messages` endpoint `false`, absent or not a boolean) binds `openai_chat` at `<gateway>/v1/chat/completions` and never `/v1/messages`; a model the list offers on both wires keeps Messages; an entry that declares neither keeps Messages as before. The AgentCore offer list (`offers` without `refresh`) answers a cold process with the list kept for the signed-in gateway, so a TUI start picks the same wire without asking the gateway. When that kept list is older than the gateway and a turn sent to Messages is answered `unsupported_endpoint`, AgentCore lists the gateway once and, if the current list offers the model on Chat Completions only, sends the turn once more to `<gateway>/v1/chat/completions` and keeps the session there (#1571); otherwise the turn ends with the refusal. The API-key route is unchanged: it lists Messages models only, and a gateway answer `unsupported_endpoint` to a request sent to Messages ends `-p` with `Metask does not serve this model on the endpoint this route sent it to. Send it to Chat Completions: --provider metask --openai-protocol chat_completions`; a refused request that already went to Chat Completions (`--openai-protocol chat_completions`) gets no such line (#1572) |
| `metacodes logout` | revokes the Metask session at `$METASK_SITE_URL/api/oauth/revoke` (bounded; a failure is reported and the local sign-out goes on), removes both Metask sign-ins (`auth.json`, `oauth/metask.json` with its refresh token) and a key stored with `login --provider metask`, forgets a stored default that resolves to Metask, and says which it removed; `METASK_API_KEY` left in the shell or `.env` is named, never removed. `logout --provider metask` is the same (#499) |
| `--channel <id>` | narrow to one endpoint/region/plan/account binding |
| `--offer <offer-id>` | pin one exact reproducible route |
| `--base-url <url>` | validated against the selected profile and route policy before any request URL is built; a trailing endpoint suffix matching the route's own suffix (`/chat/completions`, `/responses`, `/v1/messages`, or a custom route's `path_suffix`) is dropped once so the base and the full endpoint both send to the same URL without repeating the suffix; on an Anthropic Messages route a trailing `/v1` is also dropped before `/v1/messages` (`<url>/v1` and `<url>` both send to `<url>/v1/messages`), as it is for a `base_url` in `config.json` |
| `--openai-protocol <p>`, `METACODES_OPENAI_PROTOCOL` | on a provider whose route is not an OpenAI one (Anthropic Messages, Gemini, Bedrock Converse), moves the start to that provider's OpenAI route, the one of that protocol first, and says so in one line: `note: the OpenAI protocol <p> moves <provider> from its <wire> route to its OpenAI route: <endpoint>`. A provider with no OpenAI route, or a `--channel` or `--offer` that names its other route, exits 2 before any request, saying why. A start with no `--provider` (the model name picks the wire, `--base-url` is the full endpoint) has no OpenAI route to move to either: unless the model name picks OpenAI, it exits 2 before any request with the same line, naming the endpoint: `error: the OpenAI protocol <p> (--openai-protocol or METACODES_OPENAI_PROTOCOL) needs an OpenAI route, and <endpoint> has none: its route speaks <wire>. ...`. Metask keeps its own rule (Chat Completions at its gateway; `responses` exits 2) |
| `--response-format <fmt>` | sent on OpenAI Chat Completions and Responses (and as Gemini's `response_mime_type`). Anthropic Messages and Bedrock Converse have no such field: on such a route the request goes without it and the session warns once: `warning: --response-format <fmt> is not sent: <Anthropic Messages or Bedrock Converse> has no response_format field. Ask for JSON in the prompt, or use an OpenAI route (--openai-protocol).` |
| `--check-providers` | validate the configuration and print every route it produces, then exit; no credential is resolved and no request URL is built |
| `METACODES_LOGIN_CALLBACK_TIMEOUT_MS` | how long `metacodes login`'s browser sign-in and `metacodes mcp login` wait for the browser to come back (default 600000, ten minutes; `0` waits without a limit); then they exit 1 and store nothing, and `metacodes login` names the device-code sign-in (#722, #740) |
| `CLAUDE_CODE_MAX_RETRIES` | maximum total physical attempts for a provider request (the first attempt included; `0` and `1` both make 1 attempt). When unset, requests use independent per-category defaults: up to 3 attempts for a response-head timeout (`METACODES_STREAM_IDLE_TIMEOUT_MS`), a 600000 ms (10 minute) awake-time retry budget (excluding system sleep, starting on the first pre-send failure, resetting once connected, up to 64 attempts at a 10000 ms backoff cap) for pre-send connection/DNS/routing failures, per-attempt 30000 ms connect timeouts (including stalled TLS handshakes), and direct-connection TLS handshake disconnects observed on the same socket (peer reset, write/read network disconnect or timeout, 0-byte EOF, or truncated `0x16` handshake EOF, including `NO_PROXY` bypasses; exact Windows disconnect error names remain to be verified on Windows CI), up to 3 attempts for other TLS handshake failures (`TlsInitializationFailed`, such as certificate/hostname verification errors, TLS `0x15` alerts, plaintext HTTP ports, non-TLS banners, or TLS failures inside an HTTPS `CONNECT` proxy tunnel), and up to 10 attempts for `429`, `5xx`, and post-send transient disconnects. When explicitly set to `N`, all retriable categories use at most `max(1, N)` total attempts (no 10-minute budget or 3-attempt head-timeout cap; `TlsInitializationFailed` remains capped at `min(max(1, N), 3)`; pre-send connection failures including TLS handshake disconnects keep the 10000 ms backoff cap). Each mid-stream cut re-issue gets its own allowance of up to `max(1, N)` attempts (or the default category limits when unset). Evaluation-gated runs keep a fixed limit of 3 attempts |
| `METACODES_STREAM_IDLE_TIMEOUT_MS` | stream liveness, **head phase**: a request whose connection stays open but delivers no byte before the response head for this long (default 120000; 0 disables liveness monitoring and the 30000 ms per-attempt DNS/TCP/TLS connect timeout) is shut down by the client's monitor and retried up to 3 total attempts by default (unless `CLAUDE_CODE_MAX_RETRIES` overrides it). Nothing in a blocked socket read notices an abort flag; this is what turns a silent gateway or proxy into a bounded failure instead of a frozen session. Progress is measured per SSE line, not per parsed event: a tool call's `input_json_delta` frames and unknown events keep the request alive, but keepalive lines (`event: ping`, `data: {"type":"ping"}`, `:` comments) do not — they prove the gateway connection is up, not that the model is producing (2026-09-23: a gateway pinged every 15 s for 55 minutes over an upstream that produced nothing) |
| `METACODES_STREAM_BODY_IDLE_TIMEOUT_MS` | stream liveness, **body phase** (response head accepted): unset = automatic, `clamp(max_tokens × 100 ms, 600000, 1800000)` — a gateway may generate an entire tool call before writing a byte of it, so the tolerated silence scales with the response the request allows; an explicit value is a flat limit in ms; 0 disables body-phase monitoring. Past the limit the client shuts the connection down, the turn ends with `StreamStalled` and the TUI reports `Response body timeout: no byte for <idle> ms (limit <limit> ms)…` when the connection itself went silent, or `Response body timeout: no model output for <idle> ms, but gateway keepalives kept arriving (last byte <n> ms ago…` when a gateway kept the connection alive over a dead upstream — instead of the generic failure text. A user cancel (Ctrl+C/Esc) that wakes the blocked read is reported as an abort, never as an API error, and the streamed prefix is kept as partial text. A body-phase stall after visible output (text, thinking or a tool call) is not retried automatically in the TUI (the streamed prefix cannot be pretended away); a stall, a stream that ended without a stop report, or a dropped connection before any visible output is re-sent once (an in-stream server error, reported as `API error frame: …` on every wire, is not). Independently of this limit, once an endpoint has been seen to send keepalives mid-stream (three pings or SSE comments, each ending a silence of at least 2 s), a streamed body with no byte at all, keepalives included, for max(4 × the longest such interval, 2 minutes) is judged a dead connection and reported as `Connection dead: no byte for <n> ms, not even a keepalive…`; 0 here disables that rule as well |
| `metacodes login --provider <id> --oauth-token-json <file>` | import an OAuth token into that provider's own store; refresh, single flight, and rotated-refresh persistence then run themselves |
| `metacodes login --provider <id> [--key-page <page>] [--api-key-stdin] [--no-check]` | for a provider that declares key pages and no sign-in it can run — every built-in vendor but Metask: `openai`, `gemini`, `qwen`, `minimax`, `kimi`, `deepseek`, `zai-coding-plan`, `kimi-code`, `bedrock` (OpenAI's OAuth sign-in runs instead once an OAuth client is configured for it, or with `--client-id`): open the key page (the one for the default channel's region; `--key-page` picks another), read the pasted key with echo off (or from stdin, or `--api-key <key>`), check it with a GET the provider does not bill, the key placed where the provider's requests carry it (Gemini's `x-goog-api-key`), and store it in `<state root>/keys/<id>.json` (0600). A 401/403, or what the provider words as a wrong key (Gemini's 400 `API_KEY_INVALID`), refuses it; nothing is stored then. Only that provider's resolution reads the file, after its environment aliases: when one of them is set in the shell or in `.env`, the login says so by the variable's name (`warning: DASHSCOPE_API_KEY is set in your shell and is used before the stored key: …`); `metacodes logout --provider <id>` removes it. `METACODES_KEY_CHECK_URL` (https, or http to a loopback host) replaces the check URL for a local mock |
| `~/.metacodes/config.json` | `schema_version`, `config_revision`, `providers` (with per-provider `credentials` by environment-variable reference), `custom_providers`, `provider_catalogs`, `aliases`, `global_selection`, `presets` and `directory_presets` (#489), `recent_operation_ids`; written atomically, other keys preserved. The same file declares MCP servers under `"mcpServers"` (Claude Code's schema; the legacy `"mcp_servers":[{"name":"<id>","command":[...]}]` array still works), and Claude Code's `~/.claude.json` / `.mcp.json` and Codex's `config.toml` servers are read too — see [Skills and MCP servers](SKILLS_AND_MCP.md). Each connected server's tools register as `mcp__<id>__<tool>`: sent from the first request when the schemas of the MCP tools startup connects come to at most 27,500 estimated tokens, otherwise deferred (listed under the prompt's `# Deferred tools`, fetched with `ToolSearch select:mcp__<id>__<tool>` and called through `CallTool`), `/mcp` shows every configured server and why any failed, and `ListMcpResourcesTool` fails with `capability_unsupported` when nothing is |
| `<session_dir>/runtime-selection.json` | `session_selection`; a session-scoped choice never reaches `config.json` |
| `packages/ai/src/provider/control_plane.zig` | `model.list`, `model.describe`, `selection.validate`, `selection.resolve`, `selection.commit`, `quote.estimate`, replayable event journal |

### Network proxy

Model requests and the model-list fetch read the standard proxy variables of
the `metacodes` process. An `http://` endpoint reads, in order, `http_proxy`,
`HTTP_PROXY`, `all_proxy`, `ALL_PROXY`; an `https://` endpoint reads
`https_proxy`, `HTTPS_PROXY`, `all_proxy`, `ALL_PROXY`. The first variable that
holds a usable proxy wins. These requests are model requests (Messages,
OpenAI-compatible, Gemini and Bedrock endpoints), the model-list and catalog
fetches, and a web search that runs through the model provider. Login and
OAuth, MCP over HTTP and SSE, telemetry and feedback do not read these
variables. `web_fetch`, `metacodes update` and the installer download through
`curl`, which reads its own proxy variables.

- Only `http://` proxies are used, and a proxy address may omit the scheme.
  Credentials in the address are sent as basic authentication and are never
  printed.
- A variable that names another type (`socks5://`, `socks5h://`, `socks4://`,
  `https://`) or holds a malformed address is skipped in favour of the next
  variable. When no variable holds a usable proxy, a skipped unsupported type
  connects directly, and the first such skip in a process writes one line that
  names the variable to the log at the `warn` level. The default log level does
  not show it; `METACODES_LOG=warn` does. A malformed address fails the request
  with a configuration error that names the first malformed variable.
- These connect directly without a proxy: `localhost`, `*.localhost`, and
  literal IP addresses in `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`,
  `192.168.0.0/16`, `169.254.0.0/16`, `0.0.0.0`, `::1`, `::`, `fc00::/7`,
  `fe80::/10`, and IPv4-mapped forms of these. Only literal addresses are
  checked; a name is never resolved to decide.
- `no_proxy` and `NO_PROXY` are both read, and a match in either one connects
  directly. Entries are exact hosts, domain suffixes (`example.com` or
  `.example.com`), `*`, an optional `:port`, IP literals, or CIDR ranges
  (`203.0.113.0/24`, `2001:db8::/32`). A trailing dot is ignored, and an IPv6
  address matches whatever spelling it uses. A malformed CIDR entry is skipped
  and matches nothing.
- A proxy that is set but not running fails the request with
  `Proxy unreachable`, naming the variable. A failed TLS handshake through a
  proxy keeps the usual TLS retry limit. Neither falls back to a direct
  connection.

### Session auto-title

A persisted interactive session whose Host asks for a title (see the opt-in
paragraph below) generates a one-shot background title after the first
completed assistant turn (`end_turn`), persisting it to `meta.json` as
`auto_title` without modifying `Conversation`, `transcript.jsonl`, or the
main-conversation prompt cache prefix. Requests use an isolated system prompt,
`tools = null`, a 1,000-byte user excerpt (expanding Skill invocations to
`/<name> <args>` and skipping host/context injections), an optional 400-byte
assistant text excerpt, a 256-byte visible `text_delta` cap, a 6-second wall-clock
watchdog, pre-flight `cost_budget_usd`/`request_gate` gating, and once-only
side-channel cost accounting. Lock edges are strictly acyclic:
`AutoTitleRunner.mutex` -> `RequestAbortRegistry.mutex`, independent
`Writer.flush_mutex`, and independent `AutoTitleRunner.sink_mutex` ->
`AutoTitleRunner.pending_title_mutex`.

Only a title response that finishes normally (`end_turn`, `stop_sequence`, or
a stop reason this build does not recognize) is used. A response that stops on a
refusal, a content filter, `max_tokens`, a context-window overflow,
`pause_turn`, a malformed tool call or output, or a cancellation is discarded,
and so is a stream that fails before it finishes: `auto_title` stays empty, the session
keeps its first-prompt title, and the request's cost is still recorded. The
Run that started the request reads `config.json` and `METACODES_AUTO_TITLE`
once, and the background request follows that decision. The title request
takes its endpoint, model, auth scheme and credential together, under the
session lock, when it is prepared; a route, model or provider switch after
that (a `/model` queued during the reply, or a Host's `set_route` right after
the Run) does not change them, so one provider's key is never sent to another
provider's endpoint.

Host opt-in and configuration precedence: since AgentCore's revision 37,
`SessionCreateConfigV1.auto_title_code` defaults to `DEFAULT` (0), which leaves
background auto-title off until a Host explicitly opts in with `ON` (1)
(`OFF` (2) also disables it, and checkpoint-restored sessions keep it off).
When a Host opts in with `ON` (1), precedence is `TTY_SKIP_MODEL=1` (force
off), then `METACODES_AUTO_TITLE` (`1`/`true` or `0`/`false`; empty/invalid
treated as unset), then the root `"auto_title"` boolean in
`<state root>/config.json`, then the default `true`, still subject to `cost_budget_usd`/`request_gate` and the low-cost
provider matrix. Headless `-p`, subagents (`agent_depth > 0`), and
teammates/swarm members never trigger title generation. Title updates are
delivered via `session_title_updated` on `poll_events` or Run (when
`CALLBACK_FLAG_EXTENDED_EVENTS` is set).

Display labels (`display_label`) disambiguate duplicate effective titles within
the same `(cwd_hash, effective_source)` group using the local timezone (UTC
`created_at_ms` stays unchanged on disk). On POSIX, local timezone conversion
uses the historical offset at `created_at_ms`; on Windows, local timezone
conversion uses the current timezone offset only, so historical sessions
created across a DST change may show a 1-hour offset difference.

Per-provider low-cost selection matrix (`packages/coding/src/core/session_autotitle.zig`,
keyed strictly by concrete `provider_id`, never `model_tiers`):

| Provider ID | v1 Strategy | Model / Parameters |
|---|---|---|
| `gemini` | Enabled | `gemini-3.8-flash`, `reasoning_effort = low` |
| `deepseek` | Enabled | `deepseek-flash`, thinking disabled (`none`); `max_tokens = 64` on Anthropic wire |
| `qwen` | Enabled | `qwen3.8-flash`, thinking disabled (`none`); `max_tokens = 64` on Anthropic wire |
| `minimax` | Enabled | `MiniMax-M3.1-Flash`, `reasoning_effort = low` |
| `zai-coding-plan` | Enabled | `glm-5.3-flash`, `reasoning_effort = low`; `max_tokens = 64` on Anthropic wire |
| `metask` | Catalog-gated | With the model catalog of the session's own Metask gateway (Messages or Chat Completions wire): the current model when the catalog says it is served on `/v1/messages` and its reasoning can be turned off (`reasoning.disable.supported`) or it has none (`reasoning.supported: false`); else the first lightweight model of the same vendor (a `haiku`, `flash`, `lite`, `mini` or `nano` id) the catalog says the same of; else skipped. A model whose catalog entry lacks these fields counts as one whose reasoning cannot be turned off. The request goes to `/v1/messages` on the gateway's origin with the session's credential, `max_tokens = 64` and thinking disabled. No model of another vendor is borrowed. Without such a catalog: `claude-haiku-4-5-20251001` when the default endpoint's catalog lists it, else the current Claude 3.x/4.x model on the Messages wire with thinking disabled (`none`) and `max_tokens = 64`; other models skipped |
| `bedrock` | Model-gated | Current Claude `<= 4.x`/`5.0` (non-`adaptive_only`) with thinking disabled (`none`) and `maxTokens = 64`; others skipped |
| `kimi` | K2 only | Legacy K2 with thinking disabled (`none`); K3 and K2.7 skipped |
| `openai`, `chatgpt-codex`, `openrouter`, `kimi-code`, custom providers | Skipped in v1 | Keeps `title_guess` |

A committed route is broadcast on the UI event stream as `config_changed` →
`route`, carrying provider, channel, protocol, wire model id, offer id,
credential *reference*, and scope. The model name alone cannot identify a route,
so a name-only broadcast would announce a change an out-of-process client cannot
tell apart from another; the credential reference travels and the secret does
not.

A newer `config.json` `schema_version` is rejected rather than merged. Sessions
that name no provider keep the historical Metask credential and model-inference
path unchanged.

## Edit and rerun

A host can replace a user message and rerun from that position (#432).
Messages are numbered from 1 across the whole history, including compacted
messages. The conversation becomes `1..n-1` followed by the replacement
text. Rewinding drops the original message and all subsequent messages.

- **Persistence.** Dropping messages rewrites the transcript from the live
  conversation at its next flush so a resumed session has the edited history.
- **Refusals** change nothing and run nothing. Each names its reason
  (`conversation.RewindError`): `PositionOutOfRange` (no message `n`),
  `NotUserMessage` (a reply, a tool result, or text the runtime wrote),
  and `PositionCompacted` (the message is behind the compact boundary, so the
  context before it exists only as a summary and cannot be rerun). A message
  at or after the boundary can be edited; the summary stays its preceding
  context, as in every request since the compaction.
- **Context only.** Files written, commands run and other effects of the
  dropped turns stay. Rewinding clears the must-read-first record because
  the rerun's context no longer shows what was read.
- **Hosts.** The Run's `user_message` line carries the text and `"replaces":n`
  ([Wire lines](#wire-lines-for-out-of-process-hosts)). A Zig Host calls
  `AgentSession.rewindToUserMessage(position)` while idle and then runs the
  edited text; `SessionHost` does both for a submission with `.replaces`
  (see [SessionHost](#sessionhost-a-multi-session-service-for-network-hosts)).
  An AgentCore Host calls `session_control->rewind_to_user_message(session,
  position, out_error)` (revision 27, #441) while idle and then runs the
  edited input: the three refusals are the public statuses
  `MESSAGE_POSITION_OUT_OF_RANGE` (31), `NOT_USER_MESSAGE` (32) and
  `MESSAGE_POSITION_COMPACTED` (33), and a checkpoint exported afterwards
  holds the edited Conversation, so a restored Session continues from it
  (see [Edit and rerun](AGENTCORE_BINARY_ABI.md#edit-and-rerun)).

## CLI surface

> Historical interface of the former Metacodes CLI. This fork delivers the
> [AgentCore SDK](../sdk/README.md).

`metacodes --help` summarizes everyday commands and options, while
`metacodes --help-all` enumerates the full flag set (routing, server, plugins,
and evaluation gates) and is the authoritative pre-1.0 surface;
`metacodes --version` prints one line, `metacodes <semver>`
(with `+<commit12>` on a `-dev` build, plus `.dirty` when the tree was dirty).
`metacodes --version --verbose` prints that line followed by the build identity
(commit and dirty state, Zig, target and optimize mode, AgentCore ABI revision,
config schema, the ripgrep and TinyKG versions with the digests the vendored
manifests pin for the target, layout).
`metacodes --version --json` prints that identity as one JSON document:
`{name, version, commit, dirty, zig, target, optimize, release_layout,
contract: {binary_abi_version, binary_abi_revision, config_schema_version},
expected_runtime_assets: [{name, version, sha256}]}`, where `sha256` is null
when the vendored bundle has no artifact for the target. `metacodes doctor
[--json | --plain] [--strict]` reports where ripgrep, TinyKG (CLI and daemon) and the
Lean governance kernel resolve from (`source`: `env`, `config`, `adjacent`,
`path`, `fallback`; the kernel is checked twice, as `formal_kernel` and
`project_kernel`, both naming the one `metacodes-lean-kernel` binary), the SHA-256 of each resolved file, the digest the file is
held to (the build's pin, or the environment pair's digest for a kernel named by
`METACODES_LEAN_KERNEL_PATH`/`_SHA256`), `match`, and
`provenance`: for the kernels, whether the sidecar beside the kernel is a valid
manifest for *that* kernel (`formal_kernel`: the v4 manifest plus build
receipt; `project_kernel`: the v6 manifest); for `tinykg`/`tinykgd`, whether
the staging receipt beside the binary (`<name>.provenance.json`,
`metacodes.tinykg-binary-receipt/v2`) describes that file (recorded digest,
role, version line, storage contract, and for a bundled binary its bundle key
and source commit), null when there is no receipt; null for ripgrep. A
`provenance` of false fails `--strict`. At a terminal the report is a readable
summary (one line per component, digests shown only on a mismatch, a closing
verdict; colour unless `NO_COLOR`); `--plain`, and any output that is not a
terminal, keep one `key=value` line per check, which scripts parse; `--json` emits
`{checks: [{name, resolved_path, sha256, expected_sha256, match, source,
provenance}]}` with `name` in `ripgrep`, `tinykg`, `formal_kernel`,
`project_kernel`, `tinykgd`, plus a `kg` object when the TinyKG diagnosis could
be built and a `local_config` object for `<state root>/.env`
(`{path, state, accepted, ignored, malformed_lines, permissions}`: the names a
session reads from it and the names it ignores, never a value; `state` one of
`absent`, `read`, `unreadable`, `not_a_file`, `too_large`, `no_state_root`;
`permissions` the POSIX mode as `"0600"`, null on Windows); the plain form adds
a `local_config` line, and neither affects `--strict`. `--strict` exits 1 when a binary is unresolved or mismatched, when a
resolved kernel's `provenance` is not `true`, or when an environment override
was present but resolved nothing (`source: "env"` with a null `resolved_path`);
an unpinned kernel or daemon may be absent. `metacodes terminal-setup --restore
[--terminal <name>] [--keybindings <file>]` undoes key bindings installed by a
previous version. It exits 0 when restoration succeeds or nothing is recorded,
1 on a restore failure, and 2 for a usage error.
`metacodes mcp login <server> [--no-browser]` runs the MCP OAuth flow for a
configured HTTP or SSE server and stores the token that later sessions send and
refresh; `metacodes mcp logout <server>` forgets it and `metacodes mcp list`
prints each configured server's transport, how it authenticates and, unless
`--no-check`, whether it connects; they exit
0 on success, 1 when the server is unknown, is not a URL server, already sends
a configured `Authorization`, or the login fails (including a server that
answers the new token with 401 or 403, and a browser that does not come back
within `METACODES_LOGIN_CALLBACK_TIMEOUT_MS`; nothing is stored then), and 2
for a usage error
([SKILLS_AND_MCP.md](SKILLS_AND_MCP.md#authorization-oauth)).
The flag surface is fail-closed: an unknown flag or a positional argument
exits with code 2 and names the offender, and so do `--model`, `--base-url`,
`--api-key`, `--settings`, `--allowedTools`/`--allowed-tools`,
`--disallowedTools`/`--disallowed-tools` and `--add-dir` given without a
value (`error: missing value for <flag>`). No unknown argument is silently
ignored, because evaluation harnesses pass treatment configuration through
this surface. Headless
automation uses `-p/--print` (or `-` for stdin) with `--json`/`--stream-json`
NDJSON output; introspection uses `--dump-prompt` and `--dump-plugins`.
Two independent preview features default to off and are selected only by
their own switches; the shared preview setting neither selects nor blocks them.
`--harnessmm` / `--no-harnessmm`
enables bounded runtime EDGs, guarded reuse of decisions through the native
tool dispatcher, and durable callback-substitution certificates; the
[HarnessMM protocol](HARNESSMM_PROTOCOL.md) defines supported guards and
conservative fallback. `--rsi` / `--no-rsi`, with `--rsi-policy <file>`,
enables the evolved procedural instruction and its own local ridge router
together. With RSI off, its policy is not opened or required; with HarnessMM
off, plans are not admitted and certificates are not read or written. Neither runtime switch
starts optimization. The [RSI protocol](SKILL_RSI_PROTOCOL.md) defines offline
training, budgets, exact features, hash binding and host-origin injection.
Zig consumers use `harnessmm`, `skill_rsi`, and `agent_loop.Options.harnessmm`,
`rsi` / `rsi_policy`. Explicit child
selections use the matching `subagent.SpawnOptions` fields; fresh children
default to no selection, while background root continuation retains it.
The policy is borrowed for the run or job lifetime. Restoring a conversation
does not restore feature permission or execute historical graphs; inactive
host guidance is omitted only from provider projection. C ABI layouts are
unchanged by these selections and AgentCore Sessions do not implicitly inherit CLI features.
`metacodes update [--check] [--version X.Y.Z] [--release-base <url>]
[--allow-downgrade] [--no-sdk] [--ignore-running] [--skip-lean] [--json] [--verbose]` brings the install
the executable belongs to up to date from CloudBase, the default release base for every
install; a development install is replaced by the release (doc/UPDATE_DESIGN.md §15).
`--release-base` names another base for one run and is not recorded.
- **Lean component:** a downloaded Lean kernel that matches the new version's
  pin is kept. The new version's is downloaded when the install had a
  downloaded one or any project on the machine has active project rules
  (`metacodes lean status --json` reports `active_rules`), unless
  `--skip-lean` or `lean_kernel.auto_download: false`. The two kernels 0.18.2
  bundles are removed and do not count as a downloaded one. After a downgrade
  (`--allow-downgrade`) succeeds, any leftover Lean component files under
  `<prefix>/libexec/metacodes/` whose digest does not match the target
  release's pin (and transient installer leftovers) are removed so older
  releases do not retain stale Lean binaries (`--check` notes this beforehand
  without changing disk); a failed downgrade leaves the existing Lean install
  intact. A failed download
  is a `warning:` line naming `metacodes lean install [--from <archive>]`; the
  update still exits 0. Otherwise no Lean request is made. `metacodes install
  --upgrade` does the same and takes `--skip-lean` too.
- **Exit codes:** 0 when it is done or there is nothing to do, 1 when it is
  refused or fails, 2 for a usage error, and 3 with `--check` when an update
  or repair is available.
- **`--json` result:** one document on stdout,
  `{action, source, from, to, prefix, origin, sdk, checked_only,
  stopped_services, running_sessions, sessions, services, notes}`.
  - `stopped_services` and `running_sessions` are what a real run did: the
    TinyKG service pids it stopped and the session pids it left running
    (`--ignore-running`). They are always empty under `--check`.
  - `sessions` and `services` are what `--check` found when an update or
    repair is available: the session pids that would refuse the update and
    the TinyKG service pids a real run would stop. The exit code stays 3
    either way. They are always empty without `--check`.
  - `action` is `up_to_date`, `newer_installed`, `upgrade`, `downgrade`,
    `repair` or `rebuild`.
  - `source` is `release` or `checkout`.
  - A failure prints `{action: "refused", error}` instead.
Invoking `metacodes` without arguments prints help. A process that suspends
with `--suspendable` writes its session ID and can be continued by a new process
using `--session <id> --resume-response <json>` with the same state directory.
The response may also be supplied as `@file`. Every
NDJSON line is valid UTF-8: string fields go through the repository's JSON
encoder, which replaces bytes that are not valid UTF-8 (binary tool output,
such as a PDF read with `Read`) with U+FFFD while `content_bytes` and
`input_bytes` keep counting the raw payload; a `text`/`thinking` delta cut
inside a multi-byte character is held back and rejoined with the next delta of
the same kind, and a character the block ends without completing is emitted
as one U+FFFD line rather than dropped. The terminal `type:"result"` line
includes `usage_status:"known"|"unknown"`: `unknown` means the successful
provider response supplied no readable usage object (including a usage tail
lost after a reported stop), so its numeric usage and cost fields are
placeholders rather than a claim of free work. Explicit numeric zero usage is
`known`. When a configured MCP server did not connect, the result line carries
`mcp_unavailable: [{"name", "detail"}]` (the reason `/mcp` shows, with the
`metacodes mcp login` command for a server that answered 401), and the run
writes one `warning: MCP server '<name>' did not connect: <detail>` line per
server to stderr before it starts; with every server connected, neither
appears. When the settings turn the sandbox on, the result line carries
`"sandbox":"on"`, or `"sandbox":"unavailable"` on a machine without one
([SANDBOX_DESIGN.md](SANDBOX_DESIGN.md)); otherwise it has no such field. Flag removals or semantic changes require a changelog entry.

### System-One memory advisor (optional)

A self-hosted Jev System-One judge can advise four memory decisions (scoped
recall injection, `KgRecall` evidence, `KgRemember` relations, enumeration
intent). It is off until a service is named: by the `jev` object of the
install's `<state root>/config.json`, each field overridable by its
`METACODES_JEV_*` variable. The CLI names none, so `metacodes doctor` of a fresh
install reports `jev_advisor off … source=none` and nothing of a session
reaches a Jev server (#474; until then the CLI fell back to the built-in
service, plain HTTP to a public address). A host that sets
`Config.jev_builtin_default` (no host in this repository does) falls back to
that built-in service — `metask-jev-4b` at `http://58.211.6.133:10420` in
`advisory` mode, advising `scoped_recall` only — when neither names a `url`.
To use that service from the CLI, write its settings down once
(doc/JEV_SYSTEM_ONE.md §7 has the object). The default applies as a whole: a
layer that names its own `url` starts from the plain defaults (`shadow`, no
model pin, every surface), while one that only sets `mode`, `timeout_ms` or
`decisions` tunes the default service, or tunes nothing when the host takes no
default. An `off` or empty `url` from any layer
(`"jev": false`, `"jev": {"url": "off"}`, `METACODES_JEV_URL=off`) turns it
off; the build exports `METACODES_JEV_URL=off` to every step it runs. It is
evidence only: it never gates a tool, a permission, a budget, or a TinyKG
write. Design, failure semantics and evaluation: [JEV_SYSTEM_ONE.md](JEV_SYSTEM_ONE.md).

| `jev` field | Override | Contract |
|---|---|---|
| `url` | `METACODES_JEV_URL` | judge origin (`http(s)://host[:port]`); absent everywhere means no advisor (the built-in default only for a host that sets `Config.jev_builtin_default`; the CLI does not); `off` or blank disables the advisor |
| `mode` | `METACODES_JEV_MODE` | `shadow` (when unset: consult and journal, provider-visible bytes unchanged) or `advisory` (the built-in default; judgments change injections and annotate `KgRemember` results) |
| `timeout_ms` (integer) | `METACODES_JEV_TIMEOUT_MS` | per-consultation deadline, default 2500, 100–30000; a miss falls back to the unadvised path with no retry |
| `model` | `METACODES_JEV_MODEL` | expected model id; a response from any other model, or one that reports a priced tariff, is refused |
| `decisions` (array of names, or a comma-separated string) | `METACODES_JEV_DECISIONS` (comma-separated) | subset of `scoped_recall`, `memory_relation`, `enumeration_intent` (default: all, except `scoped_recall` alone for the built-in default); a surface left out behaves exactly as with no advisor, and an unknown or empty list disables the advisor; the retired `recall_evidence` is skipped with a warning, so a list naming only it is empty |

An unknown key in the `jev` object, a value of the wrong type, or an invalid
value disables the advisor with a warning rather than falling back to a
default. `metacodes doctor` reports the effective state, URL and source
(`jev_advisor <off|shadow|advisory|invalid> url=… source=<none|default|file|env|file_and_env> error=…`;
`"jev"` in `--json`); it never affects `--strict`.

Every consultation emits a `system_one_decision` event
(`schema_version: metacodes-system-one-decision-v1`): decision, question set,
mode, outcome, `actuated`, request SHA-256, model, latency, and
judged/positive/changed counts. The scoped-recall decision goes to the
evaluation event stream; the tool-surface decisions (KgRecall, KgRemember,
enumeration) go to the session's tool-observation journal. A user interrupt
during a consultation surfaces as `Aborted`, never as a fallback.

### Model tiers

Subagent and skill model pins accept tier names — `low`, `mid`,
`high` (legacy aliases `haiku`/`sonnet`/`opus` map to the same tiers) — which
resolve against the current provider's tier table in
`~/.metacodes/config.json`:

```json
"model_tiers": {
  "openai": {
    "low":  {"model": "gpt-5.6-mini", "effort": "medium"},
    "high": {"model": "gpt-5.6-sol",  "effort": "xhigh"}
  }
}
```

The table is keyed by provider kind (`anthropic`/`openai`/`gemini`/`bedrock`;
`bedrock` serves every route on the Bedrock Converse wire, whose tier models
are Bedrock model or inference-profile ids such as
`us.anthropic.claude-haiku-4-5-20251001-v1:0`) so one
user-level file serves any `--provider` session without cross-provider model
injection. An unconfigured tier inherits the session model and effort — there
are no built-in per-provider model IDs. A tier's optional `effort` is the
canonical `none|minimal|low|medium|high|xhigh` scale; each model family's
dialect translates it to its own wire format and level count (OpenAI
`reasoning.effort` full scale; GLM `reasoning_effort` pass-through; Kimi
K2.6/K3 three levels; DeepSeek two levels; MiniMax M3 three states
`disabled|adaptive|enabled` with M2.x always-on; Anthropic adaptive thinking
plus `output_config.effort`, whose vocabulary is `low|medium|high|max` — the
canonical top level `xhigh` is sent as `max` on every Anthropic-compatible
route, including GLM behind the Metask gateway). `--reasoning-effort max`
is accepted as an alias for `xhigh`.
Explicit `effort:` in an agent definition wins over the tier's effort. The
built-in `Explore` agent pins the `low` tier.

### Model prices

Cost estimates (the session's cost line, `/cost` in the built-in Zig interface, evaluation budgets, the
isolated verifier and the Teamwork ledger) use metacodes' built-in price
table, which charges a model it does not know at the Sonnet fallback rates.
`~/.metacodes/config.json` can price models itself, in USD per million
tokens:

```json
"model_prices": {
  "DeepSeek-V4.1-Flash-1017": {"input": 0.15, "output": 0.6, "cached_input": 0.003}
}
```

A key matches the session's model case-insensitively: the full model id
first, then the id without its first `provider/` segment
(`gateway/acme/model` matches `acme/model`, never `model`; with keys for
both `model` and `acme/model`, the session model `acme/model` takes the
latter). `input` and `output` are required; `cached_input` and
`cache_write` default to `input`. A malformed table (an unknown field, a
negative or non-numeric price) is ignored with a warning, and costs keep the
built-in table. A configured price is a declaration, not a bill: its
evaluation provenance is `user_config_model_prices`.

### Multimodal image input

User messages can carry first-class image content alongside text. Core
represents a conversation block as `Block.image {media_type, data}` (base64
payload, MIME at least `image/png` and `image/jpeg`), ordered freely between
text blocks; the projection to the provider request preserves that order.
Headless runs attach images with `--image <path>` (repeatable, order kept,
png/jpg/jpeg/gif/webp by extension, verified by file signature and relabeled
to the sniffed format when a supported image has the wrong extension, 3.75 MB
raw per image; non-image files fail with an error); the prompt text plus the
images become one multimodal user message.

Each provider dialect translates the neutral image block to its native wire
form (`Dialect.serializeImagePart`): Anthropic emits a base64 `image` source
block, OpenAI-compatible endpoints emit an `image_url` data URL content part
(the Responses protocol emits `input_image`), and Gemini emits an
`inline_data` part. Capability is per-model data
(`ModelProfile.supports_image_input` with `ModelProfile.image_input_source`,
queryable as `Capability.image_input` or, with its source, as
`Provider.imageInput`): a model without vision fails a request carrying an
image in user input with `error.ImageInputUnsupported` before any network
I/O — an image in user input is never silently dropped, OCR'd, or replaced
with placeholder text (an image *tool result* that cannot be sent becomes an
explicit placeholder; see below). The same declaration can carry the model's
input window and output limit (`Declaration.max_input_tokens` and
`max_tokens`, or `ModelProfileV1` over the ABI); they outrank
`models.toml`, the catalog (the provider's model listing: the CLI reads it at startup on the Messages route and on the Metask chat route; a custom OpenAI-compatible or Gemini route does not fetch `/v1/models` at startup, so its listing is not used), the built-in
profile limits and the defaults. The built-in profile limits (window and output
limit) apply only at that provider's official endpoint; at any other endpoint
(a `base_url` override, a gateway, a local model, a custom route) they are not
used, the window falls back to the route's default, and no built-in output limit
is sent. The output limit a built-in profile declares is sent only when its
provenance is known.
On the Messages and Bedrock routes the run policy's
`request_overrides.max_tokens` outranks the declared output limit. On an
OpenAI-compatible or Gemini route a declared output limit is only the local
reservation and is never sent. The user's own limit (`--max-tokens`, or
`request_overrides.max_tokens`) is sent there, unchanged, and is what request
budgets count, only when the route or the bound model's entry declares its
vendor dialect and that vendor documents a field for it:
`max_completion_tokens` on Chat Completions for `openai`, `kimi`, `minimax`,
`qwen` and `openrouter`; `max_tokens` for `deepseek`, `glm` and `mistral`;
`max_output_tokens` (raised to its minimum of 16) on Responses for `openai`,
except the ChatGPT sign-in, which refuses one; `generation_config.maxOutputTokens`
for `gemini`. On every other such route, the Metask gateway included, the
user's limit is not applied. The limit is never lowered to fit the model: one
the model does not allow is refused by the provider, whose message the user
sees. `--max-tokens 0` is refused at startup. On all these routes the window checks reserve
the output limit whole only inside a window the Host declares, and at most
half of a `models.toml` or default window. These vendors count reasoning tokens toward the
limit, so a small one can end a reply before any visible text. An AgentCore
Session declares its vendor with `set_route`'s `dialect`
([AGENTCORE_BINARY_ABI.md](AGENTCORE_BINARY_ABI.md#model-token-limits)). The
image-input truth has three layers, resolved in each
client's `dialectFor` (Anthropic, OpenAI and Gemini alike) through
`Dialect.declareImageInput`: a Host declaration
(`SessionConfig.model_capabilities`, or `SessionHostConfigV1.model_capabilities`
over the AgentCore ABI) outranks the provider's `/v1/models` catalog
(`capabilities.image_input.supported`, parsed into `api/catalog.zig`
`Entry.image_input`), which outranks the model *family* table
(`model_adapter.familyImageInput`, regardless of wire protocol: a `gpt-5.x`,
`gemini-*`, `qwen*-vl`, `glm-4.Nv` or `MiniMax-M3` name is vision on an
Anthropic-compatible route too, issue #112). The family table answers "no"
only for families it knows to be text-only; a name nothing covers is
`image_input_source == .unknown` and fails closed (issue #273: an unknown
route can drop an image without an error, so it is not sent on a guess).
`Provider.supportsForModel` and `Provider.imageInput` answer the same question
for a subagent's `model_override`. Image blocks round-trip through the JSONL
transcript and the AgentCore checkpoint (block tag 5), so restored sessions
resend the original bytes.

Embedded hosts can also supply a model's context window and maximum output
through `SessionConfig.model_capabilities` or the ABI entry's nullable
`profile`. Both token limits are optional and resolve independently.
Set `max_input_tokens` to the full context window published by the provider,
as in Anthropic's `/v1/models`, and `max_tokens` to its maximum output.
The kernel reserves reply space within that window. Omitting `max_tokens`
uses the model or protocol default, which may reserve too little. If the
provider publishes only separate input and output limits, use its input
limit as the window. The reply reserve then gives a conservative input budget.
The selected model's limits apply on
creation, model switches and tool-scoped providers. Restore takes the
current host's declarations. A smaller server-reported input cap remains
effective. Anthropic sends `max_tokens` on the wire. OpenAI-compatible
requests use it for the local output reserve and omit it on the wire.
`describe()` exposes `max_input_tokens`, `max_tokens`, `per_result_bytes`
and `per_turn_bytes`. See the [model capability ABI](AGENTCORE_BINARY_ABI.md#model-capabilities).

Embedders reach the same capability three ways: source-level hosts build
ordered `message.UserContentPart` slices and call `AgentSession.runUserParts`
(or `AdmittedRun.runUserParts`); AgentCore binary consumers submit
`RUN_INPUT_MULTIMODAL` with a `RunInputPartV1` array through
`session_run_input` (capability preflight status 28 — see
[doc/AGENTCORE_BINARY_ABI.md](AGENTCORE_BINARY_ABI.md)); the headless CLI
keeps `--image`.

Tool results can also carry an image: the `Read` tool sniffs image file
signatures (`PNG`, `JPEG`, `GIF`, `WebP` via `types.sniffImageMediaType`)
before base64 encoding — relabeling a supported image whose extension
disagrees, and failing with `ImageContentMismatch` (`invalid_args`,
recoverable, without recording `ReadState` or sending image bytes) when a file
with an image extension is not a supported image — and returns
`{"type":"image","media_type":...,"data":...}` for image files, and every
protocol family now serializes that form natively instead of passing the raw
base64 JSON through as tool-result text. Only the canonical shape counts as
an image (`dialect.extractImageResult`): one JSON object with exactly those
three keys in any order, `type` equal to `image`, a media type from
`types.SUPPORTED_IMAGE_MEDIA_TYPES` (`image/png`, `image/jpeg`, `image/gif`,
`image/webp`), standard base64 of at most `types.MAX_IMAGE_BYTES` of payload,
and only whitespace after the closing brace. Standard JSON whitespace between
tokens does not matter; extra, duplicate or missing keys, JSON escapes (so a
serializer that writes `image\/png` does not produce an image), or more than
`types.MAX_IMAGE_RESULT_BYTES` of raw content do.
Anything else is ordinary text and is bounded by the tool-result projection
like any other result. A canonical image result is exempt from that
projection, from microcompact clearing while it has not yet been delivered
to the provider (delivery is an explicit per-tool_result watermark, persisted in the
transcript, set by the agent loop once the provider has accepted a request
for streaming, i.e. a
stream handle was returned; a request the provider rejects with an HTTP
error does not deliver, a locally appended assistant message is not
delivery, a resumed transcript restores the persisted flags (records written
before this field restore as undelivered until the next accepted request), and a request through a model without image input, which only
carries the placeholder, does not deliver messages holding an image result —
that decision is the serializer's own, carried back on the accepted stream
handle as the tool_use ids whose picture went out as a placeholder
(`StreamHandle.image_placeholder_ids`; `null` = unknown, treated as all
placeholders) rather than re-derived, so it always matches the bytes sent
and a parallel turn's natively-sent siblings are not pinned by one
placeholder (the flag lives on each tool_result block); messages behind the compact boundary and
orphan image results the normalizer strips are delivered regardless, since no
later request can carry them), from `truncateLargeToolResults`, and from the AgentCore
artifact promotion above the operation's cap (`tool_result_cap_bytes` for
built-in and host tools, `mcp_result_cap_bytes` for external tools), so the
picture itself reaches the provider. Two different units apply: context estimation charges one image at
`types.IMAGE_TOKEN_ESTIMATE` (1,600 tokens); the projection turn budget and
the AgentCore payload cap charge it at `IMAGE_RESULT_BUDGET_BYTES` (6,400
budget bytes, four bytes per token). The AgentCore durable budget is charged
the real bytes. Because images bypass the byte budgets, the bytes they put
on the wire are capped separately: a request's images get what the lesser of
`agent_loop.Options.provider_request_bytes_cap` and
`types.MAX_IMAGE_RESULT_BYTES_PER_REQUEST` (16 MiB, the AgentCore default
`provider_request_cap_bytes`, under every wired provider's inline-image
request limit) leaves after the request's other bytes — system prompt, tool
definitions and conversation text, measured the way the AgentCore budget
measures them — and 128 KiB of headroom, and never more than
`agent_loop.Options.image_request_bytes_cap` (which caps image bytes only and
does not lower the whole-request cap). Before each request the agent
loop clears the oldest already-delivered images — both image tool results
and first-class user `.image` blocks — until the active history fits, and
the projection spills the largest images of the current turn that would not
fit, estimated from the last request's other bytes, into artifact envelopes.
When earlier delivered images are replaced in place with placeholders and the
request proceeds, the loop emits a `notification` event reporting how many
images and bytes were replaced and the image budget (shown in the TUI,
`--stream-json`, and plain `-p` stderr); if the request is aborted for still
exceeding a smaller request cap, the abort notification reports the refusal.
Images are held to the lesser of `provider_request_cap_bytes` and 16 MiB,
less the non-image request body and 128 KiB of headroom. Only when a Host
explicitly sets `provider_request_cap_bytes` (`provider_request_bytes_cap`)
below 16 MiB, and a turn's undelivered new images still exceed the remaining
image budget on a vision-capable model after all eligible delivered images are
cleared, are the images that do not fit replaced in place with descriptive text
placeholders naming their ordinal, byte size, remaining budget, and request cap
while request slack permits (up to 16 omitted images; additional images use
compact placeholders), with a `notification` event reporting the omission to
the user; if the message history still exceeds that cap after clearing images,
the request is refused with a notification instead of sent. At the default
16 MiB cap (or larger), undelivered new images are left untouched and sent as
provided (logging a warning when over cap). A cleared user image is replaced in place
with the deterministic `conversation.USER_IMAGE_CLEARED_STUB` text block so the
model does not invent what it can no longer see and the removed bytes stop
counting toward durable session usage. A fresh tool turn is projected against
what is left after undelivered (non-trimmable) images.
Only images whose persisted watermark says the picture was received
natively are ever trimmed; when the non-trimmable remainder still exceeds
the cap the agent loop logs it explicitly and lets the provider decide. On Gemini 3, `image/gif`
results travel as a sibling `inline_data` part rather than inside the
multimodal function response, whose `inlineData` accepts only PNG, JPEG and
WebP. A profile whose cap for that operation kind is below 6,400
rejects images of that kind with `checkpoint_payload_resource_limit`. Anthropic keeps the base64 `image`
source block inside the `tool_result` content array (byte-identical to
before). OpenAI chat/completions sends a short pointer as the tool message
(tool message content officially accepts only text) and attaches the image in
an immediately following user message (`image_url` data URL, one text label
per image naming its `tool_call_id`). The OpenAI Responses protocol sends
`function_call_output.output` as an `input_image` content-part array (official
since 2025-09), pairing by `call_id`. Gemini 3 series uses the official
multimodal function response (`functionResponse.parts[].inlineData`,
`ModelProfile.supports_multimodal_function_response`); older Gemini models
receive the image as a sibling `inline_data` part in the same user turn after
all `functionResponse` parts.

The `Read` tool is gated at execution time: the agent loop passes the run's
effective model and `supportsForModel(.image_input, model_override)` into
`ToolContext` (`active_model`, `image_input_supported`), and reading an image
for a model that cannot receive one returns a structured tool error (code
`capability_unsupported`, recoverable) whose detail names the model, the
models on the route whose catalog entry declares image input
(`Provider.visionModels`), and the non-visual alternatives — nothing is read,
encoded, or written to the transcript. When a host does not populate the gate
(`image_input_supported == null`) the image still enters history as before,
and a serializer that finds an image result it cannot send (a model switch
after the read, a fail-closed dialect) emits the short explicit placeholder
`[image (<MIME>) was read successfully but omitted: this model does not
support image input]` — never the multi-megabyte base64 payload and never a
silently wedged session.

A provider that refuses a request because of an image does not wedge the
session either (#1453). When the answer is HTTP 400, its body mentions `image`
in any case, and the request carried an image no earlier accepted request had
carried (an undelivered image tool result or user `.image` block), the agent
loop replaces every such image in the Conversation with a text record quoting
the provider's message (at most about 200 bytes), since it cannot tell which
one failed. Delivered images, tool_use/tool_result pairs and the rest of the
history stay. The text is written once and never changes, and the shrunk
history reaches the transcript and the AgentCore checkpoint, so a resumed or
restored session sends the text too. Which images were delivered survives the
same way: `transcript.jsonl` keeps `delivered` per message and per tool_result,
so `--resume` keeps it, and the AgentCore checkpoint keeps it for every
delivered image; only a legacy transcript written before the field existed
restores its images as undelivered until the first accepted request. If only tool result images were replaced,
the loop sends the request again once in the same Run, so the model reads that
it never saw the picture and continues; a second refusal ends the Run with
`api_error`. If a user image (`--image`, `RUN_INPUT_PART_IMAGE`,
`runUserParts`) was replaced, the Run ends with `api_error` without a retry and
its `model_error.message` reads `The provider rejected an image (<provider
message>). It has been removed from this session; send your message again to
continue.`, with the 400's category, status and other fields. Any other 400 is
reported as before
([AGENTCORE_BINARY_ABI.md](AGENTCORE_BINARY_ABI.md#a-rejected-image)).

Prompt-cache note: a text-only conversation serializes byte-identically to
builds without this feature (OpenAI `content` stays a plain string unless the
message actually contains an image), so existing cache prefixes are
unaffected. Non-image tool results are also byte-identical to before on all
three protocol families.

An image tool result is exempt from the byte-length spilling that
`core/result_projection.zig` applies to oversized results. The per-result cap
is `clamp(window/8, 8 KB, 64 KB)` while the `Read` tool accepts images up to
3.75 MB, so without the carve-out essentially every real screenshot would be
replaced by an artifact envelope before any dialect could serialize it.
Detection reuses `dialect.extractImageResult` (the same single truth the wire
serializers use). Images stay bounded by `Read`'s `MAX_IMAGE_BYTES`, and the
per-turn budget charges one image at `IMAGE_TOKEN_ESTIMATE` rather than its
base64 length, so a screenshot no longer evicts unrelated tool results.

Both caps now come from one place, `core/result_budget.zig`, derived once per
turn from the provider window and handed to `ToolContext.result_budget` as
well as to `result_projection`. A tool that bounds its own output (Bash, whose
two channels share one allowance by max-min fairness) sizes its preview from
that value rather than from a private constant, and spends it in **encoded**
bytes so JSON escaping cannot double the rendered result. When a result is
spilled, its preview is sized from the same budget instead of a fixed 1536
bytes; when the envelope would be larger than the content it replaces, the
result is left inline. The per-turn budget lowers a single water line across
every oversized result rather than evicting the largest one. A result whose
preview was fixed by the streaming capture path is re-rendered against the
budget before commit, and re-inlined outright when the original fits. Text
results therefore no longer project byte-identically to builds before this
change; committed results are still never re-projected for a later request, so
prompt-cache prefixes are unaffected.

"Encoded" is the unit everywhere, including on the two paths that are exempt
from the spill pass and therefore have no second chance: a committed envelope
re-rendered against the budget, and `ReadArtifact`. Both cut their payload by
what it will cost once escaped, and the encoding chosen while budgeting is
carried to whatever renders it rather than being decided a second time.

The Conversation-level pressure valves bound results that entered under a
different budget - a `/resume`d transcript, or a switch to a smaller window.
Their generic head/tail truncation is a text edit, so an artifact envelope is
first offered to `result_projection.shrinkRecoverableEnvelope`, which
re-renders it in place with a smaller preview and every identity field intact.
Anything else structured — a Bash envelope, a non-recoverable fallback, any
tool's large JSON — keeps its shape by trimming only its string values, at any
depth, with every counter that describes a trimmed string corrected as it is
written (`<channel>_truncated`, `preview_head_bytes`, `preview_tail_bytes`, and
`omitted_bytes`, which has to keep satisfying head + tail + omitted ==
original). The short fields are what make a result actionable and are never
what made it oversized.

A structured result that cannot be shrunk — one whose bulk is not in its
strings — is left oversized rather than mangled, and the generic text
truncation is reserved for content that was never structured. Being one request
too large is recoverable; an unparseable result is not. The microcompact
clear pass already refuses to erase a result's only recovery capability for
the same reason.

`ReadArtifact` returns bounded byte ranges from a stored result. The model receives the artifact ID and offset.

A read that fails tells the model which of four things happened, and says an
artifact is not stored only when the store says so:

| What the store found | What the model receives (`error.detail`) |
|---|---|
| The ID is not in the store, or the Session has stored nothing yet (no store directory) | `ReadArtifact failed with ArtifactNotFound` |
| The store could not be read: a directory or entry that denies access, a failed stat, read or seek, an entry that changed during the read | A storage fault naming the cause (`ArtifactOpenFailed`, `ArtifactDirectoryStatFailed`, ...): whether the ID is stored is unknown; retry once, then use the preview in the original result or run the producing tool again |
| The store failed a safety check: a symlink in the store path or in place of the entry, a store path that is not a directory, group- or world-accessible permissions, a hard-linked entry | A storage fault naming the cause (`ArtifactPathSymlink`, `ArtifactDirectoryUnsafe`, `ArtifactUnsafeFile`): whether the ID is stored is unknown; do not retry, tell the user |
| The entry is there but its bytes no longer hash to the ID | The stored copy is damaged (`ArtifactHashMismatch`): no bytes are returned; do not retry this ID |

`Grep` with `artifact_id` checks the entry's bytes against the ID before it
searches them, and reports the same storage faults and the same damaged
copy; an ID the store does not hold stays
`artifact '<id>' is not searchable: ArtifactNotFound`.
`tool_result_artifact.ReadFailure.of` gives the same four classes to Zig
callers of `readChunk` and `resolveSearchPath`.

`ReadArtifact` remains exempt from result projection, but its recovery cost is
bounded per turn. Before the batch executes, the agent loop walks the turn's
tool calls in slot order and charges each `ReadArtifact` call its upper bound,
`result_budget.recoveryReadCost` (`min(MAX_READ_BYTES, per_result_bytes)`).
Every call past `recoveryAllowanceBytes` (`per_turn_bytes / 2`) is deferred: it
does not run, and its result is the bounded body
`{"error":"recovery_allowance_exhausted","artifact_id":<id or null>,"offset":<n>,
"allowance_bytes":<allowance>,"charged_bytes":<charged before this call>,
"hint":<resume from this offset next turn>}` with `is_error` set, plus a
`policy_decision` event whose source is `recovery_allowance`. On a 200K window
four full chunks are served and the fifth is deferred, where nine used to
exceed the turn budget with nothing projection could trim. The decision is made
in slot order at the upper bound before any thread runs, so which call is
deferred never depends on scheduling and provider-visible bytes stay a pure
function of the request.

On Windows, Bash output that is not valid UTF-8 is decoded from the system
code pages before it is budgeted. Two code pages are tried, in this order:
the ANSI code page (`GetACP()`), then the OEM code page (`GetOEMCP()`) when it
differs; UTF-8 (65001) is never one of them. `MultiByteToWideChar` runs with
`MB_ERR_INVALID_CHARS`, so a code page that meets a byte sequence it does not
define is skipped. ANSI goes first because a single-byte OEM page such as 437
or 850 accepts every byte and would leave nothing to fall back to; on Chinese,
Japanese and Korean Windows both are the same page (936, 932, 949, 950). This
applies to a completed result's channels, to the `partial_stdout` and
`partial_stderr` of an auto-backgrounded snapshot, and to each `BashOutput`
page. Text that decodes reaches the model as UTF-8 (`<channel>_encoding:
"utf-8"` on a completed result and in `BashOutput`), with
`<channel>_source_encoding` naming the code page (`"cp936"`). On a completed
result the preview, byte counts, SHA-256 and stored artifact are the decoded
text; in a snapshot and in `BashOutput`, `*_next_offset` and the remembered
cursor stay byte offsets into the original spool. While more output can follow
(the job is running, or the page stops before the end of the spool), up to
three trailing bytes that do not complete a character are left for the next
read instead of being shown as base64 or as a wrong character. The bytes after
them decide what they are: a lead byte such as `D6` is a GBK lead when `D0`
follows and a UTF-8 lead when a continuation byte follows, so a character
split at the end of a running job's output waits for the next read under
either reading. A `BashOutput` page always makes progress: when not even one
whole decoded character fits `max_bytes` or the page's share of the budget,
the page returns that one character anyway, exceeding the limit by at most
one character (two bytes in a double-byte code page), and `*_next_offset`
moves past it. `until: "pattern"` matches the pattern's bytes against the raw
spool bytes, not the decoded text, so a non-ASCII pattern does not match
output in a code page other than UTF-8. Output that no
code page decodes, or that decodes to a C0 control character other than tab,
carriage return or newline, keeps its original bytes and stays `base64`. Valid
UTF-8 is never converted, a completed spool larger than 16 MiB is not decoded,
and other platforms do not decode (#1292).

No staging path is model-visible from Bash at all - not on a completed
channel, not in the auto-backgrounded snapshot, and not on the explicit
`run_in_background` response. All three handed one back for `Read` until they
were replaced by the `job_id` that `BashOutput` already takes. A capture too
large to publish is therefore genuinely unrecoverable, and
`<channel>_storage_error` says which of the reasons it was rather than implying
a handle exists.

Known gap, recorded rather than implied away: `job_id` is itself generated from
random bytes, so it is a random id by the contract's own definition and a
backgrounded command still does not serialize identically across runs. It
cannot simply become a counter, because the same value names the spool file
under a directory shared between processes, where a counter would collide.
Closing it means separating the file identity from the model-visible handle -
tracked with the JobRegistry ownership work, not here. Removing the paths
narrows the exposure to one short opaque token per backgrounded command and
stops leaking the host temp directory; it does not finish the job.

Every budget derived from the context window resolves the model the request
will actually name, not the Provider's own. A subagent shares its parent's
Provider and differs from it only by `model_override`, so sizing a child's
results — or its auto-compact thresholds — against the parent's window is how a
200K parent hands a 32K child a history that endpoint rejects.

### Provider reasoning continuity (DeepSeek, Kimi, MiniMax, Mistral)

Some models want their earlier reasoning back on later requests. DeepSeek's
thinking mode answers HTTP 400 to a tool turn whose assistant history lacks
`reasoning_content`; Kimi asks for the assistant message back unchanged,
reasoning included; MiniMax M3 and later ask for the full response back to keep
the reasoning chain; Mistral asks for the full assistant message back,
ThinkChunks included. Core projects every `Block.thinking` into the request IR
and lets the dialect decide (issues #421, #437):

- A dialect whose profile sets `ModelProfile.echoes_reasoning_content` gets it
  back: DeepSeek, Kimi and MiniMax M3 and later on the OpenAI chat wire,
  Metask gateway routes on the OpenAI chat wire, OpenRouter routes, and a route
  declaring DeepSeek on the Anthropic Messages wire. OpenAI chat sends the
  message's thinking text as `reasoning_content` on the assistant message
  (after `content`, before `tool_calls`); Anthropic Messages sends the
  non-empty `thinking` blocks in their original position.
- The Mistral dialect's reasoning models (Small 2603, Medium 3.5, Large 4,
  Magistral; `ModelProfile.content_chunks = .read_and_echo`) get it back as
  ThinkChunks on the OpenAI chat wire: an assistant message with non-empty
  thinking is sent with a list-typed `content` holding
  `{"type":"thinking","thinking":[{"type":"text","text":…}]}` and
  `{"type":"text","text":…}` chunks in their original order, before
  `tool_calls`. The same dialect reads a streamed list-typed `delta.content` the
  same way. A route that declares another dialect for a Mistral-named model
  does neither.
- Every other model is sent exactly the bytes it was sent before: OpenAI
  native and every other compatible dialect (GLM, Qwen, MiniMax M2, and Mistral
  models without documented reasoning), OpenAI Responses, Gemini, and Claude. Claude in particular never receives a
  thinking block: one sent back must carry the signature it was issued with,
  and the IR keeps none.
- The dialect follows the route's declaration
  ([PROVIDER_OFFER_ARCHITECTURE.md](PROVIDER_OFFER_ARCHITECTURE.md)). On the
  Anthropic wire a model name is never inferred as DeepSeek, so a DeepSeek
  Anthropic endpoint configured as a custom provider gets its thinking back only
  when it declares `"dialect": "deepseek"`; the built-in `deepseek` provider
  declares it.

An assistant message holding nothing but thinking (a reply cut off by
`max_tokens` inside its reasoning) is still left out of the request.

### Provider reasoning continuity (OpenAI Responses)

The Responses protocol is used with `store:false`: the server keeps no copy of
the response, so reasoning context survives only if the client sends the
server's own `reasoning` items back on the next request. Core models one as
`Block.reasoning_item {model, json}` — `json` is the item exactly as the
server emitted it (`id`, `summary`, `encrypted_content`), replayed byte for
byte, and `model` is the model that produced it.

This is not `Block.thinking`. A thinking block is readable assistant
reasoning that the UI displays and that only a model asking for its reasoning
back receives (see the previous section); a reasoning item is opaque provider
state that is never displayed, never enters a compaction summary, and never
becomes assistant text. Bedrock, Anthropic Messages and OpenRouter keep their
signed reasoning in the same block (next section); each wire sends only the
items that are its own and skips every other.

Capture is event-independent: the same item may arrive in
`response.output_item.done`, in the terminal `response.completed`'s
`response.output` array, or in both. Both paths extract it and a per-stream
key (the item `id`) keeps it replayed exactly once. On the next request the
items are emitted first among that message's `input` items, matching the
server's own `output` order (reasoning → message/function_call).

Replay is model-scoped: encrypted reasoning state belongs to the model that
produced it, so after a mid-session model switch the stale items are dropped
rather than sent to a model that would reject them. Reasoning items round-trip
through the JSONL transcript and the AgentCore checkpoint (block tag 6), so a
resumed session keeps the continuity. A conversation with no reasoning items
serializes byte-identically to before.

### Signed thinking (Anthropic Messages, OpenRouter)

A response whose thinking is signed or encrypted becomes one
`Block.reasoning_item` whose `json` names its wire:

- `{"anthropic_messages":{"prefix":"<32 hex>","content":[...]}}`: the
  response's `thinking` (with `signature`) and `redacted_thinking` blocks,
  an empty signed block included. When text or tool calls came between them,
  `text_ref` and `tool_use_ref` entries hold their places by length and digest.
- `{"openrouter_chat":{"prefix":"<32 hex>","reasoning_details":[...]}}`: the
  streamed `delta.reasoning_details`. A text or summary fragment joins the last
  entry of its `index` when the type matches and the `id`s do not differ;
  encrypted entries are left whole.

One response makes one item, so its blocks go back together or not at all; a
response with an unsigned block among them makes none. `prefix` is a digest of
the system prompt, the tools and the messages of the request that produced the
response. An item is sent when the wire and the model name match and, unless
the model or its route is known not to be Claude, the same digest still holds:
Claude 5.5 and later bind a signature to exactly that prefix and answer 400
once it changed. A withheld item leaves the request as it was before items
existed, with OpenRouter getting `reasoning_content` again. An item whose text
or call in between was changed since is withheld as well, and so is one that
would split the answer into a text block of whitespace alone.

When a provider refuses a signature all the same (`is bound to a different
conversation`, `Invalid signature in thinking block`), the agent loop removes
every signed item from the conversation and sends the request once more; the
later requests of that session no longer carry them. Blocks signed after that
are sent again, so a refusal over one changed prefix costs no continuity. An
endpoint that refuses the same model twice in a row, or four times in all, gets
no signed item from that conversation again: its requests keep the shape they
had before items existed. A completed response to a request that carried signed
items ends a row. The count lives in memory with the conversation, per endpoint
and model. Compaction and a copy of the conversation keep it; a sub-agent and a
resumed session start without it. This covers Bedrock's items too.

A 400 worded in any other way may be the same refusal, and so may an error
frame inside an accepted stream that stands for a 400 and comes before any
output. When the refused request carried such items and the answer names no
other cause the agent loop knows (context window, output limit, image, rate
limit, quota, billing or credit, authentication, model, unsupported endpoint,
`cache_control`), the loop sends it once more with the items left out of the
request only. Once that answer starts to stream normally, the items leave the
conversation and the refusal counts as above. If it fails too, whatever the
reason, the items stay, nothing is counted and the first failure is the one
reported. A request without such items is never sent again for this. OpenAI
Responses' encrypted reasoning takes the same path.

Each item counts as 2,048 tokens in the conversation's own estimate, like the
Responses items. The estimate and the AgentCore byte budget that serialize the
request in the Anthropic shape count an Anthropic item's real bytes and leave
out the other wires' items.

## Zig source embedding

`ToolContext.childEnv()` captures the inherited execution environment. Pass it
as `subagent.SpawnOptions.env`, `agent_job_registry.SpawnParams.env`, or the
Skill activation's `ExecuteOptions.env`. These replace the separate sandbox,
path, artifact, journal, metrics, knowledge-graph and model-tier fields on those spawn options.
`ChildEnvironment.with(.{ .cwd_abs = worktree_path, .resolve_relative_paths = true })`
overrides a worktree's location while preserving the other inherited fields.
Background jobs and in-process teammates copy environment paths into their own
storage and borrow session-owned sandbox, journal, metrics and model-tier pointers.
The environment carries the parent knowledge-graph client as a source; the child
run clones it into a separate client with the same store and project identity.
This is a Zig source API migration; tool schemas, wire formats and the C ABI
retain their existing layouts.

`src/lib.zig` exports the UI-neutral core. In a consumer, these types are reached
through the module namespaces `mc.agent_session.AgentRuntime`,
`mc.agent_session.RuntimeHost`, and `mc.agent_session.AgentSession` (where
`mc = @import("metacodes-core")`). A host supplies a fixed
provider/workspace/policy configuration, creates sessions, consumes typed events/UI
requests, and destroys sessions before their owning runtime generation.

`RuntimeHost.replace` publishes a fully validated immutable generation for new
sessions. Existing sessions remain pinned to their old generation. Failed staging
does not consume a generation or mutate the active runtime.

Runtime creation rejects unrecognized built-in names. The minimal profile provides read-only workspace access with `Read`.

The recommended high-level lifecycle is:

```zig
const mc = @import("metacodes-core");

const host = try mc.agent_session.RuntimeHost.create(allocator, .{});
defer host.destroy() catch unreachable; // after all Session defers below
const session = try host.createSession(.{
    .provider_kind = .anthropic,
    .api_key = api_key,
    .model = model,
    .workspace = .{ .root = workspace_root },
    .allowed_tools = &.{ "Read", "Write" },
});
defer session.destroy() catch unreachable;
const result = try session.runText(1, "Summarize the workspace", 4, sink);
_ = result.stop_reason;
```

`EventSink` is a synchronous callback value (`.{ .ctx = ..., .emit = ... }`). Keep
its context, the provider credentials, and `workspace_root` alive until the Session
is destroyed. Use `RuntimeHost.replace` for a staged generation change; do not
mutate a live Session's tool catalog directly.

When a restore reads its conversation from mutable storage, Zig hosts can supply
`RestoredSessionState.read_after_register`. The callback loads the caller-owned
conversation once the runtime holds its ID, before team membership is published.
It returns `RestoredSessionState.ReadError`: `OutOfMemory`, `TranscriptNotFound`,
`SessionAlreadyOpen`, `SessionLockFailed`,
what reading a transcript can fail with, and SessionHost's
`SuspendedPermissionModeMismatch` and `SuspendedModelMismatch`. A read error
releases the ID and fails the open. SessionHost's `open(.resume)` reads this way
and acquires `<session_dir>/session.lock` exclusively before reading persisted
state, so that an ID another Session in the same runtime, another runtime, or
another process holds open (including while idle between turns) fails
immediately with `SessionAlreadyOpen` before anything is read: no read races
the transcript and `ui_requests.json` that Session is writing, and no mismatch
is reported from them. Read-only transcript inspection and copy/fork to a new
session ID remain allowed while the original session is occupied. A team member
whose suspended request refuses the reopen fails before it joins its team's
roster, so a refused member is never listed there.

### Session configuration classes

Each setting belongs to the Session that was configured with it, and changes
in one of five ways:

| Class | Settings | How it changes |
|---|---|---|
| Idle-mutable | model, route (provider kind, OpenAI protocol, endpoint, auth scheme, dialect, credential, model and `WebSearch`'s search backend together), permission mode, imported permission rules, prompt profile, reasoning effort, additional directories | `setModel`, `setRoute`, `setPermissionMode`, `updatePermissionRules`, `setPromptProfile`, `setReasoningEffort`, `setAdditionalDirectories`. Only while idle (`error.SessionBusy` otherwise). Input is validated before the Session changes; on error the previous value stays in force. The next Run uses the new value; a Session that inherits this one's permissions (`inheritPermissions`, #445) decides its next tool call with the new rules and directories, and refuses its own `updatePermissionRules`/`setAdditionalDirectories` (`error.PermissionsInherited`). |
| Live-replaceable | API key (the provider credential) | `updateCredential`, idle or during a Run, from any thread or from the Session's own callbacks; never `error.SessionBusy`, and refused only for a poisoned Session or an invalid candidate. Create and restore apply the same rule to `SessionConfig.api_key` (1 to 16 KiB of printable ASCII; `error.InvalidCredentialByte`, `error.EmptyCredential`, `error.CredentialTooLong`). The candidate is validated and copied before anything changes; a refusal keeps the previous credential. A request reads the credential when it is sent (once it holds its connection slot), so every request sent after the call returns uses the new credential, retries, tool providers built earlier and requests still waiting for a connection included; one already sent keeps the old one. See [Credential updates](AGENTCORE_BINARY_ABI.md#credential-updates). |
| Runtime generation | built-in tool set, static and process plugins, provider dialects | `RuntimeHost.replace`. Sessions created afterwards use the new generation; existing Sessions stay on theirs. To move a Session, persist it and restore it with `createRestoredSession` on the new generation. |
| Fixed at create | workspace root/home/state root/shell, artifact store, run journal | Create a new Session, restoring the conversation from a checkpoint or transcript. |
| Identity | Session ID | Never; a restore reuses it. |

Inherited permission decisions hold the lender lock and read a published rule
header stored with that lock. Replacing the lead's own optional rule header
does not change an in-progress decision; publication completes before the
previous rule allocations are freed.

`SessionConfig.reasoning_effort` is carried by every provider request and kept
across `setModel`; a provider without an effort control (Gemini) refuses a
non-null value with `error.AgentEffortUnsupportedProvider`.
`WorkspaceConfig.additional_dirs` widens exactly what the workspace root grants:
`accept_edits` auto-approval of Write/Edit/NotebookEdit and sandboxed shell
writes. It is not named in the system prompt. These two are source-level only;
AgentCore revision 40 does not carry them.

### Permission modes at startup

With no `--permission`, a product start (the Rust TUI, the Zig interface, `-p`
and `serve`) runs in the first of these that is set:

1. `--permission <mode>` (or `--permission-mode`).
2. `permissions.defaultMode` in the settings layers, in priority order: the
   managed file, the `--settings` file, `settings.local.json`, the project's
   `settings.json`, then `~/.claude/settings.json`. The first layer that sets
   it wins. A value that is not a string, or a name that is not a mode, starts
   in `default`.
3. `bypassPermissions` (full access in the Rust TUI).

The managed file is `/Library/Application Support/ClaudeCode/managed-settings.json`
on macOS and `/etc/claude-code/managed-settings.json` on Linux. Windows has no
managed layer yet: it is not read there.

A settings file that exists but cannot be read or parsed counts as a layer that
sets `default` and turns bypass and auto off. The start is `default`, `/mode`
and Shift+Tab refuse `bypassPermissions`, `/mode` and `--permission` refuse
`auto` for that run, and a warning names the file without printing its
contents. A file that is empty, starts with a byte-order
mark, or holds comments (JSONC) is unparsable and counts the same way: write
plain JSON. A file named by `--settings` that does not exist counts the same
way; a settings file that is simply absent elsewhere is no layer.

A `disableBypassPermissionsMode` or `disableAutoMode` key that is present but
not `false` (for example `"true"`, `1` or `null`) disables that mode.

`disableBypassPermissionsMode: true` in any layer turns a `bypassPermissions`
start into `default`, and Shift+Tab and `/mode` refuse it. It disables `auto`
as well, since `auto` has no classifier and runs what `bypassPermissions` runs:
an `auto` start becomes `default` and `/mode auto` is refused. `disableAutoMode`
does the same to an `auto` start alone. An explicit `--permission bypassPermissions`
or `--permission auto` under the matching disable starts in `default` too. The
Rust TUI shows a startup notice that says why; the Zig runtime writes a warning
to its log, which a default run does not show (the default log level is `err`;
`--verbose` shows it). The mode is chosen once, when the session
starts: a settings reload (for example `/add-dir` or a working-root change)
keeps the mode in force. The AgentCore C ABI's default is unchanged:
`permission_mode_code` 1 is still `default`, and an explicit `default` (from
`--permission default`, `/mode default` or the ABI) asks as before.

Shift+Tab cycles `default` → `acceptEdits` → `bypassPermissions` → `default`
in the Rust TUI and the Zig runtime, skipping `bypassPermissions` when the
settings disable it.

The Rust TUI names the modes `default`, `accept edits`, `full access`
(`bypassPermissions`), `auto` and `allow rules only` (`dontAsk`) in its
footer, `/status`, `/permissions`, `/mode` and the startup notices; the names
the settings, `--permission` and the ABI take do not change.

`auto` runs Write, Edit, Bash, built-in tools, host tools and MCP tools without
asking. The protected paths, the `permissions.deny` and `permissions.ask`
rules, the credential-store guard and `disableAutoMode` still apply in every
mode. The Rust TUI's `/mode ` lists the five modes: the three Shift+Tab cycles
through, in that order, then `auto` and `allow rules only`, each with what sets
it apart. `/mode <name>` takes those names and every spelling it took before
(`acceptEdits`, `accept_edits`, `accept-edits`, `dontAsk`, `bypassPermissions`,
`prompt`, `bypass`, ...), in any case, with a space, `-`, `_` or nothing
between the words (`full access`, `Full-Access`, `full_access`, `fullaccess`),
and sends the session the canonical name; any other name is answered with the
five names and changes nothing. `--permission` and `permissions.defaultMode`
keep their stricter names, plus `full_access` and `full-access` for
`bypassPermissions`; `full access` with a space, `fullaccess` and
`allow rules only` are not among them (a `defaultMode` holding one starts in
`default`).

`config.json` in the state root does not set the permission mode. A
`permission_mode` key at the top level there is ignored, and the start names
the file in one warning: a startup notice in the Rust TUI, a line on stderr
for `-p` and `serve`, and the log while the built-in Zig interface
owns the terminal.

Rules in the older `permission_rules` array of that `config.json` are enforced by
`-p` and not by the Rust TUI. When the array holds a `deny` or `ask` rule that
`-p` would load, the TUI says so in one warning at startup, on stderr in line
mode, and `/permissions` marks each rule `not enforced here`.

A protected path is recognized however a call spells it. `/` and `\` both
separate segments and names compare case-insensitively, so `.ENV`,
`.git\config` and `.GIT/config` are `.env` and `.git/config`. Names compare
character by character the way a case-insensitive, normalization-insensitive
volume such as macOS's default APFS reads them: Unicode case folding (`ß` and
`ẞ` as `ss`, `ſ` as `s`, the Kelvin sign as `k`, the ligatures `ﬀ` `ﬁ` `ﬂ`
`ﬃ` `ﬄ` `ﬅ` `ﬆ` as the letters they join, `ı` as `i`), composed and
decomposed forms as one (`é` and `e` followed by a combining acute, `が` and
`か` followed by a combining voiced mark, a compatibility ideograph and its
unified ideograph), and Default_Ignorable code points such as zero-width
joiners left out, so `.proﬁle`, `.e<U+200C>nv` and `.ßh/authorized_keys` are
`.profile`, `.env` and `.ssh/authorized_keys` even before the file exists,
while two different words in any script stay different; a segment's
trailing dots and spaces and an NTFS stream suffix (`:name`) are ignored, and
`.docker/config.json` and `.kube/config` match the path's last two segments.
The check reads the path the tool opens (Write's `file_path` or `path`, Edit's
`file_path`, NotebookEdit's `notebook_path`, trimmed, `~`-expanded and resolved
against the working directory) and the physical path its longest existing
prefix resolves to, so a symbolic link or a Windows short name into `.git`
asks too; when no physical path can be worked out, the write asks. A Write,
Edit or NotebookEdit through a symbolic link whose target does not exist, as
the file or as a directory on its path, is denied in every mode. ApplyPatch
runs the same check on every file a patch adds, updates or deletes and on the
source of a move, and refuses the whole patch when one of them is protected or
reached through such a link.

The `acceptEdits` working-directory check and the `permissions.deny`,
`permissions.ask` and `permissions.allow` path rules (`Read(...)`, `Edit(...)`,
`Write(...)`) read the path the tool opens and its physical path (the physical
path of its longest existing prefix with the remaining segments appended,
following symbolic links and Windows junctions on every platform). An allow
rule and the working-directory check need both the opened path and the physical
path to match (comparing the physical path against both the literal and
physicalized anchor or working directory so a workspace rooted under a link or
junction still allows edits inside it); a deny or ask rule matches when either
path matches. When no physical path can be worked out, including through a
dangling link, both checks fail closed: an allow rule and the
working-directory check do not match, and a deny or ask rule matches. Deny and
ask path rules match as the protected paths do on every platform; an allow path
rule matches as the host opens files: ASCII case-insensitively with both
separators on Windows, and byte for byte with `/` only elsewhere, where a
differently spelled path asks instead.

Write, Edit, NotebookEdit and ApplyPatch write only the files that were
checked. When the call is admitted, the physical path of every target is
worked out (for ApplyPatch every file the patch adds, updates or deletes, and
both ends of a move), and the permission check reads those physical paths for
the files the call writes; for a file ApplyPatch deletes and for the source of
a move it works out the path again, and the binding is compared again before
the deletion. When
the file is opened or deleted, the path is worked out again, before and after
any missing parent directories are created; when it resolves differently the
call is denied or the write refused before any content is written. The file
is then opened so that no link can appear on the way (`O_NOFOLLOW_ANY` on
macOS, a per-directory `openat` walk with `O_NOFOLLOW` on Linux, and on
Windows an open that refuses reparse points, compares the handle's final path
and truncates only after that check; a refused open there can leave an empty
new file behind). A link that already points inside the workspace keeps
receiving the write at its target. When an earlier call in the same batch
moves the session's working root (EnterWorktree or ExitWorktree), every write
call that has not run yet is checked again under the new root before it runs,
with the same rules, protected paths, working-directory check and mode. The
host's decision callback is called again for the same tool call id and its last
answer counts; PreToolUse hooks do not run a second time. A call that would now
ask is asked, and where nobody can be asked it is refused with a request to
issue the write again. On Windows the physical path comes from the
drive path, or, on a volume that reports none, from the volume GUID path and
then the device path; only when none can be read is the write refused, and the
error names the path.

AgentCore ABI and SDK hosts do not load settings files, so `disableBypassPermissionsMode`
and `disableAutoMode` do not apply to them; the host decides which modes it offers.

### Stored-password reads and writes

A `Bash` or `Monitor` call that reads a password from a credential store
(`security find-generic-password -w` or `-g`, `secret-tool lookup`,
`Get-StoredCredential`, and similar) runs without a prompt in full access.
`security -i` and `security -p`, which take their subcommands from standard
input, count as such a read whatever feeds them.
Its output is hidden from every Host, the transcript, the tool-results
artifacts and the hooks: the tool result is `Output hidden: this command read a
stored password. Exit code N. To use the password, pass it to the target program
within the same command.` The same note reaches `BashOutput`, a background
`Monitor`'s end notice, the `!` shell command and the web journal. In the other
permission modes such a read asks first. A call that writes a password to a file
or exports a keychain asks in every mode, including full access, and offers no
"always allow". Its permission request carries `"reason":"credential_to_file"`
(also on the wire v1 `permission` request); every other request has no `reason`.
A `source`, `.` or `eval` of a variable or a command substitution, or a
`bash -c`, `python3 -c`, `node -e` or `pwsh -Command` whose script holds one,
counts as such a read only when the command's text names a credential tool
somewhere (`find-generic-password`, `secret-tool`, `Get-StoredCredential`,
...), for example `X="security find-generic-password -s x -w"; eval "$X"`.
`source "$HOME/.cargo/env"`, `eval "$(brew shellenv)"` or
`bash -c "cd $DIR && make"` run like any other command, with their output.
A program taken from a variable counts only when its first non-option
argument is a credential tool. `.RetrievePassword(` and
`.GetNetworkCredential(` count as calls and `PasswordVault` only as a type in
brackets or after `New-Object`, and none of them counts in `rg`, `grep`,
`git`, `ag`, `findstr` or `Select-String`. A credential tool named in another
part of the command counts for an interpreter only when the interpreter reads
its script from standard input or runs a script after that part wrote to a
file. A command that matches none of these but names a keychain read
(`find-generic-password`, `find-internet-password`, `dump-keychain`,
`secret-tool`, or `security` followed by one of those subcommands or by
`export`) counts as a read, and as a write when it also writes a file. This
includes attribute lookups such as `security find-generic-password -s x`
without `-w`.

### Permission modes the settings disable

`disableBypassPermissionsMode` and `disableAutoMode`, in any settings layer,
constrain permission modes at startup and during mode changes.

- **Mode switches are refused.** A session that starts in such a mode is
  downgraded to `default` when the settings load.
  `AgentSession.setPermissionMode` returns `error.PermissionModeDisabled` and
  AgentCore `update_permission_mode` returns `INVALID_ARGUMENT` (diagnostic
  `PermissionModeDisabled`); the mode, policy generation and grants stay as
  they were.
- **Spawns do not apply it.** An AgentDef's `permissionMode` (a Task
  subagent, a background job, an in-process teammate) and a forked Skill
  bound to that agent with `agent:` run as `default` instead, and log one
  warning. The Task result carries `"permission_mode_notice": "permissionMode
  bypassPermissions is disabled by settings; the subagent runs as default"`,
  the forked Skill's result opens with the same sentence in brackets, and
  `/agents` marks the mode `(disabled by settings; runs as default)`.
- **Decisions never run under it.** Whatever puts such a mode on a permission
  context, each decision is the one `default` makes
  (`permission/decision.zig` `effectiveMode`), including the ApplyPatch path
  gate and the AgentCore fallback for external Tools.

An `AgentSession`'s settings are only the Host-imported rule layer
(`permission_rules`, `updatePermissionRules`: allow/ask/deny), which has no
way to disable a mode, so the refusal above cannot trigger for a Session today:
the Host owns which modes it offers its users and must not pass one it
forbids. The check is in place for a Session that does carry such settings.

### Hook shells and exec form

A command hook in `.claude/settings.json` takes the same `shell` and `args`
fields as in Claude Code.

- **Shell form** (no `args`): the `command` string runs in a shell. With no
  `shell`, or `"shell": "bash"`, that is `/bin/sh` on macOS and Linux (the
  bundled BusyBox `sh` when there is no `/bin/sh`). On Windows it is Git Bash
  (the one the Bash tool uses), then the bundled BusyBox `sh`, then PowerShell
  7 or Windows PowerShell; hooks never run in cmd. `"shell": "powershell"`
  runs the command in PowerShell 7 or Windows PowerShell (`pwsh` on `PATH` on
  macOS and Linux); without one the hook cannot be started.
- **Exec form** (`args` is a list of strings, possibly empty): `command` is
  looked up as an executable on `PATH` and started with `args` as its
  arguments, each one exactly as written, with no shell; `shell` is ignored.
  On Windows `command` must be a real executable such as `node.exe`; a
  `.cmd` or `.bat` shim cannot be started this way.
- **Hooks written for Windows without `shell`** (Windows only; a hook with
  `shell` or `args` is never affected):
  - A command that shows a clear PowerShell sign (`$env:`, `$LASTEXITCODE`,
    `[Console]::`, a statement that starts with a `Verb-Noun` cmdlet such as
    `Get-Content`, or a leading `& `), or whose program is `powershell`,
    `pwsh`, `cmd` (with or without `.exe`) or a `.ps1` script, runs in
    PowerShell, and `/hooks` suggests adding `"shell": "powershell"`.
  - A command with other Windows syntax (a drive path with backslashes such
    as `C:\hooks\guard.exe`, a path that starts with `.\` or `..\`, a
    relative backslash path to a script or program such as
    `.claude\hooks\guard.js`, or a `.ps1`, `.bat` or `.cmd` file) runs in
    `sh`, and `/hooks` suggests adding
    `"shell": "powershell"` or `"shell": "bash"`.
  - Any other command runs in `sh` with Claude Code's rules.

In PowerShell, metacodes keeps the hook's own exit code: when the last
statement fails and `$LASTEXITCODE` is a non-zero integer, the hook exits with
it, so a hook whose last command is a program that exits with 2 blocks; a
failing cmdlet alone still exits with 1. If an earlier program exited with 2
and the last cmdlet then fails, the hook exits with 2 (PowerShell itself would
report 1). A command that ends with a backtick line continuation is joined to
the line metacodes appends and may fail to parse, which blocks.

A `shell` value other than `"bash"` or `"powershell"`, or an `args` that is
not a list of strings, is reported by `/hooks` and in `reload_hooks`
`problems`; such a hook does not run. `onFailure` is reported as unsupported
and ignored: a `PreToolUse` hook that cannot run, times out or gives no
complete verdict already blocks the call (below), which is what Claude Code
does with `"onFailure": "block"`, and a failing hook of another event changes
nothing.

### PreToolUse hooks that give no complete verdict

A `PreToolUse` hook blocks a tool call when it exits with 2 or prints a
`decision` of `block` or `deny` (or a `permissionDecision` of `deny`). The call
is also blocked when the hook gives no complete verdict:

- it runs past its time limit (5 s, or the hook's `"timeout"` in seconds);
- the hooks of the call have used up their shared time (15 s, or the sum of
  their limits when that is larger) before it could run;
- its shell or its exec-form program cannot be started;
- PowerShell cannot parse it, so none of it runs;
- its `shell` or `args` value is invalid;
- it writes more than 1 MiB to stdout, so a verdict after that is cut off;
- the run is stopped while it runs;
- its process ends by a POSIX signal or with a Windows error status such as
  `0xC0000005` (an NTSTATUS value of error severity; ordinary negative exit
  codes such as `-1` do not count);
- it ran in PowerShell only because neither Git Bash nor the bundled `sh` was
  found (Claude Code applies the same rule when it falls back to PowerShell),
  or, on Windows with no `shell`, it was written for Windows as described
  above, and it exited with a code other than 0 or 2;
- on Windows with no `shell`, it ran in `sh` and exited with 126 or 127, so its
  command was not found or could not run.

Output captured before a signal or such a status is handled like output
captured before a timeout: an already printed denial still blocks, while an
incomplete decision blocks the call. A `Stop` hook that already printed a
denial keeps its reason under the existing Stop handling.

`additionalContext` returned by `PostToolUse`, `PreCompact`, or `PostCompact`
hooks (both from a single hook and accumulated across multiple hooks on the
same event) is repaired with U+FFFD if it contains invalid UTF-8 bytes and then
capped at 16 KiB (16384 UTF-8 bytes) on a valid UTF-8 codepoint boundary; when
truncated, the trailer
`\n...[additionalContext truncated: omitted <omitted> of <total> bytes (16 KiB limit)]`
is appended, counting repaired UTF-8 bytes. `updatedInput` is not truncated
and remains bounded only by the 1 MiB hook output capture limit.

This differs from Claude Code, which lets the call through when a hook times
out. The time limit counts from when the shell starts the hook's command, so
a slow shell start (PowerShell on Windows) does not use it up. Each such block
logs a warning and sends a `notification` event naming the hook command and
the cause, for example ``PreToolUse hook `./check.sh` timed out after 5 s; the
tool call was blocked. Raise the hook's "timeout" in settings if it needs
longer.`` The model receives the same `PreToolUseBlocked` tool error as for any
other hook block. Otherwise a hook that exits with a code other than 0 or 2
still lets the call through, as in Claude Code. `PostToolUse`, `Stop`, `PreCompact` and
`PostCompact` hooks keep their handling: one that gives no complete verdict
changes nothing.

### Wire lines for out-of-process Hosts

A Host that carries a Session over SSE, a WebSocket or a queue serializes
events and UI requests with `mc.protocol.wire` rather than `std.json` over the
kernel structs, so a field renamed inside the kernel shows up as a contract
change instead of silently reaching every client. Each line is one JSON object
with the schema version `v` (currently 1) and a `type`:

```text
{"v":1,"type":"<CoreEvent tag>","data":<payload or null>}
{"v":1,"type":"<CoreEvent tag>","run_id":N,"trace_id":"...","data":...}
{"v":1,"type":"<HostEvent tag>","data":{...}}
{"v":1,"type":"ui_request","id":N,"kind":"permission|ask_question|custom","request":{...}}
{"v":1,"type":"ui_request_closed","id":N,"outcome":"answered|cancelled|malformed"}
{"v":1,"type":"ui_request_unavailable","kind":"...","custom_kind":"...","reason":"..."}
{"v":1,"type":"capabilities_accepted",...}
```

Host events (`user_message`, `run_done`, `command_result`,
`message_rejected`, `session_poisoned`) are what a Host adds around the
kernel's events ([WIRE_PROTOCOL.md](WIRE_PROTOCOL.md#11-host-events)). Runs
are numbered 1, 2, … per Session. A Run's lines run from its `user_message`
to its `run_done`, and every kernel event in between carries its `run_id`
([Runs](WIRE_PROTOCOL.md#12-runs)).

The normative contract, including which changes keep v1 and which bump
`SCHEMA_VERSION`, is [WIRE_PROTOCOL.md](WIRE_PROTOCOL.md).

A frontend may open its channel with a **capability frame** naming the UI
requests it renders (`wire.parseCapabilities`, `wire.acceptCapabilities`):

```json
{"v":1,"type":"capabilities","ui_requests":["permission","ask_question"],"custom":["video_timeline@1"],"events":["text_chunk"]}
```

Custom kinds carry their version (`<name>@<major>`) and match exactly. Once a
frame is installed, a request it leaves out is not announced: the Host
journals `ui_request_unavailable` (reason `kind_not_declared`,
`custom_kind_not_declared` or `custom_kind_unversioned`) and the tool gets
`RequestOutcome.unrenderable` at once: it fails as without a UI
(`AskUserQuestion` fails with `FrontendCannotRender`, `requestUiCustom`
returns `CustomUiUnsupported`, a permission prompt is denied with no terminal
fallback), and the tool result tells the model the frontend cannot render the
request rather than that the user refused it. A Zig Host that switches over
`RequestOutcome` handles the fourth value. A frame of another version, or a malformed one,
is answered `{"v":1,"type":"capabilities_refused","reason":"<RefusalError>"}`
and changes nothing. A frontend that never declares receives every request,
as before; in-process backends (headless and the C ABI) never declare.
`frontend_capabilities.route` is the routing rule and `Slot` the per-Session
holder a Host keeps.

`wire.parseResponse` turns the client's answer (`{"choice":...}`,
`{"answers":[...]}` or `{"result":...}`) back into a `UiResponse`; anything
malformed or of another version fails as a cancellation, never as a
grant, and closes as `malformed` (`wire.closedOnParseError`). An answer that
races an interrupt or close loses: it is refused or discarded and the request
closes as `cancelled`. Native Session adapters use
`mc.protocol.wire.noAnswerError(request, why)` and AgentSession uses
`isNoAnswerError(request, err)` from the same policy. Permissions return the
reason-specific `Unanswered` error; questions return `UiCancelled` and fail
only the tool; custom requests return `InputAborted` and poison the Session.
AgentCore maps `UI_CANCELLED` through this policy, preserving permission
provenance `user_cancelled`, and maps `UI_UNRENDERABLE` to
`RequestOutcome.unrenderable`, so a Host whose frontend declared that it does
not render a kind gets the same model-visible wording as a native Session.
Its ABI has no timeout or unreadable status and rejects custom requests
before invoking the Host callback; invalid callback answers still follow the
Host failure path.

The wire/terminal interface uses `wire.cancelResponse(request, why)`:
permissions retain the reason-specific `Unanswered` error, while questions
and custom UI return `InputAborted`. Both interfaces report an unanswered
permission prompt to the model without attributing it to the user's refusal
([WIRE_PROTOCOL.md](WIRE_PROTOCOL.md#14-requests-nobody-answered)).
`tests/fixtures/wire/v1` pins one line for every event tag and request
kind, plus capability frames with core's reply to each, and doubles as
conformance vectors for Hosts in other languages.

#### Why a model turn failed

`api_error` covers two kinds of failure. The request can fail: the provider
refuses it, the connection breaks, or the retries run out. The provider can also
accept it (`http_status` 200) and then stop before it finished an answer. In that
case `code` is the provider's own stop identifier, unchanged, `retry` is
`not_retryable`, and `category` is `unknown`, or `context_window` for a full
context window:

| Why it stopped | Anthropic Messages | Bedrock Converse | OpenAI Chat Completions | OpenAI Responses | Gemini |
|---|---|---|---|---|---|
| refusal | `refusal` | `guardrail_intervened` | `refusal` (the text came in the refusal field) | `refusal` (likewise), and any other `incomplete_details.reason` except `max_output_tokens` | `OTHER`, `IMAGE_OTHER`, `NO_IMAGE`, `MISSING_THOUGHT_SIGNATURE` |
| safety or content filter | `content_filter`, `content_filtered` | `content_filtered` | `content_filter`, `sensitive` (GLM) | `content_filter` | `SAFETY`, `RECITATION`, `BLOCKLIST`, `PROHIBITED_CONTENT`, `SPII`, `LANGUAGE`, `ESCALATION`, `PUP_LIMITED_DISABLED`, `IMAGE_SAFETY`, `IMAGE_PROHIBITED_CONTENT`, `IMAGE_RECITATION`, and any `promptFeedback.blockReason` |
| paused server turn | `pause_turn` | | | `pause_turn` | |
| context window full while answering | `model_context_window_exceeded` | `model_context_window_exceeded` | `model_length` (Mistral) | `max_input_tokens`, `context_window_exceeded`, `model_context_window_exceeded` | |
| malformed tool call or output | | `malformed_tool_use`, `malformed_model_output` | | | `MALFORMED_FUNCTION_CALL`, `UNEXPECTED_TOOL_CALL`, `TOO_MANY_TOOL_CALLS`, `MALFORMED_RESPONSE` |
| cancelled by the provider | | | | `cancelled` | |

A Chat Completions endpoint that passes on the Anthropic names is read the same
way. `message` is the provider's explanation when it sent one (OpenAI's refusal
text, Anthropic's `stop_details.explanation`, Gemini's `finishMessage` or
`blockReasonMessage`). Otherwise it is
`The model stopped before completing an answer (<code>).`, or
`The response was cancelled by the provider.` for a cancelled one. The
interactive interface shows it under `API request failed; the turn stopped.`

A message that by itself does not fit the model's window never reaches the
provider: `api_error` with `category` `context_window`, `http_status` null,
`attempts` 0 and `code` `message_exceeds_context_window`. It is not added to
the conversation or saved. `metacodes-tui` puts the text back in the input box
under `Not sent: <message>`; `-p` prints the message on stderr and exits 1.
When a saved session already holds such a message after the last answer, a new
message is left out the same way with `code`
`pending_message_exceeds_context_window`, and the interface points to
`/rewind` and `/clear`. A follow-up typed during a reply that does not fit is
refused the same way and goes back to the input box. The `message` gives the
sizes, as "about 402K tokens" and "at most 150K tokens for a message" (the
room the system prompt and tools leave).

What such a response had already streamed is `partial`. It stays on the screen,
but it does not enter the conversation, so the next turn does not carry it, and
none of its tool calls is committed.

A stop identifier metacodes does not recognize counts as a finished answer, with
one exception: when a tool call of that response has arguments that are not valid
JSON, no tool runs and the turn ends with `api_error` and `code`
`malformed_tool_call`. After a recognized normal stop such arguments are repaired
and the call runs.

DeepSeek sometimes writes a tool call into its reasoning or its answer as text and
sends no real tool call. When the call is complete, ends the reply and names a tool
offered in that request, it runs like any other call, permission checks included.
When it is incomplete, the model is asked to send it again; the fourth such reply
ends the turn with `api_error` and `code` `malformed_tool_call`. The count starts
again only after a reply that is neither incomplete nor cut off at the output
limit, and a cut-off reply's continuation count starts again on the same
condition, so the two cannot keep each other going. A reply whose call was
recovered from text leaves both counts where they were. Text already streamed is
not withdrawn, so the raw call can stay on the screen.

The answer is read this way only when the model is DeepSeek: its name contains
`deepseek` in any letter case, or the endpoint is DeepSeek's. Any other model's
answer stays text whatever it contains. For DeepSeek, an answer is left as it is
when it shows the syntax in a code block (a fence closes only on a fence of the
same character that is at least as long), on lines indented by four spaces or a
tab, in a list item or in a block quote, when it goes on after the call, or when
it only ends a sentence with a closing `calls` or `invoke` tag. A call counts as
inside a list item or a block quote when its paragraph (the lines above it up to
a blank line) has a list item or a quoted line, and an indented call also when
any earlier line of the answer is a list item.

A Chat Completions endpoint that finishes with
`insufficient_system_resource`, `aborted`, `network_error` (GLM) or `error`
reports a failure of its own, and `code` is that word. The first is retried like
an overloaded service. The others are sent again only where a Run may repeat any
failed stream, as `metacodes -p` does; the interactive interface shows the
failure at once.

`metacodes -p` exits 1 on `api_error`. It still writes the text that arrived to
stdout, and with `--json` the result line has `"stop_reason":"api_error"` and
`"text_kind":"partial"`. It does not print the reason; `METACODES_LOG=warn` logs
the kind of stop to stderr.

### SessionHost: a multi-session service for network Hosts

`mc.session_host.SessionHost` is what a Host puts behind its own transport
when Sessions are opened and closed by id at runtime (one container serving
many users, a GUI with many tabs). It composes the pieces above instead of
leaving every Host to rebuild them:

- `open(.{ .config, .id, .mode = .fresh | .resume })` creates a Session, or
  restores one from its transcript (`transcript.sessionDir` under the
  Session's state root). A fresh open under an id that has a transcript
  replaces that transcript at once. `open` and `acquire` return a counted
  reference; `release` gives it back. A `config.base_url` that ends in the
  endpoint path of another protocol than `provider_kind` and
  `openai_protocol` select (`/messages`, `/chat/completions`, `/responses`,
  `:generateContent`, `:streamGenerateContent`, `/converse`,
  `/converse-stream`) is `error.InvalidBaseUrl`, fresh or resumed: no
  Session, no session directory and no request. It is the open-time
  counterpart of `set_route`'s `invalid_base_url`.
- `HostedSession.submit(.{ .text, .trace_id, .replaces, .model, .permission_mode })` queues a Run.
  With `.replaces` (a `conversation.MessagePosition`, from
  `MessagePosition.fromOrdinal(n)`), the text replaces user message `n`: just
  before the Run the driver drops that message and everything after it
  (`AgentSession.rewindToUserMessage`), so the Run sees messages `1..n-1`
  plus the text, and the transcript and a later `open(.resume)` hold that
  history ([Edit and rerun](#edit-and-rerun)). The `user_message` line
  carries `"replaces":n`; a refused position ends the Run with `run_done`
  naming it (`PositionOutOfRange`, `NotUserMessage`, `PositionCompacted`)
  and changes nothing.
- A submission may be typed (#447): `source` (where it came from, such as
  `im:lark`), `kind` (`[a-z0-9][a-z0-9_.-]*`, such as `telemetry`),
  `attributes` (name/value strings) and `idempotency_key`. A field outside
  its bounds (`core/typed_submission.zig`) is refused before anything is
  queued: `error.InvalidSource`, `InvalidKind`, `InvalidAttributes`,
  `InvalidIdempotencyKey`. The four are echoed on the Run's `user_message`
  ([WIRE_PROTOCOL.md](WIRE_PROTOCOL.md#11-host-events)) and reach the
  provider only through the Session's template, `open(.{ ...,
  .submission_template })`: `{{text}}`, `{{source}}`, `{{kind}}` and
  `{{attributes}}` (one JSON object) are substituted, and any other `{{` is
  `error.InvalidSubmissionTemplate`. Without a template the Run's input is
  the text, byte for byte, so the provider-visible bytes, a cache contract,
  are those of an untyped submission.
- One idempotency key is one Run. A delivery whose key is queued, running,
  or whose Run started less than `idempotency_retention_ms` ago (24 h) is
  refused with `error.DuplicateSubmission`: nothing is queued, and the first
  delivery's Run answers for it, so a transport reports it as accepted (an
  HTTP Host: `200` and `"duplicate":true`). The same key on a different
  submission (text, source, kind, attributes or `replaces`) is
  `error.IdempotencyKeyReused`. With `transcripts`, started keys are kept in
  the session directory (`idempotency.jsonl`), so a Host that opens the
  Session again under its id after a restart, resumed or fresh, refuses them
  too. A key is spent when its Run starts, whatever the Run then does, and
  not before: a delivery still queued when the Host stopped may be delivered
  again. A key that cannot be recorded fails its Run
  (`IdempotencyKeyNotRecorded`) and stays unspent. At most
  `idempotency_max_keys` (10 000) started keys are kept; the oldest goes
  first.
- A submission may carry its own `model` and `permission_mode` (#445).
  The driver applies them just before the Run, as `set_model` then
  `set_permission_mode` queued right ahead of it would. It journals each as
  `config_changed` before the Run's `user_message`, also when already in force.
  They stay the
  Session's settings afterwards. The mode is checked first
  (`AgentSession.setPermissionMode`'s check), so when either is refused
  (a mode the settings disable, or a model `Options.models` or the
  Session refuses) nothing is applied, the text stays out of the
  conversation, no Run starts, and `message_rejected` takes the place of
  `user_message`, with the reason in its `message` (such as
  `bypassPermissions is disabled by settings` or `model not available for
  current provider`). Its idempotency key
  is not spent; `model` and `permission_mode` are not part of what a key
  compares.
- With `Options.models` (a `ModelPolicy`), a model name in a submission
  or a `set_model` command is trimmed (`api/model_availability.zig`). A tier
  name (`low`/`mid`/`high`, or `haiku`/`sonnet`/`opus`) becomes the model `tiers`
  `model_tiers.TierTable`) sets for the Session's provider kind, and the
  result must be one that provider takes: listed for it in `catalog`
  (`CatalogModel{ provider, id }`, borrowed), or with an id that names it
  (`claude-`, `gpt`/`o1`/`o3`, `gemini`). Anything else, an unset tier
  included, is `error.ModelUnavailable` (`set_model`'s `error_name`) and
  changes nothing. A tier's reasoning effort is not applied. Without
  `Options.models` the name goes to the Session as it is.
- `SessionHost.setModelCatalog(catalog)` replaces `Options.models`'
  `catalog` while the Host runs (#445). The Host copies `catalog`; from the call on, every
  Session's next `Submission.model` or `set_model` is checked against it
  and no longer against the catalog before (replaced, not merged). The
  model a Session is on stays in force, also when the new catalog no
  longer lists it. Without `Options.models` it is
  `error.ModelPolicyUnset` and nothing is kept.
- The queue holds `max_queued` (64) submissions and commands. Beyond it
  `submit` and `command` refuse with `error.QueueFull` and hold nothing (an
  HTTP Host: `429`); a duplicate is answered as one before the bound is
  checked. `snapshot()` reports `queued` and `max_queued`. Runs the
  driver starts by itself, a cron job's prompt or a team lead's inbox,
  count against the same bound and never take `queued` past it (#493).
- `HostedSession.submit` and `command` (`set_model`, `set_permission_mode`,
  `set_reasoning_effort`, `set_additional_directories`, `set_prompt_profile`,
  `update_permission_rules`, `compact`, `cancel_cron_job`,
  `cancel_all_cron_jobs`, `set_route`) share one FIFO run by the Session's
  driver thread, so configuration changes apply between Runs in the order
  they were queued. Each command is answered by `command_result`. An accepted
  `set_model`, `set_permission_mode` or `set_reasoning_effort` is first journaled
  as `config_changed`
  (`{"model":...}` as resolved, `{"mode":...}`, `{"reasoning":...}`, `null`
  when the effort was cleared), also when the value was already in force,
  and `set_additional_directories` journals `{"dirs":...}` for each
  directory in force afterwards that was not before, as its resolved path
  (a directory taken away has no line). A refused command journals none.
  The permission mode is journaled by a config sink on the Session's
  permission context, so a mode set any other way is journaled too.
- `command(.{ .set_route = route })` (issue #16, #445) moves the Session
  onto a route the Host's provider control plane bound. `Route.binding` is
  what the Session sends with (`AgentSession.Route`: provider kind, OpenAI
  protocol, auth scheme, dialect, credential, model, base URL, and
  `web_search`, the search backend `WebSearch` uses, #1551); the rest
  says who the route is (`provider_id`, `channel_id`, `protocol`,
  `offer_id`, `credential_ref`, `scope`). `AgentSession.setRoute` swaps
  them together while idle, so no request goes out on a mix of the two
  routes, and keeps the conversation and the reasoning effort; an effort
  the new provider cannot take is `error.AgentEffortUnsupportedProvider`,
  never dropped. An accepted route is journaled as `config_changed`
  `{"model":...}` (the route's model) and then `{"route":{...}}`, as the
  CLI does, before its `command_result`; the credential is in neither. A
  refused route (an invalid model or credential, a search backend that is
  invalid or on another origin without its own key and model, a busy or
  poisoned Session) changes nothing and journals no `config_changed`. A
  `base_url` that ends in the endpoint path of another protocol than the
  route's `provider_kind` and `openai_protocol` select is refused the same
  way, as AgentCore's `set_route` refuses it: `command_result` has
  `error_name` `invalid_base_url` and a `message` naming both protocols
  (`base_url ends in the OpenAI Chat Completions endpoint path, but
  provider_kind and openai_protocol select OpenAI Responses`). The
  journal never carries the search backend's key either. Later
  `set_model` names resolve for the new provider kind, and a teammate the
  Session spawns afterwards runs on its route (`TeammateSpawn.lead_route`,
  which `InheritLead` applies), search backend included.
- Every kernel event, host event (`user_message`, `run_done`,
  `command_result`, `message_rejected`, `session_poisoned`, `run_resumed`)
  and UI request lands in the Session's `journal` as a wire line;
  CoreEvents carry `run_id` and the submission's `trace_id`. `respond(id, json)` answers a UI request, and
  may name who answered (`"by"`); anything but an open request is
  `error.NoSuchRequest`, a second answer to one that has not yet applied its
  first is `error.AlreadyAnswered`, and neither changes anything (see UI
  requests below).
- `declareCapabilities(allocator, frame)` installs the client's capability
  frame ([WIRE_PROTOCOL.md](WIRE_PROTOCOL.md#2-capability-exchange)) and
  returns, and journals, its `capabilities_accepted` line; a refused frame
  is a `wire.DeclareError` and changes nothing. A UI request the declaration
  leaves out is journaled as `ui_request_unavailable` and answered
  `unavailable` without waiting.
- `interrupt` aborts the Run (or the one being admitted) and answers a
  pending UI request as cancelled; a suspended Run's request is cancelled
  too, and the Run resumes only to record that. A Session the kernel poisoned reports
  `session_poisoned`, drops its queue and refuses further work; close and
  reopen it.
- `close` stops the driver, closes the journal (waking readers), waits only
  for an in-flight `interrupt` to leave the kernel and destroys the Session,
  so the id can be opened again as soon as it returns. It never waits for
  references: a holder keeps a closed `HostedSession` readable (journal,
  `snapshot`) until its own `release`, which frees it last.
- A team lead (`SessionConfig.team` with `.role = .lead`, once its team
  exists) is fed its inbox: while its queue is empty the driver reads it at
  most every `session_host.lead_inbox_poll_ms` (500 ms) with
  `swarm_tools.pollLeadInbox`, and a member's reply becomes the lead's next
  Run, queued behind any work already there and journaled like a submission
  without a `trace_id`. The bundled daemon does the same for its `App` lead.
- A Session that selected the cron tools (`CronCreate`, `CronDelete`,
  `CronList`, or `ScheduleWakeup`, admitted with `RuntimeConfig.enable_cron`) has its
  scheduled prompts fired by its driver, as the CLI fires them once it is
  back at the prompt: while its queue is empty and it has cron jobs, the
  driver calls `AgentSession.takeDueCronPrompts` at most every
  `session_host.cron_poll_ms` (1000 ms), and each prompt due becomes a Run
  typed `source = session_host.cron_source` (`session_host`) and
  `kind = session_host.cron_kind` (`cron_fired`), in the order the jobs were
  created. The Run's user message is the prompt byte for byte; the typing
  reaches the provider only through a submission template. A job never fires
  during a Run or ahead of queued work, and its jobs close with the Session
  (they are not persisted, as in the CLI).
- A Host sees and stops a Session's cron jobs without a Run (#493).
  `snapshot().cron_jobs` lists them oldest first, each a
  `session_host.CronJob`: `id` (a `CronJobId`, the 12 hex digits
  `CronCreate` gave the model), `next_fire_unix` (unix seconds) and
  `schedule`, `.once` or `.recurring` with its cron expression, and
  `dynamic_wakeup`, true only for the current dynamically scheduled wakeup; the prompt
  stays with the model. The list is as of the last time the Session was
  between Runs: a job a Run creates or deletes shows from its `run_done` on,
  and a one-shot job is gone once it fired. `command(.{ .cancel_cron_job =
  id })` removes one job and `command(.cancel_all_cron_jobs)` all of them, in
  queue order like any command; neither job fires again, and a prompt
  already fired and queued still runs. Each is answered by `command_result`
  (`cancel_cron_job`, `cancel_all_cron_jobs`), by which time `snapshot()`
  shows the change; an id the Session does not have is `ok: false`,
  `error_name: "CronJobNotFound"`. `CronJobId.parse(text)` takes a Host's
  text and refuses anything but 12 lowercase hex digits
  (`error.InvalidCronJobId`).
- Fired prompts count against `max_queued` (#493): the driver takes only
  as many due prompts as the queue has room for, oldest job first, and a
  job left out stays due, untouched, and fires once the queue has room. So
  `queued` never passes `max_queued` and no prompt is lost; a recurring job
  is rescheduled, and a one-shot job removed, only when its prompt is
  taken. `AgentSession.takeDueCronPrompts(allocator, limit)` takes that
  limit; `cronJobs`, `cancelCronJob` and `cancelAllCronJobs` are the idle-only
  reads and changes the SessionHost makes. A team lead's inbox is read only
  while the queue has room.
- A Session whose `SessionConfig.run_control` asks for it opens, for every
  Run, the per-Run control the bundled daemon opens
  (`project_rule_activation.RunControl`, #445). It needs a durable
  `run_journal`: anything but the default on an ephemeral Session is refused
  by `open` (`error.RunControlRequiresRunJournal`). With
  `project_rules = .enforced`, an active bundle in
  `<dirname(run journal root)>/project-rules` for the workspace root is
  re-attested before the provider request and decides each tool call through
  the project kernel: a call it blocks reaches the model as a
  `project_rule_blocked` tool error. A missing or invalid kernel
  configuration, a bundle that fails attestation, or a Bash job of the
  Session still running or a team it leads (`ProjectRulesRequireDetachedWorkersIdle`)
  fails the Run before any provider request: `run_done` names the error and
  the Run is closed in the journal. Unlike other failed Runs, such a refusal
  does not poison the Session. The submission's text stays out of the
  Conversation and the Session is idle again. A refused resumption of a
  suspended Run (`ui_request_wait = .suspend`) keeps the suspension: after
  `ui_request_closed` and `run_resumed`, `run_done` names the error, the
  request's `ui_request` line is journaled again under the same id, the
  Session is `suspended` with that `pending_request_id`, and the request is
  recorded open, so the answer the refused Run took is dropped and a later
  `respond` (also after a restart) resumes the turn. A journal that cannot
  open still poisons. After a Run the bundle is re-attested and the Run's
  operational observation is published beside the journal. Every child loop
  of a gated Run runs under the same gate and records into the same journal:
  a Task, a TaskBatch child and a model-invoked `context: fork` Skill.
  Detached work stays refused while the gate is loaded, so it never outlives
  the Run's checks: `Task(run_in_background)`, a named teammate and
  `TeamCreate` fail with `ProjectRulesRequireSynchronousAgent`, and
  background `Bash` and `Monitor` with `ProjectRulesRequireSynchronousExecution`.
  `abandoned_run = .record_abandoned` closes a Run whose process died as
  abandoned and runs the next one. The default,
  `fail_closed`, keeps the Session closed (`UnfinishedRun`).
- With `Options.teammates` (a `TeammateFactory`), the SessionHost also
  fulfils the lead's `SpawnTeammate` requests. After each Run the lead's
  driver takes the pending requests
  oldest first, calls `configure(ctx, arena, spawn)` for the member's
  `SessionConfig` (provider, workspace, tools and permissions are the
  Host's; `spawn` names the lead, team, member, prompt, `agent_type` and
  `effort`), opens it on the same SessionHost as a member of the lead's team
  under the lead's session id and a fresh lease, and submits the prompt as
  its first Run. The factory returns `team = null` (the SessionHost owns the
  identity; anything else is refused). `spawn` also carries the lead's
  current `lead_model`, `lead_permission_mode` and `lead_reasoning_effort`.
  A refused or failed spawn becomes the lead's next Run, so its model learns
  of it: `<teammate-status from="<name>" state="failed">teammate was not
  started: <error></teammate-status>`, journaled as a typed `user_message`
  (`source` `session_host`, `kind` `teammate_spawn_failed`;
  `session_host.spawn_failure_source`/`spawn_failure_kind`). When the name
  was already open and its member refused the prompt, the text says
  `teammate did not take the prompt: <error>` instead. A failure while
  fulfilling such a report Run's own spawns is only logged, so a model that
  keeps asking for a name that cannot start gets one report, not a Run per
  retry (under the `App` the failure is a tool result, bounded by the turn
  limit). A name the lead
  already opened, still open, takes the prompt as its next Run; one whose
  member the Host closed is opened again under a fresh lease, after its old
  roster entry is dropped. Closing the lead closes the members it opened.
  Without a factory the requests stay pending for the Host to fulfil itself
  (open a `.role = .member` Session).
- `session_host.InheritLead{ .base = config }.factory()` is the factory that
  configures each member like its lead, as the bundled daemon's `App`
  teammates are: `base` (the configuration the Host opens its leads with;
  borrowed, outlives the SessionHost) with the lead's current model and
  permission mode, and the spawn's `effort` or else the lead's reasoning
  effort. `InheritLead.derive(base, spawn)` is the same mapping as a pure
  function. `agent_type` is not interpreted. Its factory declares
  `TeammatePermissions.lead`, below.
- `TeammateFactory.permissions` (`TeammatePermissions`, default `.own`) says
  whose permission state a member decides its tool calls with. `.own`: what
  `configure` returned, fixed when the member opened. `.lead`: its lead's
  imported rules, additional directories and Session memory, read at each
  tool call (`AgentSession.inheritPermissions`), as the bundled daemon's
  in-process teammates borrow their lead's permission context: a rule the
  lead gains through `update_permission_rules` or an "allow always"/"deny"
  answer, and a directory it gains through `set_additional_directories`,
  decide the member's next tool call, also inside a Run already going. Both
  Sessions remember answers in the lead's memory. The member's own
  `update_permission_rules` and `set_additional_directories` are refused
  (`command_result{ok:false, error_name:"PermissionsInherited"}`); its
  permission mode, tools, workspace root and the sandbox its shell runs in
  stay what `configure` returned. Locking: each member decision holds the
  lead's `lent_permissions` lock for the whole decision (never across a
  prompt); the lead replaces its rules or directories under that lock and
  frees the old ones after it. The lead's AgentSession outlives its
  members': the lead closes them before destroying its own, and its
  `destroy` waits for any member still being destroyed (permission/lent.zig).

Options: `max_queued`, `max_turns`, `teammates`, `transcripts`,
`ui_request_timeout_ms`, `ui_request_expiry`, `ui_request_wait`,
`idempotency_retention_ms`, `idempotency_max_keys`, `models`.
Authentication, tenancy and the transport stay with the Host.
To stream a Session's journal over SSE, parse the client's position with
`event_journal.Cursor.fromLastEventId` / `fromSince`, start from
`EventJournal.planResume(cursor)` (send `resync` when it reports a restart),
and label lines with `EventJournal.eventId`.

UI requests on a long-lived Session (#446; the wire side is
[WIRE_PROTOCOL.md §1.5](WIRE_PROTOCOL.md#15-ui-requests-approvers-expiry-suspended-runs)):

- **Approver.** An answer may carry `"by":"<approver>"`, 1 to 256 bytes; the
  request's `ui_request_closed` records it. `respond` refuses any other `by`
  with `error.InvalidApprover` and leaves the request open. `by` is
  self-reported, not authenticated: a Host that needs a verified approver
  sets it from its own authentication (or records the verified identity
  apart), never from the client's answer body.
- **Expiry.** `ui_request_timeout_ms` (null: no limit) and
  `ui_request_expiry`: `.cancel` (default, as before) closes the request
  `cancelled` and the Run goes on without the answer; `.interrupt` does
  that and stops the Run; `.re_announce` journals the same `ui_request` line
  again every period until someone answers. Under `.cancel` and
  `.interrupt` alike, an expired permission prompt is denied and the model
  reads that nobody answered in time, and an expired question or custom UI
  fails with `InputAborted`
  ([WIRE_PROTOCOL.md §1.4](WIRE_PROTOCOL.md#14-requests-nobody-answered)).
  `.re_announce` needs a period: with a zero `ui_request_timeout_ms`, `open`
  is `error.InvalidUiRequestTimeout`.
- **Waiting work.** A Session runs one thing at a time: a submission or
  command queued while a request is open waits behind it, never refused for
  it. `snapshot()` says why in `queue_waiting` (`.none`, `.run`,
  `.ui_request` with `pending_request_id`). A Host that wants the work to run
  at once opens another Session.
- **Suspend mode.** `ui_request_wait = .suspend` (default `.block`; needs
  `transcripts`, else `open` is `error.SuspendRequiresTranscripts`): a
  question or custom UI request ends its Run `suspended` (`Phase.suspended`)
  instead of holding the driver. The Session's directory keeps it
  (`ui_requests.json`, written whole and fsynced, with a result for every
  other call of the suspended turn; the kernel's `suspend.json` is not
  used); `close` leaves it
  there; `open(.resume)` under the id, after a restart too, announces it
  again under the same id; `respond` then resumes the Run once through
  `AdmittedRun.resumeWithResults`, journaled as `ui_request_closed` and
  `run_resumed`. Exactly once, with the transcript as the witness: the
  settlement is recorded before it enters the conversation and dropped once
  the resumed Run's transcript holds the call's result; a crash in between
  applies it on the next open, and an open that finds the result already
  there only drops the record. A call of the suspended turn that the kernel
  did not run (it denied or deferred it) is answered on resume with a result
  saying it did not run. Nothing else runs while a Run is suspended: queued work
  waits, and a team lead does not read its inbox, so a teammate's reply
  waits there, unread, and becomes the lead's next Run after the resumed Run
  and the queue. The resumed Run keeps the suspended Run's `trace_id`, turn
  limit and `stream_retry_budget`. Reopening a Session with an outstanding
  suspended call requires its effective permission mode and model at suspension.
  A mismatch makes `open(.resume)` return `SuspendedPermissionModeMismatch`
  or `SuspendedModelMismatch` before the driver starts or a member joins its
  team, and logs the recorded mode and model beside the ones the open asked
  for. Any other mode is refused, a narrower one too: permission modes have no
  order. The request and any recorded answer remain available when reopened
  with matching settings. A record written before these settings were kept
  (`ui_requests.json` version 1) cannot be checked, so its Run is never resumed
  with an answer: the Session opens, and the request is cancelled, also over an
  answer it recorded. The resumed Run only records the call failing with
  `InputAborted` and stops without a model request (`ui_request_closed`
  `cancelled`, `run_done` `aborted`), a log line names the request, and the
  Session takes new work as usual. Such a request takes no answer
  (`NoSuchRequest`), also when the project rules refuse the Run that records
  its cancellation and the request is announced again; an `interrupt` or the
  next open cancels it again. An already consumed request does not constrain
  a reopen. A question's answers reach the model as
  AskUserQuestion's result; a custom UI's `result` is the tool's result as
  is (the kernel's suspension convention); a cancelled or expired request is
  the call failing with `InputAborted`. Request ids are kept too, so none is
  reused across restarts. Each open request has its own id, and `respond`
  gives an answer only to the request it names: a permission request that
  blocks beside a suspended question is answered under its own id
  (`pending_request_id` shows it while it blocks). A `ui_requests.json` this
  version cannot read (corrupt, or written by a later version; a field it
  does not know is ignored) is left as it is and never written over:
  requests then block as under `.block`, under ids past the file's
  `next_id` and past the clock in milliseconds. A Run submitted under an
  idempotency key keeps the key spent while it is suspended, however long
  the request waits; once the resumed Run ends, the key's
  `idempotency_retention_ms` counts from the Run's start as before, so a
  Host whose requests may wait long sets the retention above the longest
  wait plus its redelivery window. One crash window is left: a crash after
  the suspended turn reaches the transcript and before `ui_requests.json`
  records its request loses the request; the next Run finds the call without
  a result and closes it as any unanswered call is closed (message_repair),
  so the conversation stays valid but the question is not asked again. A
  fresh `open` under the id drops a suspended Run with the conversation it
  belonged to. **A permission request is never
  suspended:** the kernel's permission gate reads a `pending` answer as no
  answer and denies the tool unasked, so under `.suspend` a permission
  request blocks as under `.block` (the Session reports `.running` with the
  request pending) and is cancelled by `close`. Making permission requests
  survive a restart needs the kernel to suspend at its permission gate and
  run the approved call on resume; that is follow-up work.

Static trusted plugins can contribute typed tools, streaming tools, services,
advisory policies, and deterministic provider dialects. Process plugins can only
contribute isolated tools through the versioned wire protocol. Neither receives a
mutable AgentLoop, permission, formal, or TinyKG handle.

See [LIB_API.md](LIB_API.md) for the dependency/build wiring and
`example/main.zig` for a complete consumer fixture.

## AgentCore binary embedding

Zig 0.16 Hosts can declare the installed npm package as a local dependency
in `build.zig.zon`. The [Zig example](../scripts/npm/main/README.md#zig)
shows how to link the prebuilt AgentCore library and import its typed SDK.

Hosts explicitly connect configuration MCP with `mcp->connect_configured` and
enable the Session's `configured_mcp` policy. Repeated calls retry connections,
optionally forcing one `server`; Runs retain immutable connection snapshots.
Sessions of one Runtime share server state. `EnterWorktree` and `ExitWorktree`
switch only the calling Session's working root, including relative file and
Bash operations. The [ABI behavior table](AGENTCORE_BINARY_ABI.md#defaults-compared-with-the-cli)
also records the retained differences: background approval requests are denied,
and a Teamwork interview cannot yet be cancelled through the ABI.

Zig hosts decode auth logout and token-import JSON with
`decodeAuthLogoutResult` and `decodeAuthImportResult`. Their owned results
expose typed outcomes, notices and enums; missing required fields and unknown
enum values fail decoding. Release each result with `deinit`.

Provider and MCP administration refusals decode with `decodeProviderRefusal`
and `decodeMcpRefusal`. Their `error` fields are `ProviderRefusalKind` and
`McpRefusalKind` enums; unknown reasons fail decoding. Optional diagnostic
fields remain available, and each owned result is released with `deinit`.

The source-free bundle is one coordinate root: `sdk/metask/agentcore.h`
(C11/C++17), the `sdk/zig` and `sdk/rust` bindings, one target-specific static
library, the manifest-pinned ripgrep runtime asset, and a manifest whose file
allow-list and SHA-256 values are mandatory. Consumers call only
`metask_agentcore_get_api`: argument `METASK_AGENTCORE_ABI_V1` preserves the
original table sizes; `METASK_AGENTCORE_ABI_V1_EXTENSIONS` negotiates optional
table tails with fallback to the original profile. Both require ABI revision 40,
the exact 144-byte root, all fifteen mandatory typed tables, reserved zeros, function
slots, and the schema-1 bundle manifest. The ABI is experimental, with no
compatibility shim between revisions: pin a bundle, not only a semantic version.
Agent job list/describe/cancel include the existing bounded `current_tool` and
`current_tool_input` snapshots. New libraries supply strings, including known
empty values; missing fields from older libraries remain unknown. Finished jobs
retain the last action, so Hosts consider status before rendering activity.

Teamwork hosts can cancel an active interview by ID with `teamwork->abort_interview`. The Session’s `jobs->list` reports the pending proposal and the liveness of each started teamwork worker. See [Teamwork](AGENTCORE_BINARY_ABI.md#teamwork).

The extension profile's optional `session_control.initialize` accepts an independent
state descriptor over the existing create/restore configs, imports canonical Goal
identity and usage, and can bind restored committed history to transcript recording.
Its optional `export_state` companion saves raw history and compact positions as
opaque schema-2 bytes; the old exporter retains its bounded model projection.
The original restore config remains 64 bytes and its default still writes no files.
From revision 32 its `run_control_flags` (offset 32) chooses a restored
Session's run controls for `restore` and `initialize` alike (#1240), and a
recording restore whose saved transcript is neither the checkpoint's
conversation nor a complete prefix of it is refused with
`CHECKPOINT_SUPERSEDED` (35) and writes nothing.
What the fifteen tables cover, signing in and out through the `auth` table, provider configuration through the `provider` table, model offers through the `models` table, MCP, Skill and agent management, fresh sessions under a Host-chosen `new_session_id`, saved sessions through the `transcript` table, background jobs and the Session task ledger (`list_tasks`) through the `jobs` table, team mail, the knowledge graph through the `kg` table, Teamwork runs, the run policy, shell commands, background requests and hooks, provider protocol selection, the `on_event`
observation stream and its visible-output tags, stopping and joining background
work while retaining the readable Session (`jobs->stop_all`), independent
diagnostic/extended observation flags and idle event pumping
(`session_control->poll_events`), input submitted to an active
Run (`session->submit_input`, the `input_adopted` event and the `RunResultV1`
input counts), automatic compaction inside a Run (the model window, a
provider's context-window refusal and checkpoint capacity each compact the
Conversation at a safe boundary and the same Run continues; the summary
request is budgeted and the replacement commits only if the checkpoint fits —
the `auto_compact` event and its `cause`), the structured reason a Run stopped
with `STOP_API_ERROR` (the `model_error` event), the request overrides a
route leaves out (the `request_overrides_unsent` event), each request's own re-issue
after a stream that broke off without an answer and before any tool call
started (#461), and the Host-granted stream retry budget beyond it
(`RunOptionsV1.stream_retry_budget`: a Run re-issues such a request further
times, after output and a started tool call too); every mid-stream re-issue
(including when nothing was shown) closes its segment `discarded`, emits
`thinking_discarded` when thinking was shown, and emits `retry_notice` before
waiting a cancellable 1 s then 3 s backoff, the in-place credential update (`session->update_credential`),
edit-and-rerun (`session_control->rewind_to_user_message` and its three refusal statuses), the Session goal (the `goal` table, goal-continuation Runs, the
`goal_updated` event), the host-scheduled team (`enable_teams`, the `team`
config, and the `team` table's `describe` and `poll`), the Workspace Skill
catalog and its source priorities (`SkillSourceV1.priority` and the query's
`default_user_source_priority` / `default_workspace_source_priority`, which
pick one winner among same-scope sources defining one Skill name), the
progress-update reminder for silent tool rounds (`RuntimeConfigV1.progress_updates`, #1046), process plugins, Host streaming tools, journal profiles,
and the Completion boundary are specified once in
[AGENTCORE_BINARY_ABI.md](AGENTCORE_BINARY_ABI.md) and not repeated here.

## Tool result contract

All tool origins converge on the same typed result:

```zig
const ToolResultBody = union(enum) {
    @"inline": InlineResult,
    artifact: ArtifactReceipt,
    structured_error: StructuredToolError,
};
```

Unknown or large producers should begin a kernel-owned capture before byte zero.
The capture computes SHA-256, bounded previews, quotas, and CAS publication while
streaming. Conversation receives deterministic inline bytes or an artifact
envelope; `ReadArtifact` restores bounded slices. UI and post-tool observation can
consume the original result without changing model-visible projection.

Results above `per_result_bytes` are sealed during execution and published at the
batch commit boundary. The sealed receipt renders a byte-identical artifact envelope;
publication failure uses `retainInlineAfterFailedPublish`, falling back to inline bytes
when allowed or a bounded `ArtifactPublishFailed` tool error otherwise. Other producers
that still publish during execution are tracked in #65.

Text returned by a tool is UTF-8 encoded at the text boundary and every bounded
text page ends on a code-point boundary. Raw process or document bytes remain
artifacts (or explicit base64 envelopes) and are never written as JSON text.
`TaskOutput` keeps source byte cursors: `output_next_offset` is the cursor for
the next request, `output_size_bytes` is the current source size, and the legacy
`output_total_bytes` field has the cursor value for compatibility. A cursor is
not a JSON or base64 length.

### JSON nesting limit

JSON that comes from outside the process is refused when it nests arrays and
objects more than 100 levels deep, before it is parsed into a value. The limit
stays below the 127 levels serde_json accepts by default, so every value the
kernel admits can be read by the bundled terminal interface.

- Tool-call arguments deeper than that, including the arguments a PreToolUse
  hook rewrites them to, are not run. The model gets a tool error named
  `ArgumentsTooDeep` (code `invalid_args`, recoverable), and the turn goes on.
- AgentCore Host requests (`request_json`) deeper than that are refused with
  `STATUS_INVALID_ARGUMENT`. A Host answer to a UI request that deep is read as
  unreadable, like a malformed one.
- `POST /message` answers `400`
  ([Web and daemon messages](#web-and-daemon-messages-post-message-and-get-state)).
- Settings files and `config.json` that deep are treated like files that do not
  parse.

## Prompt-cache contract

For equivalent effective configuration, one provider request must be a byte prefix
of the next request until deliberate compaction. These are never model-visible:

- plugin generation/id/path and activation bookkeeping;
- operation journals, telemetry, TinyKG receipts, timestamps, and random ids;
- staging paths for artifacts or external binaries.

A real tool schema, system instruction, dialect output, conversation append, or
compaction may change the cache key. Tests compare serialized provider requests,
not internal object identity.

Selecting, staging, or explicitly overriding a TinyKG executable does not change
provider-visible bytes. TinyKG receipts and bundle identities remain execution
metadata; only governed memory content deliberately appended at a checkpoint can
change the subsequent request.

An AgentSession prompt profile is frozen into the Session: the same profile
renders the same system prompt on every Run, and replacing it while idle is one
deliberate cache boundary, announced by the next Run's `prompt_manifest`.
Volatile Host facts (the date, page state) belong in per-Run context blocks,
which join the conversation as user-role content after the existing history, so
they extend the cached prefix instead of moving the system prompt. The date is
supplied by default (issue #276): AgentCore leads each Run's context with a
`currentDate` block in the process's time zone, or in a UTC offset the Host
gives per Run (`RunOptionsV1.time_context_code` / `utc_offset_minutes`); a Host
`currentDate` block replaces it, and `TIME_CONTEXT_OFF` drops it. An explicit
Skill invocation Run (`RUN_INPUT_SKILL`) takes context blocks and the date
like any other Run (#534): they lead its invocation record, ahead of the Skill
body. The CLI's
user-context message always states the session's start date and zone, and the
first Run on a later local date gets one "the date has changed" notice in that
turn (`agent_loop.Options.time_announcer`). Source-level Hosts build the same
text with `core.time_context` (`systemZone`, `Zone.fromHostOffset`, `today`).

A Session goal (issue #277) is one objective with an optional token budget.
`core.goal` owns its rules: the transition table (`State.apply`, `update`), and
the `Meter` the agent loop charges per provider response (non-cached input plus
output, automatic compaction included) for every Run that began on an active
goal, however the Run ends. A budget used up mid-Run makes the goal
`budget_limited` and asks the model, once, at the next turn boundary to wrap
up; the Run is not cut off. `AgentSession` owns a goal (`setGoal`,
`updateGoal`, `clearGoal`, `currentGoal`), charges it on every Run, and emits
`CoreEvent.goal_updated`; AgentCore exposes it as the `goal` table and the
`RUN_INPUT_GOAL_CONTINUATION` input kind. A host-scheduled team (issue #277)
is the same core `swarm` seam: with `RuntimeConfigV1.enable_teams` the lead and
member Sessions carry a `SessionHostConfigV1.team`, delegation records a spawn
request the Host fulfils, and the `team` table's `describe` and `poll` read the
roster and take a teammate's reply.

## Errors and ownership

Public boundaries use tagged states or explicit error sets. Callback buffers are
borrowed only for the documented call duration. Returned buffers always have a
documented paired release API: AgentCore-owned byte buffers are released with
`api->buffer_release`, while callback-owned buffers are released by the host's
registered release function. Hosts must not retain sink pointers, call mutating
session APIs reentrantly, or destroy a runtime with active sessions. The normative
ownership rules live beside each public header/type and its consumer fixture.

## Teamwork Manager MCP (#522)

The normative Manager protocol is [TEAMWORK_MCP.md](TEAMWORK_MCP.md).
`teamwork/mcp_server.zig` exposes `Server.init(gpa, run: *runtime.Run) Server`,
`handle(self, gpa, line) error{OutOfMemory}!?[]u8`, `serve(self) !void` on
stdin/stdout, and `serveFds(self, input: platform.fs.Fd, output: platform.fs.Fd)
!void`. The host starts an already-user-approved run and retains ownership.
`handle` responses are owned by its allocator; the caller frees them. Serving
uses bounded NDJSON with protocol-only stdout and cancels live runs on EOF.

The tools are `teamwork_status`, synchronous `teamwork_dispatch` (only
implementer/reviewer and optional instructions), `teamwork_run_candidates`
(parallel candidates and the judge, #525), `teamwork_request_completion`
and `teamwork_cancel`. No tool starts or approves a run, replaces the approved
request, changes configuration/budget/check command, or chooses a workspace.
The runtime alone verifies review approval, independently audits and merges;
an unavailable audit cannot complete. Results contain real runtime snapshots
in text and structured content. See the normative document for lifecycle,
error codes, ownership, limits and cancellation semantics.
