# AgentCore changelog

AgentCore's version is declared in `build.zig.zon`. The
[upstream release ledger](agentcore-releases.json) records historical ABI
revisions and the MetaCodes releases that carried them. The
[MetaCodes changelog](https://github.com/metask-ai/metacodes/blob/e125b836ab9ec6d3d052ccefb175829c8da97a6d/CHANGELOG.md) records the former
application releases.

Note a change a Host can see under `## Unreleased`, in `### Added`, `### Changed`,
`### Deprecated`, `### Removed`, `### Fixed` or `### Security`, and what a Host
must do about it under `### Migration`.

## Unreleased

## 0.24.0-fork.2 — 2027-01-02

Synced through upstream `d86c44e9e`. AgentCore ABI v1 moves from revision 39
to 40. C structures, function tables and status codes are unchanged.

### Added

- `model_error` reports `unexpected_html` when a model endpoint returns a web
  page, including a captive portal. It adds `synthetic_message` and
  `elapsed_ms` and distinguishes `html_response`, `endpoint_redirect`,
  `response_head_timeout` and `response_body_timeout` in `code`.
- `retry_notice` adds `next_attempt`, `outage_elapsed_ms`,
  `retracted_visible_output` and `reason`. Sessions with
  `CALLBACK_FLAG_EXTENDED_EVENTS` also report `wait_notice` and `retry_attempt`.
- `transcript->list_sessions` accepts `"scope": "all"` across folders. In this
  scope `cwd` is optional. Filters include inclusive `modified_after_ms` and
  `modified_before_ms`, `only_archived` and `limit` (1–1000, default 1000).
  Entries include `folder`, `folder_source` and `in_current_folder`. The reply
  reports `truncated` and the count of `unreadable_folders`. Both scopes
  report `diverged` when an unmerged, differing legacy copy still exists.

### Changed

- Persisted Sessions save before each model request and before executing the
  tools in an answer. After a forced exit, reopening restores the conversation
  up to the last save. A tool without a recorded result may have run.
- By default, DNS and connection failures, stalled TLS handshakes and direct
  TLS handshake disconnects retry for up to 10 minutes of awake time. The
  budget resets on connection, with at most 64 attempts, a 30-second connect
  timeout per attempt and a 10-second backoff cap. Request-send and response-
  head stalls allow three attempts by default. Certificate, hostname, protocol
  and proxied TLS handshake errors stay capped at three attempts.
  `CLAUDE_CODE_MAX_RETRIES=0` makes one attempt.
- Mid-stream reissues wait 1 second and then 3 seconds. Both waits are
  cancellable. Even a disconnect before visible output now emits
  `retry_notice` and moves `run_state` to `retrying`.
- Each `tool_start` reflects an actual start. Parallel tools emit `tool_result`
  as they finish, with sealed results held until publication. An
  `environment_fault` follows its own result. Unstarted calls emit no start.

### Fixed

- Aborting a Run stops a wait for OAuth renewal or its shared lock promptly
  and leaves another caller's renewal intact. A switch from Messages to Chat
  Completions preserves retry numbering and limits.
- Node Worker termination cancels active Runs and manual compactions, including
  during synchronous callbacks, dynamic MCP callbacks and compaction admission.
  Concurrent Workers synchronize initial library loading and blocked stream
  readers wake on completion.
- Opening, reading, exporting or resolving a saved session by ID reports
  `CORE_ERROR` with `AccessDenied` for unreadable session data. Title and
  `latest` searches still consider only readable sessions. Reading, renaming,
  archiving, deleting, checking occupancy and requesting handoff can find a
  session after its working folder was deleted.
- Migration preserves newly created empty session directories and merges
  title and archive changes by their individual timestamps. Legacy tool
  results survive while a legacy copy remains.
- Built-in context and output limits apply only at the provider's official
  endpoint. Proxy selection skips unsupported schemes and permanent proxy
  refusals such as HTTP 407 stop after the first attempt.
- `Read` handles notebooks with large inline images up to the 10 MiB streaming
  threshold. Language server discovery skips relative PATH entries and
  handles Windows drive and UNC roots.

### Migration

- Pin and reload the revision-40 bindings and matching native library
  together. Rebuild C consumers with the matching header.
- Accept the new error category and additional error, retry and session
  fields. Handle the two new extended event tags or ignore unknown tags in
  `on_event`. Callbacks for a Session remain serialized and may change threads.
- Refresh `content_id` before conditional writes. It can change several times
  during one Run. Check the effects of interrupted tools before replaying them.
- Allow tool starts and results to interleave and account for calls that
  never start. Allow retry notices with no output to retract. Review host
  deadlines against the longer connection budget.
- Distinguish unreadable sessions from missing IDs. Keep `cwd` for the default
  project scope and send the new filters only with `"scope": "all"`.
- On Windows, provide a native `.exe` or `.com` language server on an absolute
  PATH entry. Script wrappers such as `.cmd` are refused.

## 0.24.0-fork.1 — 2026-12-31

Synced through upstream `38ad6f40e`, which is newer than AgentCore 0.24.0. The
C ABI stays at revision 39. Node now uses the upstream binding. The npm
package remains `@zogien/agent-sdk` with `Read`, `Glob` and `Grep` enabled by
default, bundled ripgrep and `resolve().kgServiceExecutable` for TinyKG.

### Added

- Node exposes Skill overrides and per-Skill grant states, team mail and spawn
  operations, and transcript outcomes and diagnostics from manual compaction.
  `exportState()` preserves messages that `exportCheckpoint()` summarizes.
- Model and catalog requests honor HTTP, HTTPS, ALL and NO proxy environment
  variables. Metask API keys can select chat-only models.

### Changed

- Anthropic Messages defaults to `https://www.metask-ai.com/v1/messages`.
  Requests with JSON deeper than 100 levels fail with `INVALID_ARGUMENT`.
  Equally deep UI answers are unreadable and tool arguments fail with
  `ArgumentsTooDeep` before execution.
- Parallel host tools emit results as they finish. A PreToolUse hook killed by
  a signal blocks the call. Windows jobs preserve negative exit codes, and
  background shell output is capped at 256 MiB. Windows x64 bundles include
  signed ripgrep, TinyKG and TinyKGd.
- Refused turns stay in history but drop out of later model requests. Output
  limits account for the model's context window. Earlier images omitted for
  the request budget remain in the transcript. A provider cap below 16 MiB
  can replace new images with placeholders and emit a notification.

### Removed

- Session descriptions no longer expose `artifacts` in any binding. Checkpoint
  bytes still exclude external tool results.

### Fixed

- Worker termination releases pending Node callbacks and aborts active Runs.
  Aborted tool calls distinguish unstarted work from unknown outcomes.
  Python skips a background handler already answered during shutdown.
- Invalid UTF-8 in tool results no longer prevents subsequent Runs or
  checkpoint export. Stream bytes remain available through `ReadArtifact`.
  Distinct read-only MCP lookups with identical results can make progress.
- A later Run can connect to a slow-starting TinyKG service. Sandboxed file
  operations can find the helper shipped beside the library or in the bundle.
  I/O cancellation survives closing one of several Runtimes on macOS and Linux.
- Session migration checks free space and reports blob copy failures.
  A handoff blocked by a background job retries a pending save and can report
  `turn_unsaved: true`. Newer-format import refusals retain their diagnostics.

### Migration

**Checkpoint recovery.** Remove reads of `session.describe().artifacts.root`
and `earlier_root`. The Host must track the source store alongside the
checkpoint. A successful restore alone does not make missing files readable
by `ReadArtifact`. Before upgrading, retain the files from both locations if
the old binding reports them.

1. Save `session.exportCheckpoint().data` or `session.exportState().data`,
   `session.describe().session_id` and the source paths. For a session without
   transcript persistence the blob directory is
   `<state root>/agentcore/sessions/<session_id>/tool-results/sha256/`.
   The root is `settings.stateDir`, then `METACODES_HOME`, then `.metacodes`
   in `workspaceHome` or, if absent, `workspace`.
2. With `persistTranscript`, look beside the saved conversation under
   `<sessions root>/projects/<cwd hash>/<session_id>/tool-results/sha256/`.
   The [saved-session contract](doc/AGENTCORE_BINARY_ABI.md) covers how
   `settings.sessionsDir` and the environment select that root. Include any
   legacy blobs from the non-persisting path too. For snapshot directories
   from `0.23.0-fork.2`, use `checkpoint.bin` and `blobs/*.blob`.
3. Close the original session. A restored session keeps its id but does not
   persist its transcript or look beside the saved conversation. Before
   restoring, copy the needed `*.blob` files without renaming them into
   `<new state root>/agentcore/sessions/<session_id>/tool-results/sha256/`.
   On macOS and Linux create **both** `tool-results` and `tool-results/sha256`
   with mode `0700` first. Check existing directories too. Broader access
   makes `ReadArtifact` report `ArtifactDirectoryUnsafe`. Use regular files
   with mode `0600` and no hard links.
4. Set an absolute `settings.stateDir` on the first Runtime in a fresh process
   when moving to a new state root. Call
   `runtime.restoreSession({ checkpoint: data, ...options })` with tools,
   permissions and credentials supplied again. Inspect `restoreReport.skill`
   for narrowed or invalidated grants. See [Checkpoints](sdk/node/README.md#checkpoints)
   and the [cross-process test](tests/integration/checkpoint-artifacts.test.mjs).

**Zig events.** Match `CoreEvent` tags `.teamwork_snapshot`, `.teamwork_event`
and `.request_overrides_unsent` in place of the fork's corresponding raw
`EVENT_TAG_*` constants.

**Host configuration.** Replace explicit `https://napi.metask-ai.com` URLs
with `https://www.metask-ai.com`. Check keys and models on the new endpoint.
A web search backend still using the old origin needs its own key and model.
Sign in again for expired legacy OAuth credentials. Keep the shared library
loaded for the life of the process on macOS and Linux because its SIGIO
handler can remain installed after the last Runtime closes.

**Node calls.** The examples below use the [current declarations](sdk/node/index.d.ts).

- **Deadlines and cancellation.** Remove tool `timeoutMs`, `abortOnTimeout`
  and session `uiTimeoutMs`. Set a Host timer and clear it when work finishes.
  Use `context.signal` or `request.signal` to stop waiting when a Run ends.
  To end the Run on timeout, call `session.abort(ABORT_TIMEOUT)`. Session and
  stream `abort()` return a status string synchronously. Await the Run result
  separately. MCP server timeouts still apply.
- **Tools.** Replace `streamTool()` entries in `hostTools` with descriptors in
  `hostStreamTools`. Write `Uint8Array` chunks to `context.sink.write()`, check
  each synchronous status and return `{ status: 'ok', media: 'text_utf8' }`
  (or `json` or `binary`). Report failure or rejection with a status string and
  optional `detail`. Buffered handlers can throw `new ToolError(text, { cause })`.
  Drop `HOST_FAILED`, `HOST_REJECTED`, `ToolError.status` and `context.callId`.
- **Run input and numbers.** Use strings or arrays of parts tagged with
  `kind: 'text'` or `kind: 'image'` in `run` and `stream`. Replace tagged Run
  objects with `runSkill`, `continueGoal` or `continueHistory`. Use `bigint`
  for Run ids, `submit(text, 42n)`, durable budgets and checkpoint limits
  except `chunkBytes`. Use a number for `rewindToUserMessage(position)`.
  JSON numbers such as `last_modified_ns` may round. Compare `content_id`
  for equality. Check `checkpointOutcome` for `budget_exhausted` instead of
  `budget_required`.
- **Limits.** Check for `RESOURCE_LIMIT` on oversized prompt profiles, context
  blocks or images. Use numeric `order` values in prompt profiles. Remove
  unknown keys from `settings`. Checkpoint defaults for `hardBytes`,
  `maxSectionBytes` and `chunkBytes` are 1 GiB, 256 MiB and 1 MiB. Set them
  explicitly to keep the previous 64 MiB, 64 MiB and 64 KiB limits.
- **Compaction.** Call `await session.compact(7n)` and synchronous
  `session.abortCompact(7n)` with an optional operation id. Read `inputTokens`,
  `outputTokens`, `cacheReadInputTokens` and `cacheCreationInputTokens` directly
  on the result. The nested `usage` object is gone.
- **Skills.** Use `const { catalog, descriptor } = await
  runtime.resolveWorkspaceSkillCatalog({ workspaceRoot })`. Rename the query
  field `workspace` to `workspaceRoot` and always supply it. Read metadata
  from `descriptor`. Replace the id array with `skillPolicy: { grantedSkillIds }`.
  Replace `bindPolicy(catalog, ids)` with `bindSkillPolicy(policy, catalog)`
  and `releaseCatalog` with `releaseSkillCatalog`. Pass
  `argumentsJson: JSON.stringify({ values })` to `runSkill`.
- **Goals and teams.** Use `setGoal({ objective, tokenBudget: 5000n })` and
  `updateGoal({ action: 'pause' })`. Pass a `bigint` for any updated budget.
  Unwrap `getGoal().goal`, `describeTeam().team` and `pollTeam().input`.
  Each inner value can be null.
- **MCP.** Supply a [connector](sdk/node/README.md#host-mcp-servers) for every
  transport, including stdio. Implement `open`, `request`, `requestToolStream`,
  `notify` and `close` on it. Supply client name and version, negotiation policy
  and timeout. Use 32-byte `Uint8Array` identities and fingerprints and
  `bigint` limits and desired revisions. Wrap selectors in `{ selectors }` for
  `mcpSelection` and `updateMcpSelection`. Read `describeMcp()` synchronously.
- **Saved sessions.** Use ABI JSON names such as `session_id`, `dest_dir`
  and `expected_content_id`. Runtime methods `listSessions`, `resolveSessionId`,
  `readMessages`, `importProgress`, `deleteSession`, `renameSession`,
  `setArchived`, `migrateSessions`, `sessionOccupancy`, `requestHandoff` and
  `describeDirectories` now return directly. Replace Promise chains with
  direct reads and `try/catch`. Keep awaiting `exportSession` and
  `importSession`. Use `ImportSessionRequest` and `ImportSessionResult`. Only
  `source: 'metacodes'` accepts `report_id`. Read structured refusals from
  `error.refusal` instead of `error.failure`. Passing `savedSessionId` enables
  transcript persistence.
- **TypeScript.** Replace `StreamTool`, `SkillInvocation` and `DurableBudget`
  with `HostStreamTool`, `SkillInput` and `DurableBudgetProfile`. Use
  `ConstructorParameters<typeof Runtime>[0]` for the former `RuntimeOptions`
  and `Parameters<Session['run']>[0]` for the former `RunInput`.
  Migrate `ToolContext`, `PromptSection`, `CheckpointExport` and `CancelResult`
  to `ToolCallContext`, `PromptProfileEntry`, `Checkpoint` and `AbortStatus`.
  Replace `McpConnection` and `McpExchangeOptions` with `McpConnector` and
  `McpRequest`. Narrow the JSON results that used to have `SessionDescription`,
  `SavedSession`, `SessionOccupancy`, `TranscriptPage` or `TranscriptBlock`
  types. Use the declared `allowOnce`, `allowSession`, `denyOnce` and
  `denySession` helpers for those permission scopes. `allowTool` and
  `denyTool` are absent from the declarations.

## 0.23.0-fork.2 — 2026-12-25

### Added

- ABI revision 39 (from 36). `transcript->list_sessions` and
  `resolve_session_id` report `display_label`, `title_guess`, `auto_title`,
  `custom_title`, `title_source`, `created_at_ms`, `byte_size`, `archived`,
  `creator_product` and `writer_product`, and take filters such as `query`,
  `include_archived` and `latest`. `transcript->rename_session` and
  `set_archived` change a saved session nobody holds, and
  `session_control->rename_session` an open one (upstream #1730, #1739).
- `SessionCreateConfigV1.auto_title_code` turns on a background title request
  after a persisted Session's first answer, on the providers with a low-cost
  model. It is off unless the Host asks. A title change arrives as
  `session_title_updated`, during a Run or through `poll_events`, when
  `CALLBACK_FLAG_EXTENDED_EVENTS` is set (upstream #1739).
- Applications can share saved sessions. `transcript->session_occupancy` tells
  who holds up to 200 sessions and whether they are busy; `request_handoff` and
  `session_control->handoff` pass an idle one from one application to another;
  `sync_gate_code` opens a session that cannot change until the Host confirms
  the version it shows. `read_messages` and `describe` report a `content_id`
  that names that version, and `delete_session` takes `expected_content_id`
  (upstream #1787).
- `runtime->describe_directories` names the shared sessions directory, the one
  metacodes uses, and whether earlier sessions still wait to be copied.
  `transcript->migrate_sessions` copies another state directory's sessions and
  has a `dry_run`. `import_session` from `metacodes` also copies the tool results
  the conversation refers to, and `import_progress` follows it from another
  thread by `copy_id` (upstream #1739, #1787).
- Node: `Runtime` has `renameSession`, `setArchived`, `migrateSessions`,
  `sessionOccupancy`, `requestHandoff`, `importProgress` and
  `describeDirectories`, each returning a Promise; `Session` has
  `renameSession` and `handoff`; the Session options `autoTitle` and `syncGate`
  are new. Python has the same as `rename_session`, `set_archived`,
  `migrate_sessions`, `session_occupancy`, `request_handoff`, `import_progress`,
  `describe_directories`, `handoff`, `auto_title` and `sync_gate`. A refused
  call's wire error is on `error.refusal` as well as `error.failure`.
- The preview bits `PREVIEW_TASK_EVIDENCE` (0x20) and
  `PREVIEW_TASK_VERIFICATION` (0x40). `PREVIEW_ALL`, which the Node and Python
  `preview` option sets, includes them.
- `METASK_HOME` names a sessions root shared between products:
  `$METASK_HOME/sessions`. It ranks after `sessions_dir` and
  `METACODES_SESSIONS_DIR` and before `state_dir` and `METACODES_HOME`.

### Changed

- A Runtime that names no directory for saved sessions (`sessions_dir`,
  `METACODES_SESSIONS_DIR`, `METASK_HOME`, `state_dir` or `METACODES_HOME`)
  keeps them in `~/.metask/sessions` (`%USERPROFILE%\.metask\sessions` on
  Windows) instead of under `~/.metacodes`. The first `runtime->create` copies
  the earlier sessions there and leaves the originals in place. When the new
  directory cannot be written, the Runtime logs one warning and stays with the
  old one (upstream #1735).
- A Run whose response ends in a refusal, a safety or content filter, a paused
  turn, a context window filled mid-answer, a malformed tool call or a
  cancellation stops with `STOP_API_ERROR` and one `model_error` event; before,
  it stopped with `STOP_END_TURN`. `code` is the provider's stop identifier and
  nothing of that response enters the Conversation (upstream #1731, #1742).
- A Run input that by itself does not fit the model's window is left out of the
  Conversation and never sent. The Run returns `STOP_API_ERROR` with
  `model_error` `code` `message_exceeds_context_window` and `attempts` 0.
  `submit_input` refuses such an input with `STATUS_RESOURCE_LIMIT`.
- A manual `compact` that cannot make its summary changes nothing and returns
  `COMPACT_ABORTED` with a diagnostic naming the cause; before, it dropped the
  older messages and returned `COMPACT_DEGRADED`.
- `resolve_session_id` no longer accepts the first characters of an ID. It takes
  the whole 24-character ID, an exact title or `latest`.
- `initialize` with `restore_transcript` compares the checkpoint with the saved
  conversation by `content_id`: anything written elsewhere since, or a deleted
  conversation, is `CHECKPOINT_SUPERSEDED` (upstream #1787).
- In a Session with a sandboxed shell, `ApplyPatch`, the files a Skill includes
  and the Git commands behind worktrees and checks run inside the sandbox.
  `CodeMap` and `FindSymbol` answer `capability_unsupported` there, because
  language servers run outside it.
- The `target` of a `file_target` permission candidate, and the grant it makes,
  is the physical path the call resolves to, links followed (upstream #1766).
- `request_overrides.max_tokens` takes effect on OpenAI-compatible and Gemini
  routes whose `dialect` names an output limit field; before, it was ignored
  there (upstream #1741).
- Hooks loaded with `reload_hooks` take `shell` and `args`, and on Windows run
  in Git Bash or PowerShell, never cmd.
- When only `meta.json` could not be written, `transcript_outcome_code` is
  `WRITTEN` with a `transcript_error_code`; before, it was `FAILED` although the
  turn was saved.
- A Session that enforces project rules needs a Lean kernel in a workspace whose
  rules are active, and the Host supplies it through `METACODES_LEAN_KERNEL_PATH`
  and `METACODES_LEAN_KERNEL_SHA256`. AgentCore ships no kernel and never
  downloads one; without it the Run fails and does not run without the rules
  (upstream #1737).

### Fixed

- Python: `Session.close()` and `stop_background_work()` no longer hang when an
  `on_event` listener or a background sub-agent's Host tool calls back into the
  Session. A background Host tool's handler runs on its own thread, and a call
  still pending is answered `session closing` instead of being waited for; a
  `stream_tool` handler is still waited for. `Runtime.close()` waits for calls
  other threads have made, Ctrl+C during `close()` no longer destroys a handle
  twice, and a Runtime dropped without `close()` no longer crashes a background
  sub-agent that calls a Host tool later.
- Signed and redacted thinking on Anthropic Messages, and `reasoning_details` on
  OpenRouter, go back to the provider on later turns, a restored Session
  included. When an endpoint refuses them, the request is sent once more without
  them (upstream #1740).
- Text, thinking and tool arguments no longer carry replacement characters where
  a provider split a character between two chunks, a chunk that carries
  reasoning, text and tool calls together delivers all of them, and Gemini
  thought parts arrive as `thinking_chunk` (upstream #1741, #1742).
- A tool call cut at the output token limit is not dispatched; the model is asked
  again, and four such turns in a row stop the Run with `model_error`
  `output_limit` (upstream #1745).
- A tool call a model writes as text into its reasoning is dispatched, or asked
  for again when incomplete, instead of ending the Run with an empty answer.
- A Run whose conversation holds close to 16 MiB of images no longer ends with
  `STOP_CHECKPOINT_BUDGET_EXHAUSTED`; the oldest images the model has seen give
  way first.
- After compaction the first message of a request is a user message carrying the
  summary; it was an assistant message (upstream #1742).
- A saved session with a single message longer than 16 MiB can be restored, read
  and imported.
- `read_messages` marks the context a Run started with, such as today's date, as
  `host_injected`.
- Fewer Bash and Monitor calls count as reading a stored password: `source`,
  `eval` or `bash -c` on a variable does so only when its text names a credential
  tool.
- A Session that enforces project rules in a subdirectory of a repository also
  enforces the rules of the repository root, and a forked Skill the model invokes
  runs under the parent Run's rules (upstream #1739).
- On Windows, files AgentCore opens are not inherited by processes the Host
  starts, so saving a conversation no longer fails while such a process runs.

### Migration

- Rebuild against the revision-39 header, bindings and SDK; a revision-36
  library is refused at discovery. `RuntimeApiV1` is 48 bytes, `TranscriptApiV1`
  104, the extended `SessionControlApiV1` 192 and `SessionCreateConfigV1` 88.
  `SessionInitializeConfigV1.reserved1` is now `sync_gate_code`. Zero in the new
  fields keeps the earlier behaviour.
- A Host that sets no directory finds its sessions in `~/.metask/sessions`. The
  first start copies the earlier ones, which can take time and disk space for a
  large history. To stay in a directory of your own, set `state_dir` or
  `sessions_dir`.
- Handle `STOP_API_ERROR` where a refused, filtered or cut-off answer used to be
  `STOP_END_TURN`. `model_error.attempts` can be 0: the input was not sent, so
  give the text back to the user and do not retry it.
- Pass a whole session ID or a title to `resolve_session_id`; an ID prefix
  answers `no_matching_session`.
- A full-state checkpoint of a saved session written by this version cannot be
  restored by an earlier library, which answers `CHECKPOINT_INCOMPATIBLE`. To go
  back, open the saved conversation with `saved_session_id`. Open it the same way
  when `initialize` returns `CHECKPOINT_SUPERSEDED`.
- `SESSION_HANDOFF_IN_PROGRESS` (37) means another application is taking the
  session over. Treat it like a session in use.
- Do not select `CodeMap` or `FindSymbol` for a Session with a sandboxed shell.
- Leave `preview` off, or `TaskCreate`, `TaskUpdate`, `TaskStop` and `Monitor`
  out, for now: on Windows a Session with every preview bit on that offers one of
  them beside `Agent` crashes when a sub-agent ends. Before, only `Monitor` did.
  Upstream has the same problem.
- A manual `compact` can return `STATUS_OK` with `COMPACT_ABORTED` and a
  diagnostic; show and release it.
- Compare a permission `target` with your own path only after resolving yours.
- Python: a background sub-agent's Host tool handler runs on a thread of its own,
  so do not rely on thread-local state set by another callback.

## 0.23.0-fork.1 — 2026-12-22

### Added

- ABI revision 36: a background sub-agent (`Task` or `Agent` with
  `run_in_background`) can call the Session's Host tools, and so can one that
  a model-invoked or forked Skill starts. The Session's callback flag
  `CALLBACK_FLAG_BACKGROUND_HOST_TOOLS` (4; `CALLBACK_FLAGS_ALL` is now 7)
  turns this on. The callback may run after the Run that started the job has
  returned; it carries that Run's `run_id` and the job's id in the new
  `RunContextV1.job_id`. A call that needs approval is denied without asking
  the Host. The job ends `failed` when a Host tool returns `HOST_FATAL`, and
  the Session is poisoned. Destroying the Session or calling `stop_all` from
  such a callback returns `BUSY` (upstream #1642).
- A `destroy` or `stop_all` admitted while a background job is starting or
  running calls `on_event` with
  `{"background_host_calls_closing":{"reason":"destroy"}}` (or
  `"stop_background"`) on the calling thread, after it aborts the background
  jobs and before it waits for their threads (upstream #1642).
- Python: the `Session` takes `background_host_tools`, default `True`, and
  `metacodes.current_tool_context()` returns the `ToolContext` of the handler
  running on the thread. `ToolContext` has a new `job_id`, `None` on the
  Run's own path.
- Node: the Session option `backgroundHostTools` defaults to `true`, and a
  handler's context has a new `jobId`, `null` on the Run's own path. Aborting
  a Run leaves a background sub-agent's Host calls pending, and
  `abortOnTimeout` fails only the background call that timed out. `close`,
  `closeAsync`, `stopBackgroundWork` and `stopBackgroundWorkAsync` answer the
  background calls still waiting for a handler and abort their `signal`.
- A Run whose route leaves out some of the `set_run_policy`
  `request_overrides` delivers one `request_overrides_unsent` event before its
  first provider request: `{"fields":[...],"protocol":"...","message":"..."}`.
  `fields` names which of `temperature`, `top_p`, `prompt_cache_key`,
  `parallel_tool_calls` and `response_format` the requests go without. A
  Session reports a set again only after it changed. Before, these overrides
  were left out without a word (upstream #1686).
- A permission request for an MCP tool carries the server's name in
  `tool.server`, and one for a command that writes a stored password to a file
  or exports a keychain carries `"reason":"credential_to_file"`
  (upstream #1659).

### Changed

- A `TaskBatch` sub-agent and a foreground `Task` sub-agent can call host
  Tools; before, such a call failed as `unknown_tool` under every mode. They
  decide as the Run does: under `auto` (code 3) and `bypass_permissions` (code
  5, the SDKs' `full_access`) a host or MCP Tool call runs, and a call that
  needs approval is asked of the Host by a single foreground sub-agent and
  denied in a `TaskBatch` sub-agent or a foreground sub-agent running in
  parallel with other calls. A teammate cannot call a host Tool: the call
  fails as `unknown_tool` (upstream #1626).
- Sub-agents (`Task`, `Agent`, `TaskBatch`, in the foreground and in the
  background) use the `web_search` backend `set_route` gives a Session. On any
  route they offer `WebSearch` and search at the backend with its key, or with
  the route's credential when it has none. A backend without `model` searches
  with the sub-agent's `model` override when it has one, otherwise with the
  Session's model. Before, a sub-agent on an OpenAI, Gemini or Bedrock route
  had no `WebSearch`, and one on an Anthropic route searched on the route
  itself (upstream #1641).
- Session create, restore, `initialize` and `set_route` refuse a `base_url`
  whose path ends in another protocol's endpoint than the selected provider
  and protocol use, for example an OpenAI Responses Session with
  `…/v1/chat/completions`. Create, restore and `initialize` return
  `INVALID_ARGUMENT` with a diagnostic naming both protocols and create no
  Session; `set_route` returns `INVALID_ARGUMENT` with
  `{"error":"invalid_base_url","base_url":…,"problem":"protocol_mismatch"}`
  and the Session keeps its route. Before, the request went out as given. A
  `base_url` without an endpoint path is used as before (upstream #1682).
- The Zig SDK's `PermissionMode.parseName` accepts `full_access` and
  `full-access`, as the kernel and the Python, Node and Rust SDKs do
  (upstream #1644).

### Removed

- The Windows bundle, and with it the Windows npm platform package, no longer
  carries `bin/metacodes-fs-helper.exe`; nothing on Windows ever ran it
  (upstream #1637).

### Fixed

- A Metask Session whose route still names Messages for a model the gateway
  now serves only on Chat Completions, for example one bound from a kept
  model list older than the gateway, no longer fails on it. When a model
  request of a Run on the sign-in gateway's Messages route is refused with
  `unsupported_endpoint`, AgentCore lists the gateway's models once. If the
  current list offers the model on Chat Completions and not on Messages, the
  same request is sent once more to `<gateway>/v1/chat/completions` and the
  rest of the Run goes there; after the Run the Session's route is that Chat
  Completions route, with the Session's search backend (`web_search`) kept,
  even when the retry there failed. A `notification` event says the Session
  now sends the model to Chat Completions, and when the Session offered
  `WebSearch` through Messages and has no search backend, it adds that
  `WebSearch` is not available there and that a search backend brings it
  back. A list the gateway does not give, a list that still offers the model
  on Messages, or a refused retry ends the Run with the refusal, as before; a
  Run retries at most once. A credential that is not the stored sign-in
  token, a sub-agent's model and every other route are never moved. Known
  gaps, which upstream plans to handle in 0.23.1: the retry on Chat
  Completions does not ask the request gate; a Run can in rare cases be
  reported `aborted`; a search backend on the gateway's origin without its
  own `model` fails after the move; a refused move is tried again on every
  Run; and a Skill's Run and compaction requests are not moved
  (upstream #1571).
- `session_control->set_route` without `dialect` on a Metask route (the
  stored sign-in's gateway, the Metask key gateway, or a route with a stored
  Metask catalog) now binds the `metask` dialect as `create` does, instead of
  clearing it. The Node, Python and Zig SDKs' `webSearch` / `web_search`
  option no longer drops the Session's Metask dialect and catalog, so
  requests keep the catalog's `max_tokens` and the chosen effort. A `dialect`
  the Host names is used as given, and `"dialect":{}` clears it
  (upstream #1621).
- With the `teamwork` preview, a teamwork seat or auditor check that started
  while a Host Run was going no longer keeps that Run's permission decider and
  uses it after the Run has freed it; seats and the auditor now decide through
  the Session's own decider. The auditor now uses the permission mode the
  Session had at `prepare`: a mode the Host sets after `prepare`, such as
  `bypass_permissions`, no longer applies to the auditor's calls
  (upstream #1623).
- A foreground sub-agent, a speculative prefetch or an internal tool check no
  longer leaves a permission receipt in the parent Run. Before, a sub-agent
  that reused a parent `tool_call_id`, a forked Skill that started a `Task`,
  or an aborted stream could poison the Session with `STATUS_INTERNAL_ERROR`
  (upstream #1598).
- `session_abort` while a model request is still resolving DNS or connecting
  ends the Run promptly with `STOP_ABORTED` on every provider route, without
  waiting for the OS resolver, retrying or poisoning the Session
  (upstream #1285).
- A tool call whose `tool_call_id` is empty or longer than 1024 bytes is
  refused before any permission check. The model receives a recoverable
  `invalid_args` error and the Run continues; before, the Session could be
  poisoned (upstream #1585).
- Permission path rules (`Read(...)`, `Edit(...)`, `Write(...)`) and the
  `acceptEdits` working-directory boundary follow symbolic links and Windows
  junctions by physical path, and fail closed on a dangling link or a path
  that cannot be resolved (upstream #1567).
- A PreToolUse hook that gives no complete verdict blocks the tool call: it
  times out, its shell cannot be started, its output passes 4 KB, or the Run
  is stopped while it runs. Before, the call went ahead. A `notification`
  event names the hook and the cause, and a hook's time limit starts when its
  command starts (upstream #1676).
- A Bash or Monitor call that reads a stored password no longer asks in full
  access, and its output is hidden from the Host, the transcript and the
  tool-result artifacts in every permission mode. A call that writes a stored
  password to a file or exports a keychain asks in every mode, full access
  included, and cannot be made "always allow" (upstream #1659).
- With the `teamwork` preview, seats and the completion auditor check path
  rules and file grants against each seat's own worktree, never inherit the
  lead Session's additional directories and never prompt the Host
  (upstream #1622).
- `set_run_policy` reports a sub-agent registry failure instead of swallowing
  it, and then changes neither the Session policy nor the registry. A call
  that changes `request_overrides` after `jobs->stop_all` returns
  `STATUS_INVALID_STATE` (upstream #1570).
- `auth.begin_login` with `method: "stored_session"` returns `STATUS_OK` at
  once and fetches the gateway's model list on a library thread when none is
  cached, instead of refusing with `STATUS_INVALID_STATE`. Wait with
  `poll_login`, cancel with `cancel_login` (upstream #1620, #1624).
- `set_route` zeroes the memory its JSON was parsed into, so copies of the
  route's and search backend's keys are not left in freed memory, and a
  replaced route no longer leaves dangling auth header names
  (upstream #1588, #1589).
- `transcript->list_sessions` and `resolve_session_id` title a session with
  the first text the user typed instead of the rendered context blocks or a
  Skill's invocation record (upstream #1690).
- Bash `file_changes` no longer reports `lost: true` in development builds
  when `PATH` has no `rg` or `RG_BIN` is a relative path (upstream #1592).

### Migration

- ABI revision 36. `metask_agentcore_run_context_v1` stays 56 bytes, but its
  last 16 bytes were `reserved[2]` and are now the `job_id` `bytes_view`.
  Rebuild against the revision-36 header, bindings and SDK; a revision-35
  library is refused at discovery.
- Without `CALLBACK_FLAG_BACKGROUND_HOST_TOOLS` a background sub-agent is no
  longer offered the Host tools. A Zig, C or Rust Host that wants them sets
  the flag in `SessionCallbacksV1.flags`. Python and Node set it by default;
  opt out with `background_host_tools=False` or `backgroundHostTools: false`.
- A Host tool that checks `RunContextV1` for identity accepts a non-empty
  `job_id`, a background sub-agent's call; an empty one is the Run's own path.
- A Host whose callback thread blocks until `destroy` or `stop_all` returns
  answers its pending background Host calls on
  `background_host_calls_closing`. The Python and Node SDKs need no change.
- Windows Hosts stop deploying `bin/metacodes-fs-helper.exe`.
- A Host that passes a full endpoint in `base_url` makes it agree with the
  protocol it selects, or passes one without an endpoint path. A `set_route`
  refusal with `"problem":"protocol_mismatch"` is a route to correct, not a
  malformed URL.
- A Host that shows the request overrides it set shows
  `request_overrides_unsent.message`, so its user knows the route does not
  carry them.
- A Host that shows permission requests shows `reason` when present and offers
  no "always allow" for `credential_to_file`; it names an MCP tool
  `mcp__<server>__<name>` from `tool.server` and `tool.name`.
- The result of a command that reads a stored password is a note saying the
  output is hidden, not the output.
- The upstream #1571 move does not go through `set_route`, so nothing reports
  it to the Host except the `notification` event, and a Host's own copy of the
  route still names Messages. A Host that calls `set_route` with that copy
  moves the Session back to Messages, and the next refusal moves it again.
  After the notification, read the route or `list_offers` again, or do not
  set the old route back.
- `session_control->set_route` without `dialect` on a Metask route now binds
  the `metask` dialect instead of clearing it (upstream #1621). A Host that
  called it without `dialect` to drop the dialect passes `"dialect":{}`
  instead.

## 0.22.0-fork.2 — 2026-12-18

### Added

- Zig 0.16 applications can depend directly on the installed
  `@zogien/agent-sdk` npm package and call `link(exe, dep)`; see its
  [Zig section](scripts/npm/main/README.md#zig). The build selects the
  prebuilt library for the application's target and checks the package
  version and ABI revision, then runs the same glibc, macOS and SHA-256
  checks as `bindings/zig`.
- With `defer_mcp_tools`, a compaction opens a new tool window: the deferred
  tools that `ToolSearch` returned or `CallTool` called before it are in the
  request's tools from the first request after it, within the 27,500-token
  budget, and the tool list stays fixed until the next compaction
  (upstream #1463).
- With the `EXECUTE_CODE` preview, an `ExecuteCode` script can call a deferred
  MCP tool whose schema `ToolSearch` returned by its own name,
  `await tools["mcp__<server>__<tool>"](args)`, as well as through
  `tools.CallTool`. The call goes through the same admission, hooks and
  permissions as a model call of that tool, the tool stays out of the
  request's tools, and `ToolSearch`'s result names this form when the request
  offers `ExecuteCode` (upstream #1457).
- `auth.begin_login` takes `"method": "stored_session"` for Metask: it lists
  the models the stored sign-in kept on this machine, with no OAuth and no
  request. On such a login, `auth.complete_login` takes
  `{"action": "choose", "model", "effort"}`: it writes only `selected_model`
  and `reasoning_effort` to `auth.json` (a temporary file, then a rename),
  keeps every other field and sends nothing. Node and Python do not bind the
  auth table yet (upstream #1543).
- `session_control->set_route` takes an optional `web_search` object
  `{"base_url", "model", "api_key", "auth_scheme"}`: the Anthropic Messages
  endpoint the `WebSearch` tool sends its search request to. With it a Session
  on OpenAI Chat Completions, Responses, Gemini or Bedrock offers `WebSearch`
  too, and every search goes to the backend; without it only an Anthropic
  route offers `WebSearch`. On the route's origin `model` and `api_key` may be
  left out and follow the Session's model and credential, also after
  `set_model` and `update_credential`; on another origin both are required
  (`web_search_model_required`, `web_search_credential_required`). The result
  and `describe` report it as `{"base_url", "model", "auth_scheme",
  "credential": "own" | "route"}` without the key. It is not checkpointed, and
  a `set_route` without it clears it. Node takes `webSearch: { baseUrl,
  model, apiKey, authScheme }` and Python
  `web_search=metacodes.WebSearchBackend(...)` when a Session is created (Node
  also on restore) and pass it with `set_route` right after. Sub-agents do not
  use the backend yet (upstream #1551).
- `session_control->describe` reports `artifacts`: `{"root", "earlier_root"}`,
  the directories holding the Session's `tool-results/sha256/` blobs. `root`
  is null without an artifact store; `earlier_root` is a saved Session's
  read-only fallback, else null (#66).

### Changed

- The Zig package in the SDK bundle (`bindings/zig`) stops the build when
  `-Dtarget` asks for an older glibc or macOS than `target.zig_target` in
  `manifest.json` records, or when the static library or an imported Zig
  source does not match its SHA-256 there. It used to link without these
  checks.
- `defer_mcp_tools` decides residency by size: the selected MCP tools stay in
  the request when their serialized schemas come to at most 27,500 estimated
  tokens, and are all deferred otherwise. It used to be at most 30 tools,
  whatever their size (upstream #1457).
- Permission mode `auto` (`PERMISSION_AUTO`, code 3; `'auto'` in Node and
  Python) runs `Write`, `Edit`, `Bash` and Host, process and MCP Tools without
  a prompt. It used to ask for them as `default` does, allowing only reads and
  read-only Bash. Deny and ask rules, protected paths and the credential-store
  guard still decide first, and a settings file's `disableAutoMode` does not
  apply to an ABI Session (upstream #1516).
- A new Metask sign-in (none stored before it) completed with a null `model`
  also drops `api_key`, `oauth`, `selected_model` and `reasoning_effort` from
  `auth.json` and forgets a stored `/model` default; a re-sign-in keeps the
  chosen model. `auth.complete_login` refuses a sign-in whose `auth.json`
  cannot be read, is a dangling link or is not a regular file with step
  `auth_file_read` before storing anything, and a Metask `auth.logout` refuses
  such an `auth.json` with `STATUS_CORE_ERROR` before revoking or removing
  anything (upstream #1543).
- The `chatgpt-codex` provider's model list is generated from `openai/codex`
  (`219674a3`): `gpt-6.3-astra` (272K-token window) is listed first, and
  `gpt-6.1-terra` comes before `gpt-6.1-sol` (upstream #1505).
- A Metask sign-in's model list (`auth.complete_login`, and `begin_login`
  `stored_session`) keeps the models the gateway serves only on Chat
  Completions, which it used to drop, and still leaves out models served on
  neither wire. `models->list_offers` for `metask` without `refresh` answers a
  cold process with the list kept on this machine for the signed-in gateway:
  a model served only on Chat Completions is offered as `openai_chat` at
  `<gateway>/v1/chat/completions`, and a model listed on both wires resolves
  to its Messages offer instead of an ambiguity error (upstream #1559).
- Node starts a Run natively on the next microtask. An `abort()` in the same
  synchronous code as `run()` or `stream()` ends it `aborted` before AgentCore
  sees it: no events, `turns` 0, `transcriptOutcome` `none`, and the abort
  resolves `{ status: 'cancelled' }`. `close()` and `closeAsync()` refuse
  while such a Run waits to start. A Python stream starts its Run when
  iteration begins: `stream.abort()` before that ends it `aborted` without
  starting the Run, and a stream that is never iterated never runs (upstream
  #1553).

### Fixed

- Node `exportCheckpoint` and `restoreSession` read and install tool-result
  blobs in the directories `describe` reports. When `settings.stateDir` or
  `METACODES_HOME` chose the state root, or the Session saved its transcript,
  export listed every artifact in `missingArtifacts`, and restore put the
  blobs where `ReadArtifact` does not look (#66).
- After a provider refuses an image, a Run whose replaced images were all tool
  results sends the request again once and continues; a Run whose input image
  (`RUN_INPUT_PART_IMAGE`) was replaced ends with `STOP_API_ERROR` and the
  `model_error` message `The provider rejected an image (<provider message>).
  It has been removed from this session; send your message again to
  continue.` The replacement text quotes the provider's message (at most about
  200 bytes), and images an earlier accepted request carried stay. Checkpoints
  keep which images were delivered (compatibility marker 11,
  `ext_flag_delivered_images`), and the Run's durable budget reserves them, so
  a restored Session never replaces an image the provider already accepted
  (upstream #1459).
- Before rolling back or finishing a Metask sign-in, `auth.complete_login`
  compares the stored session and `auth.json` by file identity (volume and
  file ID on Windows, device and inode on POSIX) as well as bytes and
  timestamps, so a file another writer replaced with the same content is not
  overwritten (upstream #1540).
- Node `session.exportCheckpoint()` reads checkpoint message trailers, so it
  no longer fails with `Invalid checkpoint field length` on a Session with a
  delivered image or with fields kept from an imported saved session.
- A permission prompt names its call by the tool call id the admission
  checked, instead of searching the latest assistant message for a call with
  the same name and arguments. Two identical calls in one turn, a call whose
  arguments a `PreToolUse` hook rewrote and a call made from `ExecuteCode` no
  longer end the Run with `CALLBACK_FAILED` or `INTERNAL_ERROR` and poison the
  Session; a prompt whose call still cannot be named denies only that call, as
  its tool result (upstream #1548).
- A `Task`, `Agent` or `TaskBatch` sub-agent's permission decision no longer
  leaves a receipt in the parent Session that made the parent's next policy
  decision outside the permission chain (an unknown tool, a `PreToolUse`
  block) record `INTERNAL_ERROR` and poison the Session. Background and batch
  sub-agents decide against the Run's detached snapshot, and a permission
  prompt from a foreground sub-agent off the Run's thread denies that call
  (upstream #1557).
- Every sub-agent provider is built from one route: a background sub-agent
  sends the `max_tokens` and context window from the provider's model listing
  instead of the built-in 32,000 (upstream #1556), and foreground and
  background sub-agents send the Session's request overrides from
  `set_run_policy`, with the agent definition's own overrides on top (upstream
  #1555).
- `WebSearch` asks the Run's request gate before its first attempt and before
  each connection retry, with that request's own bound. A refused attempt is
  not sent: the tool returns an error result naming the request gate and the
  Run goes on (upstream #1579).
- Python `stream.abort()` stops only the Run that stream started and does
  nothing once that Run has ended or when the Session refused to start it. It
  used to abort whatever Run the Session had active (upstream #1552).
- A Python abort made before AgentCore admitted the Run is no longer dropped
  as `STALE_RUN`: the Run ends `aborted` without calling AgentCore, or the
  abort is sent again at the Run's first event, before any provider request.
  Repeated aborts reach AgentCore once (upstream #1553).

### Security

- Protected paths can no longer be written by spelling them differently. In
  every mode a `Write`, `Edit` or `NotebookEdit` of `.ENV`, `.git\config`,
  `.GIT/config`, `sub\.git\HEAD`, `.SSH\id_rsa`, `.env.`, `.env `,
  `.env::$DATA` or `C:.env` asks, as `.env` and `.git/config` do;
  `.docker/config.json` and `.kube/config` are protected; a write through a
  symbolic link, a junction or a Windows short name into a protected directory
  asks, and so does a write whose physical path cannot be worked out. The
  check reads the path the tool opens (`NotebookEdit`'s `notebook_path`), so a
  decoy argument or leading whitespace no longer changes the verdict. Deny and
  ask path rules match both separators and any ASCII case on every platform;
  allow rules still compare exactly outside Windows. A rule's directory anchor
  must end at a segment boundary, and `//C:/...` rules match on Windows
  (upstream #1558).

### Migration

- A Host that offers `auto` and relied on its prompts for writes, Bash, or
  Host and MCP Tools offers `default` instead, which keeps every prompt, or
  passes ask rules for the calls it wants to approve. `acceptEdits` keeps them
  too, except for `Write` and `Edit` inside the Workspace root.
- A checkpoint that holds a delivered image is written with the delivered
  images flag. 0.22.0-fork.1 rejects it with `STATUS_CHECKPOINT_CORRUPT` and
  0.21.1-fork.2 and older with `STATUS_CHECKPOINT_INCOMPATIBLE`; restore it
  with this version or later.
- A native Host that completes a new Metask sign-in with a null `model` and
  wants a model chosen picks it afterwards with `begin_login`
  `stored_session` and `complete_login` `choose`: the earlier
  `selected_model` and stored `/model` default no longer survive it.
- A Python Host that starts a `stream()` and does not iterate it iterates it
  or calls `run()` instead: until iteration begins, `session.abort()` does
  nothing to the stream and `session.submit()` raises.

## 0.22.0-fork.1 — 2026-12-14

### Added

- With the teamwork preview and extended observations on, a Session delivers
  `teamwork_snapshot` and `teamwork_event` through the event callback. Idle
  polling delivers a starting board even when the interview was skipped. The
  header names the tags `METASK_AGENTCORE_EVENT_TAG_TEAMWORK_SNAPSHOT` and
  `METASK_AGENTCORE_EVENT_TAG_TEAMWORK_EVENT`; Node and Python defer them with
  the teamwork calls (upstream #1430).
- ABI revision 35: the Teamwork table (48 bytes) gains `abort_interview` at
  offset 40, which cancels a Session's active interview by proposal ID. The
  `jobs.list` snapshot gains a `teamwork` object with the pending proposal ID
  and the liveness of each teamwork worker the Session started. Node adds
  `session.abortTeamworkInterview(runId)` and `session.listJobs()`, Python
  `Session.abort_teamwork_interview(run_id)` and `Session.list_jobs()`
  (upstream #1454).
- `metacodes-kgd` is the TinyKG service a Host names in
  `RuntimeSettingsV1.kg_service_executable` (Node `kgServiceExecutable`,
  Python `kg_service_executable`). It takes the CLI's `kgd` and `kg install`
  arguments and finds `tinykg` and `tinykgd` in the `vendor/tinykg` beside
  its `bin`. Every SDK bundle and npm platform package carries it with the
  TinyKG binaries, native ARM64 ones on `aarch64-windows`. Pass Node
  `resolve().kgServiceExecutable` or Python
  `metacodes.kg_service_executable()` as `kg_service_executable` to let
  Sessions use `KgRemember`, `KgRecall` and `KgContext`, which Node and
  Python now accept in `tools` (#54, #56, #57).

### Changed

- Requests to the Metask gateway use one reasoning dialect for every model:
  the gateway translates all seven effort levels, `minimal` included, instead
  of the client picking a dialect by model name. Other providers still send no
  reasoning fields for `minimal` (upstream #1434, #1436).
- `session_run_input` and `session_append_input` check the leading bytes of
  every `RUN_INPUT_PART_IMAGE` part. A part that is not a PNG, JPEG, GIF or
  WebP image, or not the format its `media_type` names, fails with
  `STATUS_INVALID_ARGUMENT` and a diagnostic naming the part. `Read` checks an
  image file the same way: a supported image under another extension is sent
  with its real media type, and any other file is refused with
  `ImageContentMismatch` (upstream #1452).
- The Node addon ships without debug information: it is about 3.4 MB smaller
  in the Linux platform packages and 0.1 MB smaller on macOS and Windows (#55).

### Fixed

- A Session with no `RuntimeSettingsV1.state_dir` keeps its per-Session files
  (tool-output artifacts, run journal, team, agents, memdir, user `AGENTS.md`)
  under `METACODES_HOME` when the process resolved its root from that
  variable, instead of under `<workspace_home>/.metacodes`. A `METACODES_HOME`
  the process cannot resolve (a relative path or a Windows verbatim path) makes
  session creation and restore fail with `STATUS_INVALID_STATE` naming the
  variable, instead of falling back silently (upstream #1415).
- When the provider rejects a request with HTTP 400 and a message about an
  image, the Run still ends with `STOP_API_ERROR`, and the images in the
  active history that no accepted request had carried are replaced with a
  short text notice, so a later text-only Run in the same Session no longer
  fails on the same image (upstream #1453).
- A Session in an embedding Host provisions a fresh state root's TinyKG
  service: provisioning and repinning look for `tinykg` and `tinykgd` beside
  `kg_service_executable`, not beside the Host's own executable (#54).
- Python wheels keep `metacodes-fs-helper` executable (#57).

### Migration

- A Host that sets `METACODES_HOME` and no `state_dir` finds its per-Session
  files under `METACODES_HOME`; files written earlier under
  `<workspace_home>/.metacodes` are not read. To keep the old location, set
  `state_dir` to `<workspace_home>/.metacodes`.
- A Host whose `METACODES_HOME` is relative or a Windows verbatim path, and
  that sets no `state_dir`, must make the variable an absolute, plain path or
  set `state_dir`.
- Rebuild hosts and bindings for ABI v1 revision 35. Job listing decoders
  must accept the new `teamwork` object. Wait for an interview to return
  before destroying its Session.
- A Host that sends `RUN_INPUT_PART_IMAGE` parts must send the image's own
  bytes with the matching `media_type`.

## 0.21.1-fork.2 — 2026-12-11

### Added

- ABI revision 34: `RuntimeSettingsV1.sessions_dir` (offset 120) keeps saved
  sessions, with their locks, journals and tool-result artifacts, apart from
  the state root. Empty resolves `METACODES_SESSIONS_DIR`, then the state
  root. Node takes `settings.sessionsDir` or `new Runtime({ sessionsDir })`,
  Python `settings["sessions_dir"]` or `Runtime(sessions_dir=...)`
  (upstream #1404).
- ABI revision 33: saved sessions follow a cross-version contract
  ([doc/SAVED_SESSION_CONTRACT.md](doc/SAVED_SESSION_CONTRACT.md)).
  `meta.json` records `format_version`, `writer_product` and
  `kernel_version`, and `list_sessions` and `resolve_session_id` return them.
  `RuntimeSettingsV1.writer_product` (offset 104, at most 128 bytes) names the
  writer; Node takes `settings.writerProduct`, Python
  `settings["writer_product"]`. Unknown fields, origins and block types are
  kept verbatim. A session with a newer `format_version` can still be listed,
  read and exported, but opening it for writing or importing it is
  `TRANSCRIPT_FORMAT_UNSUPPORTED` (36), or transcript error
  `unsupported_format` (8) (upstream #1381).
- ABI revision 32: `SessionRestoreConfigV1.run_control_flags` (offset 32)
  chooses a restored Session's run controls, under the rules of
  `SessionCreateConfigV1`. Node and Python restore with the defaults
  (upstream #1240).
- ABI revision 32: the extension-profile Session table appends
  `abort_shell` (offset 80), which stops a `run_shell` that carries an
  `operation_id`; its result then answers `"interrupted":true`. Node
  `session.abortShell(operationId)`, Python `session.abort_shell(operation_id)`
  (upstream #1243).
- ABI revision 32: `models->list_offers` takes `metask` to read a Metask
  session's or key's model list, and every offer carries `start_candidate`
  (upstream #1276).
- A saved session is held by one writer at a time across processes
  (`session.lock`). Opening it for writing elsewhere answers
  `LOGICAL_SESSION_CONFLICT` naming the holder; read-only listing, reading and
  export are unaffected (upstream #1344).

### Changed

- AgentCore now carries upstream main `5c571c08`, after AgentCore 0.21.1.
- `ModelCapabilityV1.profile` and `ModelProfileV1` are now upstream revision
  32. The layout, the zero meaning and the precedence over `models.toml` are
  those of this fork's extension, so a Host that already sets `profile` keeps
  its code (upstream #1300).
- A recording restore no longer replaces a saved `transcript.jsonl` with an
  older checkpoint's conversation: it is refused with
  `CHECKPOINT_SUPERSEDED` (35) and writes nothing (upstream #1240).
- The bundled `rg` is ripgrep 16.0.0. The `aarch64-windows` bundle carries
  ripgrep's native ARM64 `rg.exe`, which needs no Visual C++ Redistributable,
  instead of the x86_64 one under emulation (upstream #1376).
- Windows code-page decoding of Bash output is upstream's: `BashOutput` and
  the auto-background snapshot decode too, and a fully inline channel again
  carries `<channel>_recoverable` (upstream #1338).
- `ReadArtifact` and `Grep` tell an unreadable, untrusted or damaged artifact
  store from a missing artifact, with upstream's wording. A missing ID no
  longer carries this fork's longer explanation (upstream #1349).
- Context-window handling is upstream's. Automatic compaction runs at the
  latest when a request reaches the local blocking limit, and a Run stops
  only when compaction cannot bring the request under it. A
  `context_window` model error no longer carries a `context_window` object;
  Node's `ModelError` and Python's `ModelError.context_window` drop it.
  `Input exceeds the context limit (N tokens)` is learned as N less the
  request's output limit, and a learned limit no longer follows a later
  Session's output limit (upstream #1295, #1296).

### Fixed

- An MCP call that fails in a way the Run cannot recover from
  (`instance_unavailable`, `indeterminate`, `auth_error`, `child_exit`) reaches
  the model as `recoverable: false` and counts toward the environment-fault
  stop: the third one ends the Run with `tool_loop` (upstream #1347).
- On Linux and macOS a short-lived child run through the capture path (hooks,
  plugin processes, sandbox probes) no longer waits about 100 ms after it
  exits, and a spooled Grep, Glob or WebFetch command is collected as soon as
  it exits (upstream #1374, #1388).
- A model or key listing, OAuth refresh or `/v1/models` page ends at its
  deadline on macOS and Windows when name resolution hangs (upstream #1367).

### Migration

- The library is ABI revision 34; 0.21.1-fork.1 was revision 31. A Host built
  against the 0.21.1-fork.1 header is rejected at discovery. Rebuild against
  the new header, SDK and library together.
- `RuntimeSettingsV1` grows from 120 to 136 bytes: `writer_product` replaces
  the reserved words at offset 104 and `sessions_dir` is appended at 120. Set
  `struct_size` to `sizeof(metask_agentcore_runtime_settings_v1)`; zero-filled
  fields keep today's behavior.
- `SessionRestoreConfigV1` replaces `reserved[0]` with `run_control_flags`
  (u32, offset 32) and `reserved1` (u32, offset 36); `reserved` is three words
  at offset 40. A Host that zero-fills it keeps today's run controls.
- The extension-profile Session table is 88 bytes with `abort_shell` at
  offset 80; discovery argument 1 still returns 72 bytes. Check each optional
  slot against its own end offset and treat a null slot as unavailable.
- Handle `CHECKPOINT_SUPERSEDED` (35) from a recording restore (open the saved
  session instead, or restore without recording) and
  `TRANSCRIPT_FORMAT_UNSUPPORTED` (36) when opening or importing a session a
  newer kernel wrote. A recording restore can also answer `BUSY` or
  `LOGICAL_SESSION_CONFLICT` while another process holds the session.
- A connector that answers `MCP_EXCHANGE_AUTH_ERROR`, `CHILD_EXIT`,
  `INDETERMINATE` or `FATAL` for a condition that clears by itself now ends
  the Run after the third answer. Answer `MCP_EXCHANGE_TIMEOUT`,
  `NETWORK_ERROR` or `SERVER_ERROR` for a transient failure.
- A Host that starts with no chosen model binds the first offer whose
  `start_candidate` is true, and reads a missing field as true.
- A Host that read `model_error.context_window` reads `category` instead,
  and takes the pressure figures (`current_tokens`, `auto_compact_threshold`,
  `blocking_limit`) from the `context_warning` event, sent with
  `CALLBACK_FLAG_EXTENDED_EVENTS` (Node `extendedEvents`, Python
  `extended_events`). A context limit learned by an earlier version stays
  until a later rejection replaces it; deleting
  `<state root>/context_caps.json` clears it.

## 0.21.1-fork.1 — 2026-12-09

### Added

- The negotiated Session Control table (`METASK_AGENTCORE_ABI_V1_EXTENSIONS`)
  appends `export_increment` at offset 168. After a first full export it
  writes only the messages added since the previous save and returns the
  digest to pass next time; restore streams the result through the existing
  restore API (upstream #1324). Node and Python do not bind it yet.

### Changed

- AgentCore now carries upstream main `3aeb75e0`, after AgentCore 0.21.1.

### Fixed

- When the images in a request exceed its image budget, delivered images in
  user messages are cleared oldest first like delivered tool-result images,
  replaced with a placeholder, and no longer count toward durable usage
  (upstream #1336).
- A Host path in the Windows verbatim form (`\\?\C:\work`,
  `\\?\UNC\srv\share\work`) is used and reported under its plain spelling. A
  verbatim path with no plain spelling is refused with `INVALID_ARGUMENT`
  naming the field (upstream #1273).

### Migration

- The negotiated Session Control table grows from 168 to 176 bytes at the
  same ABI revision 31. A native host built with the 0.21.0-fork.1 header
  that requests `METASK_AGENTCORE_ABI_V1_EXTENSIONS` rejects the new library
  at discovery; rebuild it against the new header. The 144-byte default table
  is unchanged.

## 0.21.0-fork.1 — 2026-12-09

### Added

- Node and Python UI callbacks can return `UI_UNRENDERABLE` (4) when the
  connected frontend cannot display a question or permission prompt. The model
  learns that the user never saw it. Permission provenance records
  `unavailable`, and the session can continue.

### Changed

- AgentCore now carries upstream AgentCore 0.21.0 (`68fb9985`). ABI revision
  31 is unchanged; the header adds only `METASK_AGENTCORE_UI_UNRENDERABLE`.
- `transcript->delete_session` takes the saved session's Run lease and refuses
  with `LOGICAL_SESSION_CONFLICT` (`session_open`) while another Runtime or
  process is running it, removing nothing. It moves the session directory
  aside before removing it (upstream #1232).

### Fixed

- A Host model profile's `max_input_tokens` again takes precedence over
  `<state root>/models.toml`. A Runtime writes that file from a bundled
  window table when it is missing, and the table matches model names by
  substring. Since 0.20.0-fork.1, a model whose name contained one of its
  keys, such as `qwen`, `deepseek`, `gpt-5` or `sonnet`, got the table's
  window instead of the declared one, in `describe`, the compaction
  thresholds and the inline tool budget.
- Sessions using the stored Metask sign-in token on its gateway renew it
  within two minutes of expiry before model requests, including requests from
  subagents and tools. A pre-stream 401 reporting an expired or invalid token
  triggers one refresh and retry. Both initial and updated routes use the
  renewed credentials and save them to the sign-in store.
- Anthropic streams whose `data:` lines have no space after the colon are
  read instead of ending the Run as `StreamIncomplete` (upstream #1218).
- `teamwork_session.prepare` keeps its own copy of the request text, so a Host
  may release its input buffer when `prepare` returns (upstream #1228).
- After `set_model` or `set_route` moves to a smaller window, the pending
  compaction with the previous model survives a Run whose compaction was
  aborted, refused or failed (upstream #1234).
- A configured MCP server that announces new tools and never lists them no
  longer blocks every Run, and a server that changes its tools at every Run no
  longer keeps old connections alive (upstream #1233, #1236).
- On Windows, a linked worktree binds the main checkout's Skill catalog
  whatever the spelling of the drive letter or path (upstream #1235).
- A child process stopped with TERM gets its whole grace period before KILL
  (upstream #1029).
- Windows ARM64 SDK libraries, helpers and the Node addon are linked with
  per-variable data sections. Zig 0.16's COFF linker otherwise resolves some
  thread-local references 32 KiB past thread-local storage, and the
  saved-session tests crashed with an access violation on a Windows ARM64
  machine.

## 0.20.0-fork.1 — 2026-12-06

### Added

- Hosts can select Amazon Bedrock. Node and Python accept the `bedrock`
  provider and read its key from `AWS_BEARER_TOKEN_BEDROCK`. OpenAI routes
  can offer WebSearch through a Messages channel on the same origin.
- Session run policy accepts `request_overrides`, including sampling, output
  limits and response format. A route change can specify `auth_scheme` and
  `dialect`. Metask login completion supports staged store, finish and rollback.
- Hosts can choose a fresh session ID, initialize a session with a goal,
  append idle input, continue history and poll events. The extended control
  table can also export full state and roll history back before a retry.
- A constrained run can limit tools and consult a host callback at the
  provider request boundary. Background children retain the callback.
  Node provides asynchronous stop and close for draining this work.
- Configured MCP servers can be connected at runtime. Sessions can offer
  `ListMcpResourcesTool` and `ReadMcpResourceTool` for selected servers.
  Hosts can list model tasks and stop background work. Job descriptions
  include the current tool and its input.
- Node and Python expose the new session ID, initial goal, run policy,
  constraints, event/input controls, configured MCP and task operations.
  Full-state export, rollback for retry, initialization from restored state,
  run-control flags, route, reasoning effort and additional-directory setters
  remain available through the native ABI. Auth completion actions and the
  native job descriptions also require a lower-level binding.

- The run policy adds `host_command`, the command name the user runs the
  Host by. Given, the Session's main system prompt carries the CLI's lines
  naming that command for help and for managing MCP servers; absent or empty,
  the prompt is unchanged. `set_run_policy` reports it, `null` when absent.
- A Session whose workspace is a git worktree of another checkout's
  repository can bind that checkout's Skill catalog (`bind_policy`); any other
  workspace's catalog is still refused. `set_run_policy` `configured_mcp`
  still requires the Session's workspace root to be the one the servers were
  connected for, another checkout of the same repository included.
- `session_control->update_permission_mode` is accepted during a Run, from any
  thread including the Run's callbacks, as the CLI's Shift+Tab is: the next
  Tool call the Run decides uses the new mode, under a new policy generation
  with the Session grants revoked; a call already decided finishes under its
  decision. It was `BUSY` during a Run.
- `describe` has a `context` object, `{"estimated_tokens","window_tokens","manual_compact_threshold"}`,
  and `CompactResultV1` reports `window_tokens` and `manual_compact_threshold`
  (from two reserved words; the struct stays 88 bytes). `session_compact`
  acts only past the threshold, half the model's input window, as the CLI's
  `/compact` does; below it the outcome is `COMPACT_NO_CHANGE` with no
  provider request. A Runtime reads the model windows from
  `<state root>/models.toml`, as the CLI does. After `set_model` moves to a
  model with a smaller window, the next Run compacts with the previous model
  before its first request when the context is past the new model's
  automatic threshold, as the CLI does; after `set_route` it compacts on the
  previous route with the previous credential. A Host no longer calls
  `compact` before `set_model` or `set_route`.
- `team->poll` takes a member's mail too: the lead's and other members' plain
  messages, the lead's first, as the input for the member's next Run, marked
  read; a Host polls an idle member and runs it when there is input. The lead
  may `SendMessage` (or `deliver_message`) to a name it has asked for and that
  has not joined yet; the member takes it once it joins.
- `mcp->connect_configured` takes `"mode":"auto"`, the CLI's per-request
  MCP follow-up for a Host to call before each Run: nothing changed returns
  at once; servers added or changed outside the working directories, and ones
  whose login is now stored, connect; ones added or changed inside them
  (`workspace_root`, `cwd`, `additional_directories`) wait for an explicit
  reconnect; removed ones are closed; a `tools/list_changed` server is listed
  again over its connection. The next Run of each Session is told, in the
  CLI's words, with the Host's `reconnect_command`.
- `SkillPolicyV1.granted_skill_states` (offset 24, from a reserved word; the
  struct stays 56 bytes): one `SKILL_STATE_*` per granted Skill, the CLI's
  `skillOverrides` states. `name_only` lists a Skill's name without its
  description, `user_invocable_only` hides it from the model and runs it only
  as `RUN_INPUT_SKILL`, `off` runs it neither way. Null keeps today's behavior.
- `SkillSourceV1.skill_namespace` (offset 48, from the last two reserved
  words; the struct stays 64 bytes): a namespaced source publishes its Skills
  as `<namespace>:<name>`, as the CLI names a plugin's Skills, so same-named
  Skills from different plugins and the Workspace coexist. Empty keeps today's
  names.
- `run_state` has a `waiting` phase and a `waiting_for` field (null outside
  it): a Run that waits before its first request for the Session's TinyKG
  probe says `waiting_for: "knowledge_graph"`, and `session_abort` ends that
  wait at once, the Run `aborted` with no request made.
- The Team table (48 bytes, Revision 31) adds `take_spawn`: the Host takes the
  lead's oldest pending spawn request and the kernel forgets it, so
  `describe` stops listing a teammate the Host already started, and a later
  request for that name is a new one. A spawn request carries `model`, the
  model `Task(model=…)` resolved to (null inherits the lead's).
- Permission responses `allow_tool` and `deny_tool` answer for the whole
  Tool: every later call of that Tool in the Session, the same Run and its
  background sub-agents included. A request lists them after the other
  responses when they may be given (built-in and Host Tools; `allow_tool`
  only where `allow_session` is offered). They echo no `rule_id`, survive
  `update_permission_rules` and `update_permission_mode`, and are not
  checkpointed. `deny_tool` holds under every mode; `allow_tool` ranks below
  explicit deny, Core safety, active Skill narrowing and explicit ask. The
  Zig protocol, Python (`allow_tool()`, `deny_tool()`) and Node
  (`allowTool()`, `denyTool()`) helpers speak them.
- ABI revision 31. The Transcript table grows from 40 to 48 bytes and appends
  `delete_session` (offset 40), which removes a saved session directory for
  `{"cwd","session_id"}` using the same strict 24-hex id validation as
  `read_messages`, refuses symlinks without following them, and rejects
  deletion of a session currently open in the Runtime with
  `LOGICAL_SESSION_CONFLICT` (`session_open`).
- The Transcript table grows to 56 bytes with `export_session` (offset 48),
  which writes a saved session's `transcript.jsonl`, `meta.json` and
  `spans.jsonl` into `{"cwd","session_id","dest_dir"}` with secrets masked,
  the bytes the CLI's `/bug` attaches, and returns each file's name, size and
  masked lines. It never replaces a file: a `dest_dir` that already holds one
  of the three names is refused as `dest_dir_occupied`.
- `transcript->import_session` takes the source `metacodes` with an optional
  `report_id`: it restores a `transcript.jsonl` that `export_session` or
  `/bug` wrote (and the `meta.json` beside it) as a new session with its
  compaction state, titled `[<report_id>] <title>`.
- `RunResultV1` (offsets 48/52), `CompactResultV1` (offsets 72/76) and
  `session_control->describe`'s `transcript` object report each transcript
  flush's outcome (`written`/`failed`) and error category
  (`permission_denied`, `no_space`, `path_not_found`, `path_too_long`,
  `lock_busy`, `out_of_memory`, `io_error`), covering `run_input`,
  `run_input_constrained`, `compact`, `rewind_to_user_message`,
  `rollback_for_retry`, `append_input`, `run_shell`, and `initialize`.
- Node and Python bind the revision 31 saved-session operations:
  `deleteSession` / `delete_session`, `exportSession` / `export_session`, and
  an optional `reportId` / `report_id` on `importSession` / `import_session`
  for the `metacodes` source. Run results carry `transcriptOutcome` /
  `transcript_outcome` and `transcriptError` / `transcript_error`.

### Changed

- A saved Session (`persist_transcript = 1`) with a durable journal keeps the
  journal and its Run lease in the saved session's directory,
  `projects/<hash>/<session_id>/`, where the CLI and `metacodes -p` keep
  theirs, instead of `agentcore/sessions/<session_id>/`. Two processes running
  the same saved session now see each other's lease. A journal left at the
  old location is settled and renamed aside before the next Run.
- A Run lease another process holds refuses only that Run with `STATUS_BUSY`
  and the CLI's message naming that process's pid; the Session stays usable.
  It used to poison the Session.
- An inline Skill's body record now starts with `Base directory for this
  skill: <dir>` and a blank line, as the CLI's does, so relative paths in a
  Skill resolve.

### Fixed

- On Windows, completed Bash results decode ANSI and OEM code-page text to
  UTF-8 and record the source code page in `<channel>_source_encoding` (#42).
  Output that still contains C0 control characters other than tab, carriage
  return or newline after decoding is treated as binary and keeps its original
  bytes (#45).
- Fully inlined Bash channels omit `<channel>_recoverable`, and ReadArtifact
  explains a missing artifact ID instead of a bare `ArtifactNotFound` (#42).

### Migration

This fork now uses AgentCore ABI revision 31 from upstream main `904317bd`;
no AgentCore release carries revision 31 yet. Hosts compiled with a revision
30 header, from 0.18.0-fork.2 or AgentCore 0.20.0, reject the new library at
discovery. Rebuild native hosts against the matching header and deploy the
language bindings with the matching library.

Compared with 0.18.0-fork.2, the 64-bit session creation config grows from 64
to 80 bytes, MCP from 104 to 112, Jobs from 40 to 56, Team from 40 to 48 and
Transcript from 40 to 56. Default discovery returns a 72-byte Session table
and a 144-byte Session Control table (previously 72 and 104); with
`METASK_AGENTCORE_ABI_V1_EXTENSIONS` it returns 80 and 168 bytes.

## 0.18.0-fork.2 — 2026-12-05

### Added

- Node and Python accept process-wide `settings` when creating a Runtime,
  including a state directory and per-model prices. Sessions can save each
  Run and reopen it with `persistTranscript` and `savedSessionId` (Python
  `persist_transcript` and `saved_session_id`).
- Runtime exposes `listSessions`, `resolveSessionId`, `readMessages` and
  `importSession` in Node and their snake_case equivalents in Python.
  Structured transcript refusals are available on `AgentCoreError.failure`.
  Node returns `last_modified_ns` as a bigint.

### Changed

- AgentCore follows upstream MetaCodes main through `08667ccf`. ABI revision
  30 is still unreleased upstream.
- C, Zig and Rust hosts can configure process-wide runtime settings and
  serialize child-process creation. They can manage authentication, providers,
  model offers, MCP configuration and login, skills and custom agents. New
  tables expose saved-session transcripts and import, background jobs, project
  knowledge graphs and Teamwork. Session operations include shell requests,
  backgrounding, run policy and hook reloads.
- Node and Python recognize the expanded layout and shared permission-mode
  names. High-level bindings for the remaining administrative tables and
  session controls are deferred. Boolean preview options select
  all preview bits, and the existing progress reminder option is preserved.
- The Bash tool can use BusyBox beside the host executable if POSIX
  `/bin/sh` or Windows Git Bash is unavailable. SDK archives and npm packages
  omit BusyBox. Windows continues to PowerShell or cmd when both are absent.

### Fixed

- MCP `ttlMs` controls when to fetch the tool list again. A zero or negative
  TTL marks the list stale immediately. Its tools remain selectable and
  callable until a refresh replaces the catalog (upstream #1091).

### Migration

- Replace the native library, header and SDK together. Both layouts report
  ABI revision 30. The root grew from 80 bytes in 0.18.0-fork.1 to 144 bytes,
  and the last reserved runtime configuration word now holds `settings`.
  The old header's compatibility check rejects the new root at discovery.

## 0.18.0-fork.1 — 2026-12-03

### Added

- Hosts can enable model-facing progress reminders with
  `RuntimeConfigV1.progress_updates = 1`, Node `progressUpdates: true`,
  or Python `progress_updates=True`. After at least three silent tool rounds
  and ten seconds, the next model request asks for a progress note. Each Run
  can receive at most two reminders. The default is off (upstream #1046).

### Changed

- AgentCore now carries upstream MetaCodes `main` through `e6f53d0a`,
  an early snapshot of ABI revision 30. Upstream has yet to release revision 30.
- Zig hosts can supply OAuth renewal callbacks through
  `AgentJobRegistry.token_renewal` for subagents and
  `SwarmContext.token_renewal` for in-process teammates using Anthropic or
  OpenAI providers.

### Fixed

- After switching to a text-only model, earlier user images are sent as
  placeholder text. An unsupported image in the current prompt is reported as
  an invalid request (upstream #1012, fixes #31).
- Process capture drains output while feeding large input, so an unread stdin
  no longer defeats cancellation or the timeout (upstream #1011). On POSIX,
  capture retries interrupted waits, reads, and writes within the original
  timeout. Upstream #1010 adds regression coverage and retries interrupted
  reads from `/dev/urandom`.
- On Windows, capture and spawnPipes start console programs without opening
  a console window in GUI hosts (upstream #1025).
- When AgentCore resolves bundled ripgrep beside the library or executable,
  Bash jobs append its directory to PATH, preserving the host's search order
  (upstream #1031).
- HTTP OAuth token exchanges now have a 30-second default deadline
  (upstream #1009).

### Migration

- Update the library, header, and SDK together to the same revision 30
  snapshot. Discovery checks the exact revision. Hosts that construct
  `RuntimeConfigV1` can leave `progress_updates` zero to keep the default.
- Zig hosts implementing `Client.RefreshFn` must accept the new allocator
  argument and use it to allocate the returned access token.

## 0.17.0-fork.3 — 2026-12-01

### Changed

- AgentCore now carries upstream MetaCodes `main` through `1ed6ae35`, after
  MetaCodes 0.14.0 and before its next release. ABI revision 29 is unchanged.
- C ABI, Zig, Node and Python hosts can explicitly select `Glob` and `Grep` on
  every platform. Node and Python now select `Read`, `Glob` and `Grep` by
  default. Workspace search works with the shell disabled.
- Dynamically loaded SDK and C ABI hosts look for ripgrep in `RG_BIN`, beside
  the library (`<lib>/rg`, then `<lib>/../bin/rg`), on `PATH`, beside the host
  executable, then in system locations. If a selected search tool cannot find
  ripgrep, Runtime creation fails with `INVALID_ARGUMENT` and a ripgrep diagnostic.

### Migration

- To keep the 0.17 SDK tool selection, pass only `Read` explicitly.
- Selecting `Glob` or `Grep`, including by default, requires ripgrep. Preserve
  the archive's `bin` directory beside `lib`, or set `RG_BIN` to an executable.
  Set `RG_BIN` to use a specific system installation in preference to the packaged copy.

## 0.17.0-fork.2 — 2026-12-01

### Changed

- AgentCore now carries upstream MetaCodes `main` through `a06459f7`, after
  MetaCodes 0.14.0 and before its next release. ABI revision 29 is unchanged.
- On Windows the Bash tool prefers Git Bash. Its description asks the model
  for bash syntax, and read-only searches such as `rg -n pattern src` use
  the POSIX permission classifier. With PowerShell, recognized read-only
  pipelines can also run without an approval prompt.
- Activating an inline Skill keeps the provider's tool list stable. The
  Skill result names its tool restrictions, which AgentCore enforces when
  the model calls a tool.

### Fixed

- No change a Host can see. `JobRegistry.stopWithGrace` now completes its
  synchronous `TERM` → grace wait → `forceKillAndReap` sequence without
  publishing `kill_at_ms` to the background deadline sweeper, eliminating a
  race that could intermittently drop `.time_limit` exit events. ABI
  revision 29 is unchanged.

- After compaction skips or saves too little, the prepared request is still
  checked before sampling. At the blocking limit the SDK reports its
  structured context-window error without sending the request.
- WebFetch preserves Markdown, plain text, JSON and other recognized text
  formats, including literal angle brackets. HTML extraction still applies
  to HTML and to responses with an unrecognized or missing content type.
- Zig hosts using `SessionHost` can resume a suspended request only under
  its recorded model and permission mode. A mismatch preserves the request
  for a matching reopen. On reopening a legacy record missing this metadata,
  the host cancels the pending request and stops its Run before sampling.

### Migration

- Windows hosts still need to enable and select `Bash` and use
  `shell="unrestricted"`. Install Git for Windows or point
  `METACODES_GIT_BASH_PATH` at an existing absolute path to its `bash.exe`.
  Use bash syntax on that path. Without Git Bash the previous order still
  applies (PowerShell 7, Windows PowerShell, then cmd).
- Keep the bundle's `bin` directory on the host process's `PATH` to make
  the bundled `rg.exe` available. Exit code 1 from ripgrep means no match.
  A missing executable is shell-dependent (Git Bash reports 127).
- In default permission mode the recognized read-only Git Bash and
  PowerShell commands can run without `on_ui_request`. Commands requiring
  approval, including writes, still need a callback or a matching allow
  rule. The cmd fallback still asks. The C ABI and both SDKs continue to
  reject `Glob` and `Grep` in `builtin_tools`.


## 0.17.0-fork.1 — 2026-11-30

### Changed

- AgentCore now carries upstream AgentCore 0.17.0 from MetaCodes 0.14.0.
  Its notes are in the 0.17.0 section below.
- Provider HTTP 529 (overload) now follows the same retry limit and backoff
  as HTTP 503. If the provider remains overloaded, the Run stops with an API
  error and the Host can continue using the Session.
- When the model calls a built-in or Host tool outside the Session's
  effective tool set, it receives a recoverable `unknown_tool` result.
  The Session skips execution, including the Host callback. The effective
  set includes `ReadArtifact` for artifact recovery even when the Host
  omits it from `allowed_tools`.
- For Zig embedders using the kernel's foreground Task tool or KG experience
  packets, the model-visible Task result drops `elapsed_ms` and the packet
  drops `metrics.elapsed_ms`. The public C ABI rejects `Task`, `Agent`,
  `TaskClaim` and `TaskGet` in `builtin_tools`, as it did in 0.16.0-fork.3.
  A Host receiving a `tool_result` event for `Read` still gets `elapsed_ms`.
- By default, Anthropic Messages requests send the smaller of the model's
  output limit and half its context window as `max_tokens`.
  A Host model profile with a 65,536-token window and a 50,000-token
  output limit sends `max_tokens: 32768`. The same profile adds no output
  limit field to OpenAI Chat Completions, OpenAI Responses or Gemini requests.
  At the Zig client level, `Client.setMaxTokensOverride` explicitly overrides
  the Anthropic cap. The SDK model profile's `max_tokens` is subject to it.

### Removed

- The public C ABI accepted `Glob` and `Grep` in `builtin_tools` in
  0.16.0-fork.3. Selecting either now makes `runtime.create` return
  `INVALID_ARGUMENT` without a Runtime handle. `CodeMap` and `FindSymbol`
  already returned the same error in that release. The Node and Python SDKs
  reject all four names before calling AgentCore: Node throws `Error` and
  Python raises `ValueError`, both with `unknown built-in tools`. Both SDKs
  changed their default tool list from `Read`, `Glob`, `Grep` to `Read`.

### Migration

- Remove `Glob` and `Grep` from explicit tool lists. For filename and text
  searches through `Bash`, enable it in the Runtime, select it in the Session
  and choose a shell policy. Explicitly selecting `Bash` with the default
  `disabled` shell fails with `ShellToolDisabled`. Use `sandboxed` on macOS
  and Linux. Windows has no sandbox backend, so `sandboxed` makes Session
  creation return `INVALID_ARGUMENT` (`UnsupportedOs`) and only
  `unrestricted` runs `Bash` there.
- On Windows, `Bash` runs PowerShell 7 when it is installed, then Windows
  PowerShell, then `cmd.exe`. Its description directs the model to `rg`. A
  missing `rg` also exits with code 1, which rg uses for no match, so put the
  SDK bundle's `bin` directory, which ships `rg.exe`, on the Host process
  `PATH`. Node Hosts get it from `resolve().binDir` in `@zogien/agent-sdk`.
  `Select-String` and `findstr` work without it.
- In the `default` permission mode, `Bash` and Host tools need an
  `on_ui_request` callback or an `allow` rule. Without either, the call is
  denied without asking.
- A Host that does not enable a shell can register its own read-only search
  tool and add an `allow` rule for it.

  A Python Host with its Anthropic API key configured can create a `Bash`
  Session as follows.

  ```python
  import os
  import sys
  import metacodes

  tools = ["Read", "Bash"]
  shell = "unrestricted" if sys.platform == "win32" else "sandboxed"
  with metacodes.Runtime(tools=tools) as runtime:
      with runtime.session("my-model", api_key=os.environ["ANTHROPIC_API_KEY"],
                           tools=tools, shell=shell) as session:
          print(session.describe()["model"])
  ```

## 0.16.0-fork.3 — 2026-11-30

### Added

- Node tools can set `abortOnTimeout: true` with `timeoutMs` to end the Run on
  expiry. Node Sessions accept `uiTimeoutMs`, and UI requests expose a signal.
  Node and Python Session and stream `abort(reason)` accept `ABORT_TIMEOUT`
  and default to `ABORT_USER_REQUEST`.

- Node checkpoint export and restore accept per-operation codec limits.
  Node hosts can assign a compaction ID. Node and Python hosts can assign
  IDs to submitted input and match them to adoption events.

- Node `tool` and `streamTool` accept `timeoutMs`, including time queued
  for JavaScript. Node `streamTool` and Python `stream_tool` write chunks
  into a single artifact that the model can retrieve with `ReadArtifact`.
  Both accept the media types `text_utf8`, `json` and `binary`.

- Node and Python hosts can return `UI_CANCELLED` from a UI callback and
  raise `ToolError` with `HOST_FAILED` (default) or `HOST_REJECTED` to supply
  error detail. They can also assign Run IDs, load process plugins, and read
  checkpoint pressure from Run results. Node snapshot exports include the generation,
  byte and chunk counts, and the checkpoint digest.

### Fixed

- Node skips tool and UI handlers whose deadline elapsed in the JavaScript
  queue. Running handlers receive `TimeoutError` on expiry and `AbortError`
  on Run cancellation. Interrupted permission prompts now preserve the
  kernel's recoverable cancellation result in conversation history.

- Closing a permission prompt through AgentCore denies the tool call with a
  recoverable explanation and keeps the Run and Session usable.

## 0.16.0-fork.2 — 2026-11-29

### Fixed

- Corrected the model profile guidance from #15. Hosts should declare the
  provider's full context window in `max_input_tokens` and its maximum output
  in `max_tokens`. Cached total windows now use the current output reserve.
  An unnumbered rejection can trigger earlier compaction while preserving the
  reported server limit for local admission and error details.

- Runs now stop locally when the pending sampling request still reaches the
  model's blocking threshold after automatic compaction. A `context_window`
  model error carries an optional `context_window` object with the estimate,
  threshold, compaction outcome, any reported server limit, and `origin`
  (`local` when no request was sent). The ABI stays at revision 29, whose
  bindings ignore the new field.
- `Input exceeds the context limit (N tokens)` errors now report `N` as the
  server limit, and a request ID in the message is no longer read as a limit.

### Added

- Hosts can declare per-model input and output token limits through an optional
  model profile in the fork’s revision 29 ABI. Session descriptions expose
  both limits and the per-result and per-turn inline tool budgets in bytes.

- Node hosts can discover and replace MCP server catalogs, select tools per
  Session and stream tool responses from host-owned connections. Node and Python
  hosts can open team leads and members, inspect the roster and drain the lead's
  inbox.

- Node hosts can resolve workspace skill catalogs, grant and rebind skills, and
  invoke them through ordinary or streaming Runs. Node and Python expose
  Session goals and goal-continuation Runs, along with per-Run time zones or
  suppression of the date block. Python also accepts per-Run context blocks.
  Node includes the goal in Session descriptions and preserves 64-bit fields
  as `bigint`.

- Node and Python sessions accept ordered text and image input, prompt section
  edits, model capabilities, durable budgets and journal modes. Hosts can
  replace the prompt profile and permission rules between Runs. Node also
  exposes cancellable, asynchronous conversation compaction.

- Node.js and Electron hosts can use `Runtime`, `Session` and JavaScript tools
  directly from `@zogien/agent-sdk`. The six platform packages include a
  prebuilt binding. Runs accept labelled context and expose cancellable tool
  calls. Portable checkpoints preserve conversation state and tool artifacts.

### Migration

- Source users of `sdk/node` now receive JavaScript `bigint` for protocol
  64-bit fields, including token counts, Run IDs and conversation positions.
  Await `abort()` for the cancellation outcome.

## 0.17.0 — 2026-11-28

### Changed

- No change a Host can see. The inputs moved for configured model prices:
  `pricing.effectiveRates` (a table installed with
  `pricing.installConfigured`, else the built-in rates) now feeds the
  session, evaluation, isolated-verifier and Teamwork cost meters. Only the
  CLI App installs a table, from `config.json` `model_prices`; without one
  every rate is the built-in one, as before.
- No change a Host can see. The inputs moved for Teamwork progress (#524):
  a Zig host's `teamwork_runtime.Deps.observer` gets every seat status and
  phase change with a `teamwork_progress.Snapshot`, and `metacodes teamwork
  run|resume --events` writes `teamwork.snapshot` / `teamwork.event` wire
  lines. ABI revision 29 has no teamwork entry point and carries none of
  these events.
- No change a Host can see. The inputs moved for Teamwork parallel
  candidates (#525): `teamwork_judge` joins the library's Zig exports, and a
  Zig host's `teamwork_runtime.Run.runCandidates` runs the configured
  candidates and the judge. ABI revision 29 has no teamwork entry point.
- No change a Host can see. The inputs moved for the Teamwork launched
  Manager (#545): a Zig host's `teamwork_runtime.BudgetSnapshot` gains
  `held_usd` and `manager`, `Deps.manager_outside_ledger` marks a run served
  to an MCP client, and `teamwork_ledger.Ledger.hold` keeps a concurrent
  seat's allowance. ABI revision 29 has no teamwork entry point.

## 0.16.0 — 2026-11-20

### Changed

- The Teamwork CLI/Manager consumer fixture explicitly opts in with `--preview`;
  saved root `preview: true` is equivalent and `--no-preview` overrides it.
  Direct Zig Teamwork hosts supply current `Deps.preview` separately from saved
  run data. Task approval and budget remain required. This integration adds no
  ABI field or offset beyond the shared revision-29 preview setting below.
- ABI revision 29 adds `RuntimeConfigV1.preview` at offset 72 (0 or 1,
  default 0), consuming one reserved word without changing the 96-byte struct.
  Preview built-ins are excluded unless enabled; selecting `ExecuteCode`
  without opt-in returns `INVALID_ARGUMENT`. Python `Runtime(preview=True)`
  and Node.js `new Runtime({preview: true})` enable JavaScript orchestration.

- An explicit Skill invocation Run (`RUN_INPUT_SKILL`, `session->run_skill`)
  takes `RunOptionsV1.context_blocks` (#534). It used to refuse any block with
  `INVALID_ARGUMENT` ("context blocks are not accepted with SkillInvocation
  input"). The blocks are validated as for a Text Run and rendered into the
  same `<system-reminder>` text part, which leads the Skill's invocation
  record, so the Skill's first request carries them before the Skill body; a
  `context: fork` Skill's child gets them leading its one user record, before
  the body. The Session Conversation and its checkpoints keep them, as for a
  Text Run. The time context now applies to a Skill invocation too: under the
  default `TIME_CONTEXT_SYSTEM` its first request names the date, and
  `TIME_CONTEXT_UTC_OFFSET`, once refused for it, is accepted. ABI revision 28
  is unchanged: no struct, slot or status moves, and input that used to be
  refused is now accepted.

- No change a Host can see. The inputs moved for the Zig `SessionHost`'s model
  resolution and submission journal (#445: tier names and the provider guard
  through `Options.models`, `config_changed` lines, a worded
  `message_rejected`), which the main project's daemon and network Hosts use
  and ABI revision 28 does not expose; the CLI's `/model` and the daemon's
  messages now share that rule (`api/model_availability.zig`).
- No change a Host can see. The Zig `SessionHost` now journals
  `config_changed` for its accepted configuration commands, as the daemon's
  config sink does (#445); ABI revision 28 does not expose `SessionHost`.
- No change a Host can see. The Zig `RuntimeConfig.enable_cron` admits the
  cron tools into a Zig Runtime, and the Zig `SessionHost` fires their
  prompts as Runs (#445); `RuntimeConfigV1` has no such flag, and the cron
  tools stay out of the tools an ABI Runtime admits.
- No change a Host can see. The Zig `SessionHost` reports a Session's cron
  jobs in its `Snapshot`, cancels them by command, and keeps fired cron
  prompts within `max_queued` (#493); ABI revision 28 exposes neither
  `SessionHost` nor the cron tools.
- No change a Host can see. The Zig `SessionConfig.run_control` gives an
  embedded Session's Runs the daemon's project rule gate and abandoned-Run
  policy (#445); `SessionConfigV1` has no such field, and an ABI Session's
  Runs open the journal as before.
- No change a Host can see. The Zig `SessionHost` takes a `set_route`
  command that moves a Session onto another provider route (the new Zig
  `AgentSession.setRoute`) and journals it as `config_changed{route}` (issue
  #16, #445); ABI revision 28 exposes neither `SessionHost` nor `setRoute`,
  and an ABI Session's `auth_scheme` is now copied at create with the same
  bytes on the wire.
- No change a Host can see. A Zig `SessionHost` member opened through
  `InheritLead` now decides each tool call with its lead's current
  permission rules and directories (#445,
  `AgentSession.inheritPermissions`); ABI revision 28 exposes neither
  `SessionHost` nor that call, and an ABI Session's
  `update_permission_rules` never meets `PermissionsInherited`.
- No change a Host can see. The Zig `SessionHost.setModelCatalog` replaces
  the catalog `Options.models` resolves model names against while the Host
  runs (#445); ABI revision 28 exposes neither `SessionHost` nor
  `ModelPolicy`.
- No change a Host can see. A Zig Session whose `run_control` enforces
  project rules now fails only the Run those rules refuse, leaving the
  Session idle instead of poisoned, as the daemon does (#445);
  `SessionConfigV1` has no `run_control`, so an ABI Session never opens the
  gate.
- No change a Host can see. A Zig `SessionHost` whose project rules refuse
  the resumption of a suspended Run now keeps the suspension and announces
  its request again under the same id instead of poisoning the Session
  (#445); ABI revision 28 exposes neither `SessionHost` nor `run_control`.

### Fixed

- A Session idling in `Open.Idle` after a streaming Run costs far less on
  Windows (#503): about 4 MB of private commit and 2 threads instead of about
  50 MB and 3. Each of its threads used to commit Zig's 16 MiB default stack;
  the provider's connection workers now commit 2 MiB each, and the stream
  liveness monitor exits while no request is in flight and starts again with
  the next one. Nothing changes in the ABI, and a Host needs no new
  configuration; closing a Session still releases everything it held.
- A `model_error` for a non-2xx answer whose body reached the provider client
  in more than one read (several chunks, or a `Content-Length` body whose bytes
  came in apart) now carries what the provider said (#565). The body used to be
  read scrambled, each later piece over the start of what had been read, and
  `message` and `code` were taken from that text; a context-limit message cut
  up that way could also miss `context_window`. No ABI change.
- A tool call whose arguments name a key twice (#494), such as `Grep` with
  `"-i"` twice or `Read` with `file_path` twice, no longer ends as
  `permission_denied` (`safety`, `recoverable: false`) in every permission
  mode. It runs nothing and its result is `invalid_args` (`user_error`,
  `recoverable: true`), as are arguments that are not one JSON object; the
  Host's permission callback is not called for it. Whitespace around a
  colon (`"path" : "target.ts"`) now names the same argument for the tool
  as for the permission check: `Grep` searched the whole Workspace for
  that spelling. A key that appears only inside another value, or inside
  an escaped key, is no longer read as a built-in tool's argument, so a
  `Write`/`Edit` call spelled that way now gets the `file_target`
  candidate for the file it really writes.
- A Run on `kimi-for-coding` (the Kimi Code subscription's K2.8 Preview) over
  the OpenAI chat wire sends the thinking parameter Kimi Code documents
  (#487): an active reasoning effort goes out as the top-level
  `reasoning_effort` in Kimi's `low` / `high` / `max`, and no effort, `none`
  or `minimal` sends nothing, so the server's own default applies. It used to
  send K2.7-code's `"thinking":{"type":"enabled","keep":"all"}` and no
  effort. `kimi-for-coding-highspeed` and the Moonshot open platform's
  models send the bytes they did. No ABI change.

### Migration

- Pin the revision-29 library, manifest, header and SDK together. Initialize
  `RuntimeConfigV1.preview` to 0 for stable behavior, or 1 to admit preview
  features. The remaining `reserved[2]` must stay zero; a revision-28 binary
  cannot consume this setting despite the unchanged struct size.

## 0.15.0 — 2026-11-13

### Added

- Edit and rerun (#441): `session_control->rewind_to_user_message(session,
  position, out_error)`, idle-only. It drops the user message at the 1-based
  `position` (counted over the full history, as `describe`'s
  `conversation.message_count` counts; a Run's own message is `message_count +
  1` read just before it) and everything after it: later prompts, replies,
  tool calls and tool results. The next Run's input takes its place after
  exactly the context before it, so its request is a prefix of the earlier ones
  plus the new input. Only the Conversation changes: files and other effects of
  the dropped turns stay, and model, permission policy, grants, Skill, MCP,
  goal and prompt profile are untouched. A checkpoint exported afterwards holds
  the edited Conversation, and a restored Session continues from it.
- Statuses 31 `MESSAGE_POSITION_OUT_OF_RANGE`, 32 `NOT_USER_MESSAGE` (an
  assistant reply, a tool result or runtime-written text) and 33
  `MESSAGE_POSITION_COMPACTED` (behind the compact boundary) refuse a position
  and change nothing; zero is `INVALID_ARGUMENT`, a Run or other facade call in
  progress `BUSY`.
- Python `Session.rewind_to_user_message(position)` and Node
  `Session.rewindToUserMessage(position)`.
- A stream retry budget (#452): `RunOptionsV1.stream_retry_budget`, 0 to
  `MAX_STREAM_RETRY_BUDGET_V1` (8), default 0. A Run may send the same request
  again that many times when its accepted stream broke off without an answer
  (a stall, a dropped connection, a stream that ended before its stop report),
  after it had already shown output too; an error the server declared in the
  stream and a local decode failure are never re-sent. The budget is the
  Run's, across its turns, and comes on top of each request's own re-send
  (see Changed).
  A value above 8 is `RESOURCE_LIMIT`, a nonzero `reserved0` beside it
  `INVALID_ARGUMENT`, both before admission. A re-sent attempt never finds the
  abandoned attempt's speculative tool results: a call it repeats runs, even
  under the same id.
- The `thinking_discarded` observation event: `{index, turn, group, bytes}`
  names the thinking a re-sent attempt showed while segment `index` was open,
  for the Host to take back as it drops that segment's `discarded` text. Each
  such re-send also emits `retry_notice` (`attempt` = this request's streams
  broken off so far, `max` = the most attempts the request may make,
  `delay_ms` = the backoff before the re-send) and the `retrying` RunState
  phase. `model_error.attempts` counts re-sends like connection retries.
- Python `Session.run(..., stream_retry_budget=)` / `stream(...)` and Node
  `run(prompt, { streamRetryBudget })` / `stream(...)`.

### Changed

- Every model request is sent once more by itself after a transient stream
  interruption, with no budget set (#461). When an accepted stream broke off
  without an answer (a stall, a dropped connection, a stream that ended before
  its stop report) and the failed response had not started a tool call, not
  even one whose arguments were still streaming, the Run discards everything
  the attempt produced, text and thinking alike, and sends the identical
  request again. The allowance is the request's, not the Run's: an earlier
  turn's re-send never uses up a later one's, and it replaces the one re-send
  per Run an attempt that showed nothing used to get. A re-send of an attempt
  that showed output is announced like a budgeted one (`discarded` segment,
  `thinking_discarded`, `retry_notice`) and waits a short backoff (500 ms,
  `retry_notice.delay_ms`), during which an abort ends the Run `aborted`
  without sending it. Before, a zeroed `RunOptionsV1` ended such a Run with
  `api_error` and `attempts: 1`; when the re-send is cut too, `attempts` is
  now 2. An error the server declared, a local decode failure and a cut
  during a tool call are still sent once. Budgeted re-sends now wait the same
  backoff, and their `retry_notice` counts this request's streams.

### Fixed

- A Run whose accepted stream ended cleanly before it said how it stopped (no
  stop reason, finish reason or terminal event) now delivers `model_error` with
  `category` `stream_interrupted` and `retry` `retryable`, that response's
  `http_status` and `request_id`, and the message "The response stream ended
  before it reported how it stopped." (#451). It used to be `unknown` /
  `unknown` with "The response stream could not be read: StreamIncomplete."
  The same-turn resend when nothing had been shown, `attempts`, and the absence
  of a `model_error` after a resend that succeeds are unchanged. No ABI change.

### Migration

- ABI revision 27. The Session Control table grows from 80 to 88 bytes with
  `rewind_to_user_message` as its last slot, and discovery requires it, so a
  Host built for revision 26 is refused at the revision check. Rebuild against
  the revision 27 header and bindings; nothing else changes for a Host that
  does not call the new slot.
- ABI revision 28. `RunOptionsV1` stays 40 bytes; its last reserved word is now
  `uint32_t stream_retry_budget` (offset 32) and a zero `uint32_t reserved0`
  (offset 36). A Host built for revision 27 is refused at the revision check;
  rebuild against the revision 28 header and bindings. A Host that does not
  set the budget still sees `thinking_discarded` and `retry_notice` when a
  request's own re-send (#461) withdraws an attempt that showed output; drop
  the `discarded` segment's text and the thinking `thinking_discarded` names.

## 0.14.0 — 2026-11-06

### Changed

- A Run now compacts its own Conversation and continues under the same Run ID
  when context pressure would otherwise stop it (#430): the model's input
  window, a provider's context-window refusal, and checkpoint capacity
  (`soft_bytes`, or a request that would not fit under `hard_bytes`). The
  summary request is budgeted and accounted like any request; the replacement
  commits only if its checkpoint fits beside every live reservation. Recovery is
  bounded and stops with `STOP_API_ERROR` (`model_error` category
  `context_window`) or the checkpoint budget terminal, whose terminal
  `run_state` phase is `failed` (only a cancellation is `aborted`). Committed
  tool results are never cleared or truncated in place. `auto_compact` reports
  the new causes `durable_capacity_threshold` and `durable_capacity_recovery`.
- No change a Host can see. The inputs moved for a fix in the CLI's plain headless
  output (#417), which AgentCore does not use.
- The library is rebuilt from a kernel that can edit a user message and rerun
  from it (#432): the shared Conversation gains a rewind that drops a user
  message and everything after it. ABI revision 26 does not expose it, so no
  Host-visible behaviour, layout or status changes; a Session's checkpoint and
  Runs are as before.
- No change a Host can see. The inputs moved for the native Amazon Bedrock
  transport (#423), which ABI revision 26 does not expose: `provider` never
  reports it, and Runs on the exposed wires send the bytes they did.

### Fixed

- A Run on MiniMax, Kimi or DeepSeek over the OpenAI chat wire sends the thinking
  parameters those vendors document today (2026-11): MiniMax M3 `thinking.type`
  `adaptive` instead of `enabled`, M3.1 its `reasoning_effort`, every MiniMax
  model `reasoning_split`; no `effort` inside Kimi K2.6's `thinking` object, and
  never `disabled` to K2.7-code; DeepSeek `low` as `low`. A Run on Kimi K2 with no
  reasoning effort set no longer crashes. Other models' requests are unchanged.
  No ABI change.
- A Run on DeepSeek, Kimi or MiniMax M3 and later sends the model's earlier
  reasoning back (#421). The request after a tool call used to drop it, so
  DeepSeek in thinking mode answered HTTP 400 and Kimi and MiniMax lost their
  reasoning. On OpenAI chat they now get `reasoning_content` on assistant
  messages; a route declaring DeepSeek on the Anthropic wire gets its thinking
  blocks. Other models' requests are unchanged, and Claude is never sent an
  unsigned thinking block. No ABI change.
- A Run on a Mistral model over the OpenAI chat wire asks for reasoning in the
  model's `reasoning_effort` vocabulary (Small 2603 and Medium 3.5 `none` /
  `high`, Large 4 `low` / `medium` / `high`), streams its ThinkChunks as thinking
  instead of dropping them and the first answer text that arrives with them, and
  sends earlier reasoning back as ThinkChunks (#437). Other models' requests are
  unchanged. No ABI change.
- OpenAI Chat Completions, OpenAI Responses and Gemini Runs now retry a
  transient connect failure, a 429 or a 500/502/503 before the response head,
  as Anthropic Messages Runs did: the same request, the same attempt limit and
  backoff, and the same `retry_notice` events (#434).
- A Run cancelled while the response head is awaited stops as cancelled on every
  provider, and an HTTP context-limit rejection from OpenAI or Gemini goes
  through the same context recovery as on Anthropic, so a Run that can shrink
  its request continues instead of stopping with `model_error`
  `context_window` (#434). No ABI or configuration change.

### Migration

- A Host that compacted and replayed the instruction after a context-window
  stop no longer needs to; it should accept `auto_compact` events (and the
  `compacting` RunState phase) inside a Run and causes it does not know.

## 0.13.0 — 2026-10-31

### Added

- First formal AgentCore release. The Python and Node packages, the native
  libraries, the header and the Zig and Rust bindings now ship with every
  metacodes release under one final AgentCore version.

### Migration

- Release assets are now named `metask-agentcore-<version>-<target>` with a final
  `<version>`, no longer `<version>-dev+<commit>`. A Host that matched the old
  shape updates its pattern. The ABI's exact-revision rule is unchanged.
