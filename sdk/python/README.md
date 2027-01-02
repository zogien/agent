# metacodes for Python

Embed the [metacodes](https://github.com/metask-ai/metacodes) agent runtime in a
Python program. The package calls the AgentCore C ABI through `ctypes`: no
compiler, no third-party dependencies, Python 3.9 or newer.

```python
import metacodes

with metacodes.Runtime(tools=["Read"]) as runtime:
    session = runtime.session(
        "claude-sonnet-4-5",          # any model your provider serves
        provider="anthropic",         # or "openai", "gemini"
        workspace=".",
    )
    result = session.run("Summarize this repository in three lines.")
    print(result.text, result.stop_reason, result.usage)
```

A Run that stops on the model returns normally with `stop_reason == "api_error"`,
and `result.model_error` says why: `category`, `code` and `type` (the provider's,
verbatim), `message` (safe to display), `http_status`, `request_id`, `retry`
(`"retryable"`, `"not_retryable"` or `"unknown"`), `retry_after_ms` and
`attempts`. It is `None` on any other stop. The SDK attaches no meaning to
`code`; whether it means "add funds" is yours to decide.

The API key comes from `api_key=`, else the provider's usual variable
(`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`), else
`METACODES_API_KEY`. `base_url=` is the full endpoint; empty means the
provider's official one, except that `anthropic` goes to Metask
(`https://www.metask-ai.com/v1/messages`), so the key is sent there. An
OpenAI-compatible server is addressed with
`provider="openai"` and its full URL. A `base_url` ending in another
protocol's endpoint path than the one `provider` and `openai_protocol` select,
such as `openai_protocol="responses"` with `.../v1/chat/completions`, raises
`AgentCoreError` (`INVALID_ARGUMENT`) whose diagnostic names both protocols.

Preview features default to disabled. `metacodes.Runtime(preview=True)` opts
in and includes the `ExecuteCode` JavaScript orchestration tool; Session tool
selection and ordinary permission checks still apply. Selecting `ExecuteCode`
with preview disabled is rejected. `preview=True` sets every `PREVIEW_*` bit. This requires AgentCore ABI revision 40.

Set `metacodes.Runtime(progress_updates=True)` to ask the model for a progress
note after at least three consecutive tool rounds and ten seconds without
visible model text. The next model request carries a `[progress update]`
reminder, at most twice per Run. The option defaults to `False`.

The default tools are `Read`, `Glob` and `Grep`. Pass `tools=["Read"]` for a read-only file viewer without a ripgrep dependency.

## Saved sessions

Supply an absolute state directory in `settings["state_dir"]`, or set
`METACODES_HOME` before creating the Runtime. Settings apply process-wide.
Pass them on the first Runtime. Later Runtimes can omit them or pass equal
settings. Different settings raise `AgentCoreError` with status name `INVALID_ARGUMENT`.
`settings["sessions_dir"]`, or `Runtime(sessions_dir=...)`, keeps saved sessions
apart from the state directory; `settings["writer_product"]` names the product
recorded in each saved session.

```python
def continue_conversation(cwd, state_dir, model):
    with metacodes.Runtime(settings={"state_dir": state_dir}) as runtime:
        options = {"workspace": cwd, "persist_transcript": True}
        session = runtime.session(model, **options)
        session.run("Remember the current milestone.")
        sid = session.describe()["session_id"]
        session.close()

        entries = runtime.list_sessions(cwd)["sessions"]
        saved = next(entry for entry in entries if entry["session_id"] == sid)
        resumed = runtime.session(model, saved_session_id=saved["session_id"], **options)
        return resumed.run("What was the milestone?")
```

Use an absolute existing directory for `cwd`. `resolve_session_id(cwd, query)`
takes a whole ID or an exact title. `read_messages(cwd, session_id, offset=0, limit=100)`
returns message blocks with their wire fields, including `host_injected`.
`import_session(cwd, source, path)` reads an absolute file path and returns an
entry you can reopen. Structured refusals expose their wire error on
`error.failure["error"]`.

`export_session(cwd, session_id, dest_dir)` writes masked session files to
an existing absolute directory. The result lists each file's size and masked-line
count. Import its `transcript.jsonl` with `source="metacodes"` and an optional
`report_id` to create a new session. Close a session before calling
`delete_session(cwd, session_id, expected_content_id=None)`; the optional
`expected_content_id` refuses the delete when the session changed since
`read_messages` or `describe()["transcript"]` reported that `content_id`.

`list_sessions` also takes `query`, `include_archived` and the other filters of the
ABI request, and `resolve_session_id(cwd, latest=True)` finds the newest session.
`rename_session(cwd, session_id, custom_title)` and
`set_archived(cwd, session_id, archived)` change a saved session no process holds;
an open one takes `session.rename_session(title)`.
`migrate_sessions(source_state_dir, dry_run=True)` copies the sessions of another
state directory. `session_occupancy(cwd, session_ids)` reports who holds a session,
`request_handoff(cwd, session_id)` asks the holder to let go, and the holder answers
through `session.handoff({"action": "poll", ...})`. `import_progress(copy_id)`, from
another thread, follows an `import_session(..., copy_id=...)`.
`describe_directories()` names the shared sessions directory. The request and result
fields are in
[AGENTCORE_BINARY_ABI.md](https://github.com/zogien/agent/blob/main/doc/AGENTCORE_BINARY_ABI.md).

Create a persisted Session with `auto_title=True` to have it titled after its first
answer; `extended_events=True` delivers `session_title_updated`, `wait_notice`
and `retry_attempt` through `on_event`. `sync_gate=True`
opens a saved session that cannot change until
`session.handoff({"action": "confirm_synced", "content_id": ...})`.

## Session configuration and input

```python
session.set_prompt_profile([{"op": "replace", "id": "metacodes:identity", "text": "You are a shopkeeper."}])
session.update_permission_rules(allow=["Read"], ask=["Write"], deny=["Bash"])
session.run([
    {"type": "text", "text": "Describe this image."},
    {"type": "image", "media_type": "image/png", "data": base64_png},
])
```

Pass the same edit list as `prompt_profile` when creating a Session. Use
`add` with a `host:<name>` id, text and signed `order`, `replace` with a
built-in id and text, or `remove` with a removable id. Optional
`interpolate=True` expands `{{model}}`, `{{workspace_root}}` and `{{platform}}`.
Use `set_prompt_profile(None)` to clear the edits. Each profile admits 64 edits,
64 KiB of UTF-8 text per edit and 256 KiB total. Replace the profile or all three
permission lists while idle. The next Run uses the new settings.

Both `run` and `stream` accept 1–64 ordered parts. Each image admits up to
5,000,000 bytes of standard base64 data. Declare model support with
`model_capabilities=[{"model": "vision-model", "image_input": True}]`.
A limits-only entry can specify `{"model": "custom", "max_input_tokens": 1000000,
"max_tokens": 32000}`. Each entry needs an image declaration or a nonzero
unsigned 32-bit token limit. Set `max_input_tokens` to the provider's full
context window, as in Anthropic's `/v1/models`. Set `max_tokens` to the maximum
output so the kernel reserves reply space within the window. Omitting it uses
the model or protocol default, which may reserve too little. If only separate
input and output limits are published, use the input limit as the window.
The reply reserve then gives a conservative input budget. Anthropic sends
`max_tokens` in its request. OpenAI-compatible routes use it for the local output reserve.
`describe()` returns `max_input_tokens`, `max_tokens`, `per_result_bytes` and
`per_turn_bytes`.

Set `run_journal_mode="durable_workspace"` to record Runs under `workspace_home`.
The default is `"ephemeral"`. To supply a complete `durable_budget`, pass a dict
of integer byte counts with the keys `hard_bytes`, `soft_bytes`, `input_cap_bytes`,
`provider_request_cap_bytes`, `provider_result_cap_bytes`, `tool_result_cap_bytes`,
`mcp_result_cap_bytes`, `audit_reserve_bytes` and `terminal_reserve_bytes`.

Use `time_context="system"` (default), `"utc_offset"` or `"off"` on either
`run` or `stream`. For a fixed offset, supply `utc_offset_minutes` as an
integer from -840 to 840. The other modes require zero. Add per-Run context
with `context_blocks=[{"label": "Review", "text": "Check the new importer"}]`.

An idle Session exposes `get_goal()`, `set_goal(objective, token_budget=0)`,
`update_goal(objective=..., token_budget=..., action=...)` and `clear_goal()`.
Supply only the fields you want to update. A zero budget removes the cap.
Pass `{"type": "goal_continuation"}` to `run` or `stream` to continue an
active goal with runtime-generated input. Goal counters are Python integers.

`web_search=metacodes.WebSearchBackend(base_url, model=None, api_key=None,
auth_scheme=None)` gives the built-in `WebSearch` tool a search backend of its
own: `base_url` is the full Anthropic Messages endpoint (https, or http on
loopback). With it an OpenAI Chat Completions, Responses, Gemini or Bedrock
Session offers `WebSearch` too, and every search goes to the backend; without
it only an Anthropic Session offers `WebSearch`. On the Session's own origin
`model` and `api_key` may be left out, and the search follows the Session's
model and credential; on another origin both are required. `auth_scheme`
takes the values `set_route`'s `auth_scheme` takes; without it an own key is
sent as `authorization: Bearer`. The Session passes it to AgentCore with
`set_route` right after creation, so it needs `api_key`.
`describe()["web_search"]` reports it without the key. Sub-agents (`Task`,
`Agent`, `TaskBatch`) search at the same backend; without `model` they search
with their own model.

```python
session = runtime.session(
    "gpt-5",
    provider="openai",
    api_key=os.environ["OPENAI_API_KEY"],
    web_search=metacodes.WebSearchBackend(
        "https://search.example.com/v1/messages", model="search-model", api_key=os.environ["SEARCH_API_KEY"]
    ),
)
```

## Tools written in Python

```python
@metacodes.tool(
    description="Look up an order by id.",
    input_schema={"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]},
)
def lookup_order(arguments):
    return {"id": arguments["id"], "status": "shipped"}   # str or anything JSON-serialisable

runtime = metacodes.Runtime(tools=["Read"], host_tools=[lookup_order])
```

An exception inside a tool is returned to the model as an ordinary tool error;
the run goes on. Tools may be called from AgentCore worker threads, in parallel.

Use `raise metacodes.ToolError(text)` to report `metacodes.HOST_FAILED` or
`raise metacodes.ToolError(text, metacodes.HOST_REJECTED)` to report a rejection.
These are the two accepted tool statuses. Both pass the supplied UTF-8 detail
to AgentCore, which reports code `other` to the model. Ordinary exceptions
keep their class-name prefix. Inside a handler,
`metacodes.ToolContext.current()` exposes the native `run_id` and `session_id`.

```python
def export_rows(arguments, sink):
    for row in arguments["rows"]:
        sink.write(row + "\n")

schema = {"type": "object", "properties": {"rows": {"type": "array", "items": {"type": "string"}}},
          "required": ["rows"]}
export = metacodes.stream_tool("export_rows", "Export rows", schema, "text_utf8", export_rows)
runtime = metacodes.Runtime(host_tools=[export])
```

`stream_tool(name, description, input_schema, media_type, handler)` accepts
`text_utf8`, `json` or `binary` for `media_type`. Call `sink.write(data)` on the
synchronous handler's thread with bytes or a UTF-8 string. A failed write
raises an exception. On success, AgentCore commits all chunks as one artifact,
up to 128 MiB. If the full content fits the result budget, the model sees it
inline. Otherwise it receives a receipt with the SHA-256 and length, and can
use `ReadArtifact` to read the full content in ranges.
Raising `ToolError` discards partial output and forwards the same status and
detail as a buffered tool.

On macOS and Linux, load a pinned process tool package with
`Runtime(process_plugins=[{"root": "./review", "layer": "project"}])`.
The SDK resolves the root against the current directory. The layers are
`builtin`, `personal`, `project`, `session` and `managed`. Select the
registered tool name in the Session's `tools` list.

## Events and streaming

```python
for event in session.stream("Fix the failing test"):
    (tag, payload), = event.items()        # e.g. "text_chunk", "tool_start", "usage"
    if tag == "text_chunk":
        print(payload, end="", flush=True)
```

With teamwork preview and `extended_events=True`, the Session's `on_event`
listener can redraw a board from `event["teamwork_snapshot"]` on startup or
`event["teamwork_event"]["snapshot"]` after a change. Call
`session.poll_events()` while idle to deliver worker changes in order.

A Python tool handler can ask who it is serving with
`metacodes.current_tool_context()`: a `ToolContext` with `session_id`, `run_id`
and `job_id`. `job_id` is the background sub-agent job that made the call, and
`None` for a call on the Run's own path. A background sub-agent's call needs
the Session's `background_host_tools=True` (the default).

`session.run(prompt, on_event=callback)` delivers the same events to a
callback. `RunResult.text` is the final answer rebuilt from the
`output_segment_*` events (commentary and discarded output are excluded); the
event vocabulary is listed in
[doc/AGENTCORE_BINARY_ABI.md](../../doc/AGENTCORE_BINARY_ABI.md).
`session.abort(reason)` and `stream.abort(reason)` default to
`metacodes.ABORT_USER_REQUEST`. A synchronous host tool that detects its own
deadline can call `session.abort(metacodes.ABORT_TIMEOUT)` and raise
`metacodes.ToolError("lookup timed out", metacodes.HOST_FAILED)`. The Run
records the tool result and ends with `stop_reason == "aborted"`. The Session
can accept another Run. An unknown reason raises `metacodes.AgentCoreError`
with status `INVALID_ARGUMENT`.

A stream's run starts when you begin iterating the stream, so a stream that is
never iterated never runs, and until then `session.abort()` does nothing to it
and `session.submit()` raises. A stream's `abort()` stops only the run
that stream started and does nothing once that run has ended or when the
session refused to start it. Called before iteration, it ends the stream
`aborted` without starting the run: no events (no `run_state`), `turns` is 0
and `transcript_outcome` is `none`. An abort that arrives after the run
started but before its first request still ends it `aborted` without a
request, after its `run_state` `starting` event.

`session.submit(text, input_id=42)` adds
user input and returns its acceptance sequence. The `input_adopted` event
carries `input_id=42`. IDs are nonzero unsigned 64-bit integers and must be
unique within the run. Omit `input_id` to assign 1 for the first input or
one more than the largest accepted ID. A new run can reuse 42.
Both methods may be called from another thread. Each run executes on its
own thread; Ctrl+C while `run()` waits aborts the run and waits for it to stop.
`session.update_credential(api_key)` replaces the provider key in place, while
idle or during a run, from any thread or from inside a tool or handler: every
request sent afterwards (the run's next turn, a retry) carries it, and a
request already sent keeps the old one. The provider, endpoint and model stay.

Pass `run_id=5` to `run` or `stream` to assign a positive unsigned 64-bit ID.
IDs must increase within each Session. The next automatic ID after 5 is 6.
`RunResult` includes the assigned `run_id`, `checkpoint_outcome` (`none`,
`budget_required`, `budget_exhausted` or `resource_limit`), `durable_usage_bytes`,
`required_checkpoint_bytes` and `compaction_recommended`. The recommendation
becomes true when durable usage reaches the Session's soft budget.

To edit an earlier message and rerun from it, call
`session.rewind_to_user_message(position)` while idle, then `run()` the edited
text. `position` counts the whole history from 1, as
`describe()["conversation"]["message_count"]` does, so a run's own message is
`message_count + 1` read just before it. The message and everything after it
are dropped; files and other effects of the dropped turns stay. A position that
is not a user message, is out of range, or lies behind the compact boundary
raises `AgentCoreError` (`NOT_USER_MESSAGE`, `MESSAGE_POSITION_OUT_OF_RANGE`,
`MESSAGE_POSITION_COMPACTED`) and changes nothing.

A gateway stream sometimes breaks off mid-answer, and a reasoning model has
usually shown thinking by then. Every request is sent again once by itself when
its stream broke off without an answer (a stall, a dropped connection, a stream
that ended before its stop reason) and no tool call had started.
`run(prompt, stream_retry_budget=n)` (and `stream(...)`, 0 to 8, default 0)
lets the run send a request again up to `n` more times, after a started tool
call too; a server's error is never re-sent. Before each retry the run closes the attempt's
`output_segment_end` with disposition `"discarded"` (its text is not part of
`RunResult.text`), emits a `thinking_discarded` event
`{"index", "turn", "group", "bytes"}` when thinking was shown while that
segment was open, and emits `retry_notice` before waiting a cancellable
1000 ms then 3000 ms backoff.

`session.set_run_policy({"request_overrides": {...}})` sets `temperature`,
`top_p`, `prompt_cache_key`, `parallel_tool_calls` and `response_format`. Those
the Session's route leaves out (Anthropic Messages takes none of them) are named
once, before the next run's first request, in a `request_overrides_unsent`
event `{"fields", "protocol", "message"}`; it comes again only when that set
changes. Event tags this package does not know reach `on_event` unchanged.

`session.close()`, and leaving a `with` block, aborts a run that is still going
and waits for it first. That includes a `stream()` the loop stopped early with
`break`. A background sub-agent's Host tool call can still be running after its
Run returned. Its handler runs on a thread of its own, and when `close()` or
`stop_background_work()` stops the background jobs, the package answers every
such call still pending with the tool error `session closing` (or
`background jobs stopped`) instead of waiting for the handler, and answers new
ones the same way until AgentCore returns, as the Node package does. The
handler keeps running, and what it returns is dropped. A stream tool writes on
AgentCore's own callback thread, so its handler is waited for instead. The package handles
AgentCore's `background_host_calls_closing` notice this way itself and does
not pass it to `on_event`. A handler or the Session's `on_event` listener may
call back into the Session meanwhile. While `close()` waits for calls made from
other threads and while AgentCore destroys the Session, which comes after any
active run has returned, those calls raise RuntimeError instead of waiting. A
call already made from another thread, such as `submit()`, `abort()` or
`handoff()`, returns before the Session is destroyed. Neither `close()` nor
`stop_background_work()` can be called from one of the Session's own
callbacks.

`runtime.close()` closes the Sessions and then does the same for calls made on
the Runtime from other threads, such as `request_handoff()`,
`import_session()` or creating a Session: it waits for them, refuses new ones
with RuntimeError, and destroys the Runtime once they have returned. Its
`timeout` applies to each Session and once more to that wait. When one of those
calls opened a new Session, `runtime.close()` raises `AgentCoreError` (`BUSY`)
and the Runtime stays open; call it again to close that Session too.

A Runtime you drop without closing is never collected: it stays alive, with
its Sessions, until the interpreter exits, so a background sub-agent can still
call its Host tools. The Runtimes still open at exit are closed then; a forked
child process leaves its parent's Runtimes alone.

Abort is cooperative, so a tool or `on_ui_request` that blocks keeps
`close()` waiting too. An `on_ui_request` waiting for the thread that is
closing never returns. `close(timeout=seconds)` raises TimeoutError instead,
also when a call made from another thread has not returned, and leaves the
Session open. The abort has been requested by then, so the run
still ends `aborted` once the blocking call returns.

The handle is dropped only once AgentCore has destroyed the Session. If
AgentCore refuses, `close()` raises and the Session stays usable. One of the
Session's own callbacks (its event listener, `on_ui_request`, or a tool
running in its run) cannot close it, since that run could never return:
`close()` raises RuntimeError there. The same holds for the callbacks of a
child Session's run that such a tool started. Opening and closing a different
Session from a tool is fine.

## Permissions

Sessions start in `permission_mode="default"` with the shell disabled. A tool
call that needs approval reaches `on_ui_request`; return an answer or `None`
(no answer means the call is not allowed):

```python
def approve(request):
    if request.kind == "permission" and request.data["tool"]["name"] == "Write":
        return request.allow_once()
    return None

session = runtime.session("…", on_ui_request=approve, allow=["Read"], deny=["Bash(rm *)"])
```

`permission_mode` is `default`, `accept_edits`, `auto`, `dont_ask` or
`full_access`; `shell` is `disabled`, `sandboxed` or `unrestricted`. `allow`,
`ask` and `deny` take rules in the `Tool(specifier)` syntax.

Return `metacodes.UI_CANCELLED` from `on_ui_request` when the user closes a prompt.
Return `metacodes.UI_UNRENDERABLE` when the connected frontend cannot display that request.
A question ends with `InputAborted`. A permission prompt denies that call
with a recoverable explanation, and the Run continues.

## Host-scheduled teams

Use `Runtime(enable_teams=True)` and open the lead with `team={"role": "lead"}`.
Select `TeamCreate` and `SpawnTeammate` in its Session tools. Read
`lead.describe_team()["pending_spawns"]` to get the member name and prompt.
To fulfill a spawn, open a Session in the same workspace home:

```python
import secrets

member = runtime.session(model, workspace_home=home, workspace=workspace,
    tools=["SendMessage"], team={"role": "member", "team_name": team_name,
        "member_name": member_name, "lead_session_id": lead.describe()["session_id"],
        "member_lease": secrets.token_hex(12)})
```

Use a fresh lease per spawn. `member.describe_team()` returns the roster.
After the member sends a message to `team-lead`, `lead.poll_team()` takes the
unread messages as a string suitable for its next Run. An empty inbox or a
member Session returns `None`.
Use `Session.abort_teamwork_interview(run_id)` from another thread to interrupt
an active interview. `Session.list_jobs()["teamwork"]` returns the pending
proposal ID and the liveness of this Session's teamwork workers.

## Knowledge graph

`KgRemember`, `KgRecall` and `KgContext` work through `metacodes-kgd`, a
service the SDK bundle and platform wheels carry with the TinyKG binaries it
runs. Nothing starts it unless the Runtime names it:

```python
with metacodes.Runtime(
    tools=["Read", "KgRemember", "KgRecall", "KgContext"],
    settings={"kg_service_executable": metacodes.kg_service_executable()},
) as runtime:
    ...
```

`metacodes.kg_service_executable()` finds it beside the library the package
loads and returns `None` when it is not there. A Session that names one of these
tools starts the service on first use. The graph lives under the state
directory, and the service keeps running after the Runtime closes, for the next
Runtime with the same state directory.

## Where the native library comes from

Platform wheels carry `libmetask_agentcore` and ripgrep inside the package;
the `Grep` and `Glob` tools use that ripgrep, even when another is on `PATH`,
unless `RG_BIN` names a different one. The Linux and macOS wheels also carry
`metacodes-fs-helper`, which opens files for `Read`, `Write` and `Edit` inside
the sandbox under `shell="sandboxed"`. The library finds it in the package;
`PATH`, project files and the working directory never select it, and
`METACODES_SANDBOX_HELPER` names a different one by absolute path. Windows has
no sandbox backend, so its wheels carry no helper and refuse
`shell="sandboxed"`.
Otherwise the package looks, in order, at `Runtime(library=...)`,
`METACODES_AGENTCORE_LIB`, `METACODES_AGENTCORE_SDK/lib`, and the SDK from an
existing upstream CLI install under `~/.local/opt/metacodes` or
`~/.local/opt/metacodes-dev`. To use a standalone SDK archive, set
`METACODES_AGENTCORE_SDK` to the extracted bundle directory.
`metacodes.candidate_library_paths()` prints the list. The
package refuses any library whose ABI revision differs from the one it was
written for (`metacodes.ABI_REVISION`).

## Building and testing

```sh
zig build agentcore:bundle -Dtarget=aarch64-macos -Doptimize=ReleaseSafe
python3 sdk/python/build_wheel.py --bundle zig-out/agentcore/<resolved target> --out dist/
METACODES_AGENTCORE_LIB=zig-out/agentcore/<resolved target>/lib/libmetask_agentcore.dylib \
  python3 -m unittest discover -s sdk/python/tests
```

The tests drive the real library against a scripted local mock provider; no
network, no API key. Without a library they skip, unless
`METACODES_PY_SDK_REQUIRE_LIB=1`.

## Status

Experimental, like the AgentCore ABI it wraps: the package pins one exact ABI
revision and follows it. Not yet published to PyPI; build the wheel as above.
The [coverage manifest](abi-coverage.json) records the remaining Python gaps.
MCP needs a connector that retains connections across ctypes callbacks, handles
cancellation and streams tool results. Manual compaction, skills and checkpoint
transfer also have outstanding ownership or I/O requirements.
