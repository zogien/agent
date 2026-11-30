# AgentCore changelog

AgentCore's version is declared in `build.zig.zon`. The
[upstream release ledger](agentcore-releases.json) records historical ABI
revisions and the MetaCodes releases that carried them. The
[MetaCodes changelog](doc/history/METACODES_CHANGELOG.md) records the former
application releases.

Note a change a Host can see under `## Unreleased`, in `### Added`, `### Changed`,
`### Deprecated`, `### Removed`, `### Fixed` or `### Security`, and what a Host
must do about it under `### Migration`.

## Unreleased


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

## 0.14.0 — 2026-11-28

### Added

- **`METACODES_NO_KEYBOARD_ENHANCEMENT` keeps the TUI's keyboard protocol
  off.** Set to any value, it stops the interactive TUI from turning on the
  Kitty keyboard protocol and xterm modifyOtherKeys in any terminal, and from
  asking a terminal it does not recognize about them at startup. Starting,
  being stopped and continued, handing the terminal to `$EDITOR` and leaving
  then send neither their on nor their off sequences. It is the way out for a
  terminal or multiplexer that garbles keys with the protocol on; where the
  protocol was what made Shift+Enter a newline, end the line with `\` and
  press Enter, or bind Shift+Enter to `ESC CR`. `/doctor` shows whether the
  protocol is on and why, and `/terminal-setup` names the variable when it is
  set ([TERMINAL_SETUP.md](doc/TERMINAL_SETUP.md#turning-the-keyboard-protocol-off)).

- **Background Bash jobs can get a time limit and a stuck-prompt notice**
  (preview feature `background_watchdog`, off by default). With
  `--preview=background_watchdog`, a `run_in_background` job stops when it
  reaches its `timeout` (default 30 minutes, at most 2 hours; a command moved
  to the background after 15s gets the default), and its notification says it
  was stopped at its time limit. A background job whose output has not grown
  for 45s and ends in a prompt such as `[y/N]` or `Password:` produces one
  `running` notification that suggests KillShell and a non-interactive re-run;
  like every job notification it carries no output bytes. With the feature
  off, the Bash tool and its jobs behave as before.

- **Ctrl+Z stops metacodes, and `fg` brings it back.** metacodes first hands
  the terminal back (bracketed paste, the keyboard protocol and mouse
  reporting off, line editing on) and stops itself, as programs started from
  a shell do; when it continues it turns its modes on again and draws its
  prompt again, at the prompt and during a reply. Windows is unchanged.

- **`monitor_events` preview: Monitor pushes events instead of being
  polled.** With `--preview=monitor_events`, each batch of the monitored
  command's stdout lines reaches the model as a `<task-notification>` event at
  the next turn boundary, or wakes the end-of-turn wait, so the model keeps
  working instead of polling `BashOutput`. Events are rate-limited (a bucket
  of 10, one more every 2 s, with a suppressed-count line; 30 s over the limit
  stops the monitor), lines are cut at 500 bytes and events at 3000. The
  schema gains `timeout_ms` (default 5 minutes, at most 1 hour), after which
  the monitor is killed with one re-arm notice; its exit gives a final
  notice. Event text is XML-escaped and labelled as command output, not
  instructions. Off by default; with it off Monitor is unchanged
  ([API.md](doc/API.md#preview-features)).
- **`/status` shows what the session runs on.** The model, its provider,
  route (channel and wire) and endpoint, where its credential comes from,
  the reasoning level, and about how much of the context window the
  conversation fills (the provider's measured prompt tokens of the last
  request plus an estimate of the messages since); `not set` when the
  session has no model.

- **Bench has a 监控 page for the execution machine.** It shows the machine's
  CPU, load, memory, disks and network rate, whether Docker Hub, ghcr.io,
  GitHub, PyPI, Hugging Face, astral.sh and every configured mirror answer
  from there and how fast, Docker's images, containers and build cache with
  their reclaimable size, and how often downloads were served from a cache:
  the apt cache, the download cache and, for task images, Docker's local image
  store. `metacodes bench monitor [--executor NAME] [--json]` prints the same
  snapshot, and `GET /api/monitor` serves it. Nothing is installed on the
  machine: each reading runs one read-only script over the existing SSH access.
  The page's 镜像源 block edits an SSH executor's mirror settings
  (`pypi_index`, `docker_mirrors`, `ghcr_mirror`, every `container_mirrors`
  key and `download_cache`): a save is validated by the parser that reads
  `workbench.json`, keeps a backup of the file, probes the new addresses at
  once, and each row says when it takes effect and whether setup has to run
  again.
- **Bench prepares each task shortly before its turn and shows what its time
  is made of.** Inside a run, trials now take their slots in the order they
  were queued, and the next wave of waiting trials pulls or builds its task
  image ahead of time (the local image store first, the registry only when
  the image is missing, up to 3 tries). A trial that is ready before its turn
  starts at once; one whose turn comes first keeps preparing in its slot. The
  task page's 耗时 panel and the job page's 时间分段 bar show 预准备, 就绪等待
  and 开始后准备 before Harbor's own phases, with the time spent queued shown
  apart, and list the images preparation found, pulled or built. A failed
  preparation is recorded beside the trial and never decides its result; the
  wait after it is shown as 准备失败后等待, not as ready.
- **Bench executors can cache what task containers download.**
  `"download_cache": true` on an SSH executor makes `metacodes bench setup`
  run `metacodes-download-cache` on the executor, and every run's task
  containers then fetch PyPI, npm, Go, conda and rustup packages and GitHub
  release assets (uv, uv's Python) through it: a file is downloaded from the
  `container_mirrors` mirror once and served from the executor afterwards,
  concurrent trials share one download, and index pages are served from the
  stored copy when the mirror is down. `GET <metrics_bind>:3143/_stats`
  reports hits, misses and bytes per kind. apt keeps its apt-cacher-ng
  cache; Hugging Face, Docker images and git traffic are not behind it.

- **Bench task containers can take GitHub release and Hugging Face mirrors.**
  `container_mirrors` on an SSH executor accepts `github` (a URL standing for
  `https://github.com`, such as `https://gh-proxy.com/https://github.com`)
  and `hf`. A run's task containers then get `UV_INSTALLER_GITHUB_BASE_URL`
  and `UV_PYTHON_INSTALL_MIRROR`, so the uv binary and the Python a
  verifier's `uvx` downloads come from the mirror, and `HF_ENDPOINT`. Git
  traffic and Docker Hub images are not redirected.

- **Bench reruns invalid tasks, and can do it automatically.** The profile
  page's 重跑未通过的题 is now 重跑无效的题: it picks the tasks whose latest
  attempts include an invalid one (network or environment failures), not the
  ones the model failed. Turning on 自动重跑无效的题 on a profile queues a
  finished dataset's invalid tasks again, at most two rounds per dataset.

- **Dragging over text in the TUI can copy it.** Put `"mouse": true` in
  `<state root>/config.json` and, on macOS and Linux, the interactive TUI
  reports the mouse; releasing a left-button drag copies the text under it
  through OSC 52 (and `pbcopy` in a local macOS session), like Claude Code's
  fullscreen mode. The prompt says where it went: `Copied to clipboard` when
  `pbcopy` took it, `Sent to the terminal's clipboard` when OSC 52 was the
  only way, and inside a tmux that keeps programs' OSC 52 to itself `tmux did
  not pass it on: set-clipboard on`. While it is on, the wheel does not
  scroll the terminal's scrollback, at the prompt or during a reply, and the
  terminal's own selection needs the key that skips mouse reporting: Shift
  in most terminals, Option in iTerm2, and in VS Code and Cursor on macOS
  Option once `terminal.integrated.macOptionClickForcesSelection` is on.
  Apple documents no such key for Terminal; turn mouse reporting off there
  with ⌘R. Without the setting the TUI leaves the mouse to the terminal, so
  the wheel scrolls the scrollback and the terminal's own selection works as
  before. `METACODES_NO_MOUSE` (any value) keeps mouse reporting off even
  with the setting, and Windows and GNU screen never turn it on
  ([Terminal setup](doc/TERMINAL_SETUP.md#selecting-text-with-the-mouse)).
- **File references in replies open with Cmd/Ctrl+click.** The TUI renders a
  Markdown link (`[notes.txt](/abs/notes.txt)`, `[x](src/a.zig:42)`,
  `[docs](https://…)`) as an underlined OSC 8 hyperlink showing only its
  label, and an inline code span that reads as a file reference
  (`src/repl/render.zig:42`, `/etc/hosts`) keeps its look but becomes
  clickable. Relative paths resolve against the working directory and the
  `:line[:col]` suffix is dropped from the `file://` URL. Terminals without
  OSC 8 show the same text.

- **WorkBuddy suites run with the profile's run gates.** A bench profile's
  Lean-modelled run gates now reach the WorkBuddy suites too: the workbench
  passes them as harness parameters and the overlay turns each into its
  metacodes flag. Preview features still run on Harbor suites only, and the
  profile page names what a WorkBuddy dataset left out. Reinstall the overlay
  (`python3 -m scripts.eval.workbuddy.install_overlay <checkout>`) on every
  WorkBuddy checkout; the bench node protocol is now 9, so rerun
  `metacodes bench setup --executor <name>`.

- **Models can be priced in config.json, and bench runs use OpenRouter
  prices.** `model_prices` in `~/.metacodes/config.json` prices a model in
  USD per million tokens; every cost meter (the session cost, evaluation
  budgets, the isolated verifier, the Teamwork ledger) charges it before the
  built-in table, whose Sonnet fallback overstates most open models 20–100×.
  A bench run looks its model up in OpenRouter's catalog (cached for a day),
  records the price on the run and writes it into the trial's config, so
  Teamwork budgets and verifier caps mean real dollars. `"model_prices":
  "off"` in workbench.json skips the lookup; the bench node protocol is now 7.

- **A directory can be left without a default** (part of #489). With
  `"global_default": false` at the top level of `config.json`, the `/model`
  default, a Metask sign-in and `.env`'s choice (levels 4 to 6 of the startup
  order) decide for no directory: a start uses what it names (`--provider`,
  `--offer`, `--preset`, `--api-key`, `METACODES_PROVIDER` or
  `METACODES_PRESET` in the shell) or the preset its directory remembers. In a
  directory that remembers none, the TUI opens without a model, and a message
  gets a red note naming `/model`, the presets and the `directory_presets`
  entry to add; `-p`, `serve` and `--web` stop with exit code 2 before any
  request. So an unfamiliar repository uses no account until one is chosen for
  it. Keys and sign-ins still serve the route that is chosen; `/logout` leaves
  the session without a model instead of switching to `.env`'s choice, and
  `metacodes login status` marks the levels left out. A value that is not a
  boolean fails to load with `InvalidGlobalDefault`; a malformed preset does
  not hide the setting ([LOCAL_CONFIG.md](doc/LOCAL_CONFIG.md#presets)).

- **Teamwork trials no longer stop at permission prompts.** `teamwork run`
  has no `--permission`, so its verifier asked for each command and, with
  nobody to answer, the audit ended unavailable and nothing merged. A
  teamwork trial now writes user-level allow rules for the built-in tools in
  its disposable container, as a headless trial runs with
  `bypassPermissions`.

- **Teamwork trials get a cap that lasts.** The dollar cap now follows the
  difficulty at easy $20, medium $40, hard $80 (otherwise $40), since the
  ledger charges models without their own price at the Sonnet fallback
  rates; a run that spends its budget is scored instead of counted invalid,
  and the run directory (ledger, seat logs, no worktrees) is kept with the
  trial as `teamwork-run/`.

- **A bench profile can measure teamwork.** The `teamwork` preview feature
  runs each Harbor task through `metacodes teamwork run`: task containers get
  the permissions bubblewrap needs, a directory without a commit gets a
  snapshot commit, the dollar cap follows the task's difficulty and the
  agent timeout triples. A run in which no implementer seat finished counts
  as invalid. It runs alone and only on an SSH executor whose entry sets
  `teamwork_privileged: true`: the container permissions are close to a
  privileged container, so only for a disposable node without credentials.
  The bench node protocol is now 4 (rerun `metacodes bench setup --executor
  <name>`).

- **A bench profile runs several models at once.** The 评测 page selects
  several models (`models` in `POST /api/profiles/run`), queuing every
  dataset once per model, and the profile page compares the models' latest
  results side by side.

- **The bench workbench shows public leaderboards next to our runs.** A
  榜单 page lists, per suite, results other harnesses and models published
  (FrontierHarness Eval v1.1 per model, Terminal-Bench 2.0/2.1, EvalPlus,
  Vals.ai and MathArena AIME, LiveMathBench, WorkBuddy-Bench, GAIA2,
  ALFWorld) with their sources, and ranks this workbench's finished jobs among
  them. Boards with costs add a pass-rate/cost scatter with the cost-pass
  frontier; hovering a point or row shows what it beats.
- **The bench workbench reports FrontierHarness-style statistics.** Every
  summary adds the pass rate's 95% interval, tasks solved at least once, cost
  per task (per-task mean, then mean over tasks) and per pass, the share of
  cost spent on runs that did not pass, cache hit rate and turns per pass. The
  compare page lists them per job and marks the jobs on the cost-pass
  frontier.
- **Bench task containers can use package mirrors and a shared apt cache.**
  `container_mirrors` on an SSH executor (`apt`, `pypi`, `conda`, `go`,
  `rustup`, `npm`) reaches every run's task containers through a Harbor
  compose overlay. With `apt`, `bench setup` runs apt-cacher-ng on the
  executor's Docker gateway (port 3142) with that mirror as its Debian and
  Ubuntu backend, so packages that trials and verifiers install are
  downloaded once per executor.

- **Bench batches can be renamed and copied.** A batch page has 重命名
  (`POST /api/batch/rename`) and 复制为新批次, which fills the 新建 page with
  the batch's version, datasets, tasks and settings. The overview's batch list
  copies, stops and deletes a batch in place, stopping asks for confirmation,
  and the 新建 form keeps what was typed across a refresh.

- **`metacodes bench pull` prepares a suite's task environments.** It pulls
  the `docker_image` of each selected task and builds the environment of
  every task without one, the same way Harbor builds it, on the chosen
  executor, with retries (`--dry-run` only lists what is not ready). Harbor's
  own build then comes from the build cache, so a flaky registry or package
  index no longer turns batch trials into invalid environment failures.

- **A bench batch can switch on advanced features.** The 新建 page of the
  bench workbench has a 高级功能 section: the Lean-modelled run gates
  (`--verification-final-gate`, `--requirement-ledger`, `--test-integrity`,
  `--delivery-cadence`, `--stall-gate`) and the preview features
  `execute_code`, `comment_guard` and `harnessmm`, all off by default. Every
  trial of the batch runs with the ticked flags, and the batch page lists them.
  `POST /api/batches` and `POST /api/runs` take them as `features`.
  The bench node protocol is now 2: rerun `metacodes bench setup --executor
  <name>` for each SSH executor.

- **An interactive start offers a newer release.** Like Codex, `metacodes`
  started as the TUI from a release install checks for a newer release in the
  background at most once a day, and on a later start offers it: update now
  (runs `metacodes update`, then exits so the new version starts next), skip,
  or skip until the next version. `-p`, `serve`, `--web`, teammates and
  development installs never check; `METACODES_NO_UPDATE_CHECK=1` or
  `METACODES_NO_PROBE=1` turns it off. The state is
  `<state root>/update-check.json`.

- **`metacodes mcp add`, `mcp add-json` and `mcp remove`.** Install an MCP
  server from the command line: `mcp add <name> <url>` (or `-- <command>
  [<arg>...]` for a stdio server) writes it into `mcpServers` of
  `<state root>/config.json`, changing only that member, atomically and with
  mode 0600. Claude Code's and Codex's spellings of the command work too. An
  entry no session could use is refused; a configured name needs `--force`.
  After writing, `add` connects the server once and says what it found (for a
  401, the `mcp login` command). `remove` also forgets the server's stored
  login. `mcp list` now checks each server (`--no-check` skips it) and says
  `auth: not logged in` instead of `auth: none`.

- **Skills can be added, edited and removed while a session runs.** Before
  each request of a top-level Run the session checks its Skill roots and each
  Skill's `SKILL.md`; when one changed it reads the Skills again, so a new
  Skill can be activated, an edited one runs its new `SKILL.md` and a removed
  one is refused, with no restart. The listings in the system prompt and the
  `Skill` tool do not change, so the prompt cache holds; a system reminder
  tells the model which Skills are new, gone or changed. A session that
  started without Skills gains the `Skill` tool with the first one. Plugin
  Skills are not watched.

- **MCP servers can be added, changed and removed while a session runs.**
  Before each request of a top-level Run, the ones after a tool batch inside a
  Run included, the session checks the files its MCP configuration comes from
  and the stored logins. A server added or changed (by `metacodes mcp add`, an
  edit, another program) connects, one that needed a login connects once
  `metacodes mcp login` has stored a new one, a removed one is disconnected,
  and a server that announces `notifications/tools/list_changed` has its tools
  read again: no restart, no `/mcp reconnect`. The system prompt and the tool
  schemas already sent stay as they were, so the prompt cache holds; the model
  learns from a system reminder that lists the new and the gone tools and what
  happened to each server, told again after compaction and never twice. A
  server defined inside the working directories (the current directory,
  `--add-dir` directories, the sandbox's `allowWrite`) is not connected
  automatically, since a command the session ran could have written it:
  `/mcp reconnect [<name>]` connects it, and restarts a named server. A
  reconnect rebuilds nothing, runs while background agents or teammates run,
  and Esc or Ctrl+C cancels it.

- **Teamwork launches its own Manager.** Configure `seats.manager` as a
  `claude_code` seat with a top-level `manager_budget_usd` and `teamwork run`,
  `resume` and `/teamwork` start that Manager CLI themselves. It runs in the
  sandbox with only its seat directory writable and only the teamwork MCP
  tools allowed; the controller that reviews, audits and merges stays in the
  metacodes process. Its allowance is held in the run's budget before it
  starts and settled by its reported cost; a Manager stopped without a report
  is charged the whole allowance, and a crash never grants it twice. Cancel or
  an exhausted budget stops the Manager and the workers without merging, once
  the Manager's relay has read the replies already written (the cancel answer
  included) or after waiting at most 2 s, and the Manager dies with its
  controller. MCP snapshots now report
  `budget.held_usd` and `budget.manager` (`none`, `run_ledger`, or
  `outside_ledger` for a `teamwork mcp` client, whose spend the cap does not
  include).

- **Teamwork progress.** A teamwork run reports every seat status change and
  phase change with a snapshot of the run: the REPL draws a panel above the
  input box (goal, `N/M done · $spent / $cap`, one line per seat with its
  harness) and `/teamwork status` prints the same summary; the interviewer
  shows `needs_you` while the approval prompt waits. `teamwork run|resume
  --events` writes `teamwork.snapshot` and `teamwork.event` wire lines to
  stdout, and Zig hosts subscribe through `teamwork_runtime.Deps.observer`.
- **`update --check` names the sessions that would block the update.** When
  an update or repair is available, `--check` now scans the install's
  processes as a real run does, without refusing or signalling anything: it
  lists the sessions running from the install and says the update would be
  refused until they exit, and names the TinyKG service pids a real run would
  stop. `--json` carries them in the new `sessions` and `services` arrays;
  `running_sessions` and `stopped_services` still record what a real run did
  and stay empty under `--check`. The exit code stays 3 (#646).

### Changed

- **The TUI no longer offers `/vim`.** It is gone from the slash menu,
  completion and `/help`, and typing it reports an unknown command like any
  other mistyped name. Web and daemon hosts that send `/vim` through
  `POST /command` are not affected.

- **`/login` marks an unofficial sign-in in its list.** ChatGPT's sign-in
  said it is unofficial only once it started; its entry in the `/login`
  list now reads `ChatGPT (Codex) · browser sign-in · unofficial`.

- **`/login` scrolls its provider list.** Past the 12 providers it shows at
  once, the list said `N more not shown: /login <provider> (…)`, and ↑/↓
  stopped at the twelfth. ↑/↓ now scroll the rest into view, with `↑ N
  more` and `↓ N more` for what lies past either end, and Esc from a
  provider's page returns to it in the list. Only providers past the 64 a
  dialog holds are still counted under the list.

- **A first start says where to begin.** With nothing set up, the terminal
  UI showed only `not set — /login, or configure .env` in its banner; the
  path of this install's `.env` and the guide came only once a message was
  refused. It now says under the banner, before anything is typed: `To
  start: /login signs in to Metask, or put your own provider key in
  <state root>/.env and restart.` and the guide's address.

- **API failure notices are in English.** The line under `API request
  failed` mixed Chinese into an English screen, e.g. `HTTP 429(重试 4 次后放弃):
  …`. It now reads `HTTP 429 (gave up after 4 attempts): …`, and the named
  failures are `Connection setup failed`, `Connection failed`,
  `Response head timeout`, `Response body timeout`, `Connection dead`,
  `Endpoint redirect`, `API error frame` and `Incomplete stream`, with English
  details. The number is the requests sent, the first one included. The
  headless `--resume-response` errors are in English too.

- Removed the Glob and Grep built-in tools from the CLI
  and AgentCore. Embedded hosts that explicitly select them must update
  their tool lists. Use Bash for filename and text searches. The CLI keeps
  CodeMap for source outlines and FindSymbol for locating definitions; both
  load their parameter schemas through ToolSearch when needed.

- **Ctrl+Enter starts a new line, as Shift+Enter does.** In terminals that
  report it apart from Enter (the Kitty keyboard protocol's `CSI 13;5 u`,
  xterm's `CSI 27;5;13 ~`) it did nothing; a terminal that sends Enter for it
  still submits.

- **The lower packages are separate Zig modules under `packages/`.** `base`,
  `ai`, `kernel`, `guard`, `coding`, `session` and `teamwork` moved from
  `src/` to `packages/<package>/src/` and are the named modules
  `metacodes-<package>`; `src/` keeps `lib.zig` and `internal.zig`. Nothing
  changes for a consumer: `metacodes-core` is still rooted at `src/lib.zig`
  and its Zig API snapshot is byte-identical, as are the C ABI, `agentcore.h`,
  event JSON, stream-json, request bytes, transcripts and CLI output. Inside
  the repository a file names another package's file through its module,
  `@import("metacodes-base").util.log`, and a relative import can no longer
  leave its package. `layer_baseline.zon` is empty: 0 upward imports, 0 deep
  imports (from 1815), 0 package cycles and 0 wide module roots. Each package
  has its own test step (`zig build test:base` ... `test:teamwork`), and
  `zig build test:lib` runs one sharded binary per package.

- **The TUI folds a model's thinking into one line.** Thinking was printed
  into the conversation as if it were the answer. It now scrolls, dim, in
  the live area above the spinner (its last three lines), and when the
  answer or a tool call starts it leaves one dim line in its place,
  `✻ Thought for 12s`. A reply that only thinks keeps that line too, and a
  resumed session shows `✻ Thought`. Ctrl+X Ctrl+O shows the whole thinking;
  it used to stop after three lines. Line mode and `-p` do not change.

- **Zig source API: tool-result reduction moved out of `Conversation`, and
  the packages no longer form a cycle.** `Conversation.microcompactToolResults`,
  `microcompactToolResultsByRecentResults`, `truncateLargeToolResults` and
  `trimDeliveredImageBytes` are now `result_projection` functions that take the
  `*Conversation` first: `conv.truncateLargeToolResults(n)` becomes
  `result_projection.truncateLargeToolResults(&conv, n)`. `Conversation` gains
  `clearToolResultLocked`, `replaceToolResultContentLocked` and a public
  `activeImageBytesLocked`, called between `lockSnapshot` and `unlockSnapshot`.
  `file_change.Collector` is now `tool_exec.Collector`, unchanged. The pure
  data types of `file_reference` (`Locator`, `Range`, `Position`,
  `FileReference`, `LocatorKind`) are defined in `tools/observation.zig`;
  `file_reference` keeps them as aliases, so existing names still resolve, and
  `resolveFileTarget` / `classifyPath` keep their signatures.
  The C ABI, `agentcore.h`, the ABI revision, event JSON, stream-json, request
  bytes and transcripts are unchanged; AgentCore consumers are not affected.
  `layer:check` now reports 0 upward imports and 0 package cycles.

- **Bench concurrency is set only on the profile page.** The 评测 page no
  longer has a 并发数 field and `POST /api/profiles/run` no longer takes
  `concurrency`. A profile has one concurrency (10 when it is created); its
  page can change it whether or not it is running, and every dataset queued on
  it runs at it, reruns included. A profile saved earlier keeps its latest
  dataset's value. `bench run` on the CLI still takes `--concurrency`.

- **List hints name only keys a laptop has.** The position line under a
  long `/model` list or slash menu reads `[12/315] · type to filter` instead
  of also naming PgUp/PgDn and Home/End, which most laptop keyboards reach
  only through Fn. The keys still work, and the `?` shortcuts now list them
  (`pgup / pgdn, home / end in lists`).

- **The banner calls `/model`'s lasting choice by the name the picker uses.**
  With keys of several providers in `.env` and none named, the notice under
  the banner (and the `-p` refusal) said "Tab there applies it to every
  future session", while the picker's header calls that choice "from now
  on". It now says `press Tab there for "from now on" to keep it`.

- **`/model` lists only the region a stored key works in.** GLM Coding Plan,
  Kimi, Kimi Code, MiniMax and Qwen each run a China and a Global site, and
  a key works on the site it was made on. A key `/login` stored records that
  page, yet the picker listed every model's routes on both sites
  (`cn-anthropic`, `global-openai`, …), half of which the key cannot use. It
  now lists only the routes of the key's site; a key from the environment or
  `.env`, whose site is not known, still lists both.

- **`/model` lists one route per site.** A model a provider serves on its
  China and Global sites over two wires each (Kimi Code's `cn-responses`,
  `cn-chat`, `global-responses`, `global-chat`) listed four routes under it.
  It lists one per site: the route in use there, else the site's first.
  With the cursor on a site's route, that site's other wires are listed
  under it, and a second account on a site is still a route of its own.

- **A long OpenRouter list opens on the models you would pick.** `/model`
  listed all of OpenRouter's 300-odd models in one list. A provider listing
  more than 40 models that marks its own latest ones (OpenRouter's
  `~vendor/…-latest` ids, such as `~anthropic/claude-sonnet-latest`) now
  opens on the model in use and those, with the rest folded under `All
  models · N more`. Enter there shows them grouped by vendor, and Esc folds
  them again. Typing still searches every model.

- **Bench profiles replace batches.** A profile (评测配置) is one frozen
  metacodes version with a fixed set of advanced features, and every run
  belongs to one; the same version with the same features is always the same
  profile. Runs are queued on a profile as often as wanted
  (`POST /api/profiles/run`, 再次运行, 重跑未通过的题), and a rerun of a task
  replaces its earlier result in the profile's view. The 评测 page ticks the
  Lean run gates by default and leaves the preview features off; WorkBuddy
  datasets of a profile run without its features. `bench run` runs on the
  profile of the configured bundle with the same default features. Existing batches are merged
  into the profiles of their version and features when the service starts;
  the evaluation database moves to schema v4 (`profiles` replaces `batches`).
  `/api/batches` and `/api/batch/*` are gone.

- **The CLI tells the model which command it is.** The environment section of
  the system prompt names the command that started the session (the launcher
  name, `metacodes-dev` for a side-by-side install), says that `metacode` and
  other similarly named programs are different products, and how MCP servers
  are added, logged in to and loaded. A session asked to install an MCP server
  had run another product's CLI, whose login metacodes cannot use. The `mcp`
  subcommand's hints, and `/mcp`'s, name the same command.

- **ToolSearch and unknown `mcp__` tools name servers that changed after the
  session started.** Besides the servers that did not connect (and the ones
  still connecting), the result reads the configuration again and names a
  server added since the session last read it, which is connected before the
  next request.

- **MCP servers configured for Metacode are found too.** `~/.metacode/config.toml`
  `[mcp_servers]` (Codex format) is read as the lowest-precedence source, after
  Codex's; `"mcpImport": {"metacode": false}` in `<state root>/config.json`
  turns it off. Its stdio servers start with every session, as Codex's do.

- **`metacodes mcp login` succeeds only when the server takes the token.** The
  new token is tried with one authenticated request before it is stored; a
  401/403 fails the login, stores nothing and prints the server's answer with
  the scope requested and granted. Registration and token errors print the
  authorization server's `error`/`error_description`.

- **A configured MCP server that did not connect is reported** to the model
  (ToolSearch misses and calls to its tools name it, its cause and the fix), on
  stderr by `-p`, and in `--json` as `mcp_unavailable`.

- **Reading a credential store from Bash always asks.** A command that runs
  `security find-generic-password`/`find-internet-password`/`dump-keychain`/
  `export`, a `security` subcommand the shell computes, or `secret-tool`
  prompts even under an allow rule for `Bash` or in `bypassPermissions`,
  however it is quoted or escaped; a deny rule still denies.

- **A `--web` or `serve` session queues at most 64 messages and commands**
  (#447). Before, its queue had no bound: a client could line up any number
  of turns, each one a provider request. A `POST /message`, `POST /command`
  or UDS `message` beyond 64 is refused and queues nothing, over HTTP with
  `429 {"error":"queue full","max_queued":64}`, over the UDS with
  `{"ok":false,"error":"queue full","max_queued":64}`. Messages and commands
  count together and the turn in progress does not count, as in
  `SessionHost` (`max_queued`). `GET /state` reports `queued` and
  `max_queued`.

### Fixed

- **A dialog that opens while you type no longer takes your keys as its
  answer.** The permission and AskUserQuestion dialogs acted on the first
  key after they were drawn, so the next letter of a message being typed
  during a reply answered them (`a` is "Yes, always"), and so did a paste
  the terminal sent without bracketed paste markers. They now take an
  answer only after 400 ms without input, counted from when they open:
  keys typed on while they wait are dropped, a key that arrives together
  with more input is handled as a paste, and Ctrl+C (and Esc in a
  question) still refuses or cancels at once.

- **A process teammate starts on the task it was given.** `Task` with a
  teammate name under `--teammate-mode process` started the teammate
  without its prompt: the teammate came online and waited until the lead
  sent it a message. The prompt now goes to the teammate's inbox from the
  lead as soon as it is started, the way a message from the lead does.

- **A process teammate runs on the lead's route.** A teammate started with
  `--teammate-mode process` chose its route again in its own worktree: it
  could land on another provider or model than the lead, without the lead's
  reasoning effort, and with `"global_default": false` in `config.json` it
  stopped before its first request. The lead now names the route it is on
  when it starts the teammate (`--provider`, `--channel`, `--model` and, when
  set, `--reasoning-effort`), including a route it moved to with `/model`.

- **Leaving metacodes puts the window title back.** The TUI cleared the
  title on exit. It now saves the terminal's title when it starts
  (`CSI 22;0 t`) and restores it on exit (`CSI 23;0 t`); a terminal without
  a title stack is left with an empty title as before, and with
  `METACODES_NO_TERMINAL_TITLE` set the title is not touched at all.

- **A dumb terminal gets the line mode.** With `TERM=dumb` the TUI drew its
  input box, spinner and window title with control sequences such a terminal
  prints as text. It now reads a line at a time behind `> `, as when its
  input is a pipe, and sends no cursor movements, titles or terminal modes.

- **A teammate's report is no longer shown as if the user had typed it.**
  A report the lead's inbox brought in, between turns or while the lead sat
  idle at the prompt, started the lead's next turn as it should, but was
  echoed into the conversation as `❯ <teammate-status …>` or
  `❯ <teammate-message …>`, like a prompt the user had written. It still
  starts that turn and reaches the model unchanged; only what the user
  queued during a reply is echoed now.

- **Closing `/model` with no model set no longer names one.** Esc or Ctrl+C
  in the picker of a session that has no model said `kept
  claude-sonnet-4-20250514`, the placeholder the clients are built with; it
  says `no model set`.

- **Ctrl+C during a reply closes an open `/model` first.** With the picker
  open over a running reply, Ctrl+C interrupted the reply and cleared the
  queued draft while the picker stayed open. It now closes the picker, as it
  already did at the prompt (#607); the next Ctrl+C interrupts the reply.
  Ctrl+D is still never taken by the picker.

- **`/login metask` without the TUI moves the session to the new
  sign-in.** With standard input not a terminal, `/login metask` stored a
  second Metask sign-in and revoked the first (#561), but the session went
  on sending the first sign-in's token, which Metask then refused. When the
  new sign-in is for the gateway the session runs on, the session now lets
  go of the sign-in it held and the next turn sends the new one; when it is
  for another gateway, `/login` says so and points to `/model` or a restart.

- **`/model` says how to sign in to ChatGPT.** A route that needs ChatGPT's
  sign-in, reached without it (a stored default after `/logout
  chatgpt-codex`), showed `chatgpt-codex not configured` and only the
  `.env` guide. It now says `Sign in: /login chatgpt-codex`, as it does for
  Metask and OpenRouter; a custom provider that declares its own OAuth
  client gets the same pointer.

- **`/logout` names the preset it moves onto, and the key a preset lacks.**
  Signing out of Metask moves the session to what `.env` chooses; for a
  preset the line said only `Switched to DeepSeek (from .env) ·
  deepseek-v4-pro`, and now reads `Switched to the preset fast (from .env):
  DeepSeek · deepseek-v4-pro`. When the preset's provider has no key the
  session was left without a model under a generic `/login, or configure
  .env`; it now says `No model is set up now: the preset fast needs a key
  for DeepSeek.` and where the key goes (`/login deepseek`, or the variable
  in this install's `.env`).

- **Choosing a model for every future session in `/model` makes it this
  session's current route too.** The route the session started on stayed
  recorded as the session's own choice, which outranks the default, so
  `/model` and `/providers` went on marking the old route as current and the
  token refresh at the start of a turn went on following it, while the
  session already ran on the new route; a `/resume` brought the old choice
  back. A pick for every future session now clears the session's own choice,
  live and in its saved state, and the route the session started on is not
  put back over it later.

- **A teammate's report reaches an idle team lead without a key press.**
  When a teammate finished while the lead's prompt was waiting for input,
  its report sat in the lead's inbox until the user pressed Enter. The idle
  prompt now picks it up within a fifth of a second and starts the lead's
  next turn with it, under the same conditions as a scheduled prompt that
  falls due: a model is set up and the box is empty, so a draft being typed
  is never interrupted.

- **Picking the current model again no longer drops the compaction a
  switch queued.** A switch to a model with a smaller context window queues a
  compaction for the next turn. Choosing the same model again in `/model`
  before that turn, or a `/login` that binds the session's route again,
  cleared it, and the next request carried a conversation sized for the
  larger window; a further switch to a model between the two windows cleared
  it too. Every switch before the next turn is now measured against the
  model the conversation was last sized for: switching back to it clears the
  compaction, and any narrower one keeps it.

- **`providers` shows and forgets what a removed provider left behind, and
  fails when it cannot remove it.** `providers list` also lists an id that
  has only a stored key (`keys/<id>.json`) or login (`oauth/<id>.json`)
  left, with where each one is, and `logout --provider <id>` forgets them
  for an id with no definition instead of answering `unknown provider`; with
  no definition to name a revocation endpoint, the login is not revoked at
  the server, and it says so. `providers remove`, and that `logout`, exit 1
  when a stored key or login could not be removed: `remove` used to warn and
  exit 0.

- **A dialog left open no longer keeps a closed terminal waiting 45
  seconds** (#763). With `/help`, `/skills` or a `/login` pane open, a closed
  terminal (SIGHUP) or a `kill` (SIGTERM) went unnoticed until the 45-second
  limit ended the process outright, without the resume hint. The pane now
  closes as Ctrl+C closes it, a sign-in in progress included, and the REPL
  leaves at once, as it does from an idle prompt.

- **A long paste no longer sends another session's text** (#764). A paste
  of more than 3 lines or 1600 bytes is stored as `pastes/<N>.txt` in the
  state directory, and the box holds `[Pasted text #N +M lines]` until the
  line is sent. Every process counted `N` from 1 and overwrote the file of
  that name, so two sessions sharing a state directory sent each other's
  pastes, and a placeholder recalled with ↑ from an earlier session sent this
  session's paste of the same number. A paste now takes the number after the
  highest one stored and creates its file exclusively; a number another
  process takes first moves it on to the next. Placeholders look as before,
  and the files an earlier version stored still expand.

- **Inside tmux the multi-line hint says `\ + ⏎ for newline`.** It said
  `shift + ⏎ for newline`, but under tmux's default configuration
  Shift+Enter arrives as Enter and submits.

- **A multi-line paste waits for Enter in terminals that do not mark
  pastes.** Without bracketed paste markers (a terminal that does not support
  them, the classic Windows console, a multiplexer that drops them) a paste
  reaches the TUI as ordinary keys, and its first line break submitted the
  first line. A line break now counts as part of a paste when more input
  follows it within 10 ms, or when an earlier line break of the same burst
  (bytes within 10 ms of each other) already did. Such line breaks go into
  the prompt as newlines (a CR LF pair as one), so a multi-line paste waits
  for Enter, with or without a line break at its end. One line written
  together with its Enter, as a script or `tmux send-keys` writes it, is
  still sent, and so is a one-line paste that ends in a line break. Only the
  prompt's own text takes this: the permission and question dialogs, the
  model picker and the menus over the prompt still read keys written
  together one by one, Enter included. A typed Enter, an Enter after an
  input method commits several characters at once, and a paste that carries
  markers work as before.

- **Ctrl+_, Shift+Backspace, Shift+Space, Alt+Enter and Ctrl+H, I, J, M
  and [ work in terminals that report modified keys.** Under the kitty
  keyboard protocol (Ghostty, kitty, Alacritty 0.16 and later, iTerm2 3.7.7
  and later) and xterm modifyOtherKeys (tmux with `extended-keys`, WezTerm)
  these keys arrive as sequences such as `ESC [ 127 ; 2 u` or
  `ESC [ 27 ; 2 ; 32 ~`, and the key parser had no entry for them: Ctrl+_
  (`ESC [ 45 ; 6 u`, `ESC [ 47 ; 5 u`) did not undo, Shift+Backspace and
  Ctrl+H did not delete, Shift+Space was lost, Ctrl+J and Ctrl+M did not
  submit, Ctrl+I did not complete, Ctrl+[ was not Esc, and Alt+Enter
  submitted the draft instead of starting a new line. Each now does what its
  legacy byte does in both encodings, with or without Caps Lock and Num Lock:
  Enter with Alt starts a new line as `ESC CR` does, and a printable key with
  only Shift is that character.

- **Home and End work in tmux, GNU screen, the Linux console and rxvt.**
  These send Home as `ESC [ 1 ~` and End as `ESC [ 4 ~` (rxvt `ESC [ 7 ~`
  and `ESC [ 8 ~`), and the key parser knew Home and End only as
  `ESC [ H` and `ESC [ F`, so in tmux both keys did nothing at the prompt
  and in the `/model` list, whose footer offers them. The four forms are now
  Home and End, also with only Caps Lock or Num Lock in the modifier.

- **Terminal modes are turned off when metacodes dies or is stopped.** A
  crash, `kill -QUIT` or `kill -ABRT`, a segmentation fault, or the
  SIGALRM that ends an exit still running 45 seconds after SIGTERM left the
  Kitty keyboard flags, modifyOtherKeys, bracketed paste and mouse reporting
  on: back at the shell, Ctrl+C and mouse clicks arrived as escape sequences
  until `reset`. `kill -TSTP` stopped metacodes with them on. A panic and
  these signals now turn the modes off and give the terminal its settings
  back first; SIGTSTP does so before the process stops, and SIGCONT turns
  them on again.

- **Alt+Backspace deletes a word, also during a reply.** Terminals that send
  it as ESC DEL in one write (xterm.js in Cursor and VS Code, most Linux
  terminals, Option as Meta in Terminal.app and iTerm2) had it read as Esc
  and then Backspace, so during a reply it interrupted the reply and sent the
  draft. ESC and the next byte written together are now one Alt key: ESC DEL
  and ESC BS delete the word before the cursor as Ctrl+W does, `ESC O` keys
  are the SS3 cursor keys (F1 to F4 do nothing), and any other Alt key is
  dropped instead of becoming Esc and a typed character. Esc and a key read
  apart are still two keys. Alt+Backspace and Ctrl+Backspace in Kitty's
  protocol and in modifyOtherKeys, which were dropped, delete a word too.

- **Alt or Ctrl with Left or Right jumps a word.** `ESC [1;3D`,
  `ESC [1;5C` and the like, which Linux terminals, kitty and WezTerm send,
  were dropped; Shift with an arrow, Home or End is now that key.

- **GNU screen gets no Kitty keyboard request and no mouse reporting.**
  Inside screen, an outer terminal on the list that gets the protocol
  directly (Ghostty, iTerm2, WezTerm, Warp), whose `TERM_PROGRAM` screen
  passes on, made metacodes request the Kitty protocol, which screen does
  not forward: the footer offered Shift+Enter for a newline while Shift+Enter
  submitted. Mouse reporting was on too; told only of the drag mode, the
  outer terminal reported the mouse in the X10 form, which typed characters
  such as ` *,@4,` into the input box. Inside screen or Zellij only a `TERM`
  that names kitty or Ghostty turns the protocol on, drag-to-copy stays off
  inside screen, and X10 mouse reports are dropped everywhere.

- **Inside tmux the hint to run an agent in the background says
  `ctrl+b ctrl+b`.** tmux takes the first Ctrl+B as its prefix, so pressing
  it once as the hint said did nothing, and the next key went to tmux as a
  command: `d` detached the session.

- **A reply that broke off and is sent again says so.** The text that was
  shown stays, with a dim line under it saying the reply broke off, is
  discarded and is being retried. The first retry showed nothing.

- **A reply continued after the output limit stays under one bullet.** The
  part after the limit started a second ⏺, as if it were another reply.

- **AskUserQuestion's Other answer no longer offers Ctrl+G.** The footer
  said `ctrl+g to edit in Vim`, which does nothing while typing an Other
  answer; Ctrl+G opens the editor only for a note.

- **An MCP result with half a surrogate pair in its text is read, with
  U+FFFD for that half.** It was rejected as invalid JSON, so the call
  failed and the model never saw the text.

- **Calls in one reply show each result under its own call.** When one
  reply called several MCP tools, or several of ApplyPatch, ScheduleWakeup,
  CodeMap, FindSymbol, ReadArtifact, TeamCreate, TeamDelete, SendMessage
  and ExecuteCode, their call lines came first and their results after
  them. Each call now shows while it runs and goes into the scrollback
  together with its result, as Bash and Read do.

- **Hints name Ctrl+X Ctrl+O as the transcript key.** The dim line a long
  resumed conversation starts with and the transcript's footer said
  Ctrl+O, which opens `/model`.

- **The TUI draws ScheduleWakeup, CodeMap, FindSymbol, ReadArtifact,
  TeamCreate, TeamDelete, SendMessage and ExecuteCode calls.** They ran with
  nothing on screen. Each now gets `⏺ <tool>(<arguments>)` and its result:
  a JSON result one field per line, text folded after 10 lines, an error's
  first line. In the live view a result line wider than the terminal is cut
  with `…`; the transcript view (Ctrl+O) shows it whole.

- **The TUI draws an ApplyPatch call.** A patch changed files without a line
  on screen. It now gets a start line naming the files it touches and, under
  it, the added/modified/deleted counts and the diff.

- **The TUI draws an MCP tool call.** A call to an MCP tool ran and its
  result reached the model, but nothing of it appeared on screen. It now gets
  the line a built-in tool gets, `⏺ mcp__<server>__<tool>(<arguments>)`, with
  the text the server returned under it, folded after 10 lines; an error
  shows its first line. The transcript view (Ctrl+O) and `--resume` show the
  call as well.

- **Wide emoji no longer leave rules behind in the TUI.** ✅, ❌, ⭐, ⚡ and
  the other emoji outside the U+1F300 block were measured one column wide
  where the terminal draws two: once such a line wrapped in the terminal, as
  the prompt does, every redraw left a `────` row behind, and a table with
  them had its borders out of line. Widths now come from a table generated
  from the Unicode 16 data (East Asian Width, combining marks); a character
  terminals draw differently, such as a ZWJ sequence, a zero width space or
  a flag, counts at least as wide as Terminal.app, tmux and GNU screen draw
  it, so it never wraps unseen.

- **Narrowing the window no longer erases the conversation in st, PuTTY or
  an xterm reached over SSH.** These terminals cut their lines instead of
  re-wrapping them, but only an xterm with `XTERM_VERSION` set was known to:
  each narrowing step climbed past the prompt and erased a line of the
  conversation above it. `TERM` (`st*`, `putty*`) and the startup probe's
  XTVERSION and DA2 answers now name them; a terminal nothing names still
  counts as re-wrapping.

- **`bench pull` also pulls verifier and sidecar images.** It took only the
  first `docker_image` of a task's `task.toml`, which in the FrontierHarness
  tasks is the separate verifier's, so their environment images and the
  sidecars of their `docker-compose.yaml` were never pre-pulled and a trial
  could finish the agent and then fail on a missing verifier image. The
  summary now also shows how many of the selected tasks are ready.

- **A terminal's late answer turns on the Kitty keyboard protocol over a
  slow SSH link.** A terminal metacodes cannot name from its environment is
  asked at startup whether it speaks the protocol, and the answer was
  awaited for 120 ms. One that came later, over a link with a longer round
  trip, was ignored: the protocol stayed off for the session, Shift+Enter
  submitted the prompt and the footer said `\ + ⏎ for newline`. The answer
  now turns the protocol on when it comes, during startup or at the prompt;
  the footer follows, and `/exit`, a crash and SIGTSTP turn it off again.

- **Bench no longer shows a negative 用时 for a running job.** Harbor writes a
  job's start and finish times in the executing machine's local time without
  a zone, and the workbench reads them as UTC, so a job running on a node at
  UTC+8 showed about eight hours less than it had run. Harbor now runs with
  `TZ=UTC`, locally and on SSH nodes. Jobs started before this change keep
  their shifted start time.

- **`NO_COLOR` also turns off the colors in an answer's markdown and in diff
  code.** With `NO_COLOR` set, or a terminal without colors, an answer's
  headings, links and code blocks kept their cyan, blue, gray and syntax
  colors, and the code in an edit's diff kept its syntax colors: the
  renderer fell back to fixed 16-color codes whenever the theme gave it none.
  It now takes them from the theme, so the colorless theme renders them
  without color; bold, italic, dim and underline stay.

- **Inside GNU screen the TUI no longer draws 24-bit colors that screen
  drops.** screen 4 hands the outer terminal's `COLORTERM=truecolor` to the
  programs it runs but discards 24-bit color codes, so highlighted code lost
  its colors. Inside screen (`STY` is set, or `TERM` starts with `screen`
  outside tmux) `COLORTERM` is ignored: a `TERM` with `256color` gets 256
  colors, any other 16. `FORCE_COLOR` still decides first, for a screen 5
  with `truecolor on`.

- **Over SSH a file link in an answer names the machine the file is on.**
  File links were written as `file:///path`, so a terminal on the local
  machine opened its own file at that path. When `SSH_CONNECTION`,
  `SSH_CLIENT` or `SSH_TTY` is set the link is now `file://<host>/path` with
  the remote machine's name, as the OSC 8 convention asks, so the terminal
  can tell the file is not local. Local sessions are unchanged.

- **Typing Chinese into the `/model` filter shows it where the filter is.**
  The picker drew its filter in its header line but left the terminal's
  cursor in the input box below it, so an input method opened its
  candidates, and drew the text being composed, down there. While the picker
  is open the cursor now stands at the end of its filter. The header also
  counts the filter in columns, so a wide filter no longer pulls the scope
  labels out of line, and Backspace takes back a whole character instead of
  one of its bytes.

- **A provider overload is retried like a 503.** HTTP 529 was an unnamed
  status that ended the turn after one attempt; it is now
  `ServiceUnavailable` and goes through the connect retry (attempt limit,
  backoff, `Retry-After`). An overload declared inside an accepted stream
  (Anthropic's `overloaded_error` frame, an OpenAI-compatible or Gemini
  `error` object, a Responses `response.failed`, a Bedrock
  `serviceUnavailableException`) ends the stream as `ServiceUnavailable` too,
  and the agent loop re-sends the request unless a tool call had started.
  The HTTP and in-stream attempts of one request share one attempt limit,
  the wait is the response head's `Retry-After` or the usual backoff, and a
  Run's extra stream retries are not spent on an overload. When the attempts
  run out the failure reads `API 错误帧(重试 N 次后放弃): …`, as the HTTP
  path does. This holds for `-p`, the TUI, `serve`/`--web` and AgentCore
  sessions.
- **iTerm2 is recognized over SSH.** SSH does not carry `TERM_PROGRAM`, so
  a session reached from iTerm2 asked the terminal at startup whether it
  speaks the Kitty keyboard protocol; on a link slower than the 120 ms the
  question waits, the answer came too late, the protocol stayed off and
  Shift+Enter submitted. `LC_TERMINAL=iTerm2`, which iTerm2 sets and the
  default `ssh` configuration passes on, now names iTerm2 when
  `TERM_PROGRAM` is missing.

- **Ctrl-C stops a request that is waiting for its answer or whose stream
  went quiet.** The interrupt only set a flag that was read when the next
  byte arrived, so `-p` (and any caller that did not also cancel the
  request) waited for the 120 s idle limit while the provider had not
  answered yet, and indefinitely while a started stream sent nothing more.
  The liveness monitor now closes the connection of every request whose
  abort signal is set, within a quarter of a second, for every provider
  protocol and entry point. An interrupt while the answer is awaited no
  longer prints an error line.

- **A paste without bracketed paste markers is typed as text, not as
  keys that open or pick from menus.** In a terminal that sends pastes
  unmarked (GNU screen 4, for one), a paste starting with `?` opened the
  shortcut panel and lost the `?`, a Tab in it ran completion (and was
  dropped during a reply), and once its text opened the `/` or `@` menu
  the next line break in it picked the highlighted command or file:
  pasting `/he` and a second line ran `/help`, `/c` and a line ran
  `/clear`. The keys of such a paste, text that arrives together, now go
  into the input box as a marked paste would: `?` and Tab stay in the
  text, line breaks break the line, and the Enter that ends a one-line
  paste sends what was pasted. Keys typed one at a time open the panel,
  complete and pick from the menus as before.

- **A dialog drawn on a slow terminal no longer takes a key typed while it
  appeared as its answer.** The permission and AskUserQuestion dialogs
  started their 400 ms wait before their box was written, so when the
  terminal took longer than that to show it, a key typed in the meantime
  answered the dialog. The wait now starts when the box is on screen, and
  a redraw while the dialog is still waiting starts it again.

- **Signing in over SSH no longer waits forever for a browser that cannot come
  back** (#722). `metacodes login` and `/login` sent the browser back to
  `http://localhost:1455`, which on a machine reached over SSH is not where
  the browser is: the sign-in waited with no limit and said nothing.
  - In an SSH session (`SSH_CONNECTION` or `SSH_TTY` set) `metacodes login`
    takes Metask's device code by itself and says why, and `/login` asks which
    way with the code selected, as OpenRouter's sign-in already did;
    `--no-browser` keeps the browser sign-in.
  - A browser sign-in finished on another computer ends on a page that does
    not load: paste that page's address at the prompt, or into the `/login`
    pane, and the sign-in finishes here (Metask's, and another provider's
    OAuth such as ChatGPT's). An address from another sign-in is refused and
    the wait goes on.
  - Every sign-in that waits for a localhost callback (Metask's, ChatGPT's,
    another provider's OAuth, OpenRouter's browser way) prints the forward it
    needs over SSH, with the port it bound:
    `ssh -L <port>:127.0.0.1:<port> <you>@<this machine>`.
  - `metacodes login` stops waiting for the browser after ten minutes
    (`METACODES_LOGIN_CALLBACK_TIMEOUT_MS`, `0` for no limit), stores nothing,
    and names the device-code sign-in.

- **`metacodes mcp login` over SSH no longer waits forever for a browser that
  cannot come back** (#740). It sent the browser to
  `http://localhost:<port>/callback` on the machine it runs on and waited with
  no limit. As `metacodes login` does since #722:
  - in an SSH session it prints the forward its callback needs, with the port
    it bound: `ssh -L <port>:127.0.0.1:<port> <you>@<this machine>`;
  - the address a browser on another computer ended on can be pasted at the
    prompt, and is judged as the callback would be, so one from another login
    is refused and the wait goes on;
  - it stops waiting after `METACODES_LOGIN_CALLBACK_TIMEOUT_MS` (ten minutes
    by default, `0` for no limit), exits 1 and stores nothing.

- **Refusing on the authorization page now ends `metacodes mcp login` and
  Metask's browser sign-in** (#749). Their loopback callback answered a
  redirect that carried an `error` with an error page and kept waiting:
  `mcp login` until Ctrl+C, `metacodes login` up to its bound and `/login`
  until Esc, without saying why. As another provider's OAuth already did, a
  redirect with the sign-in's `state` and an `error` now ends the wait: the
  terminal says what the authorization server said (`The sign-in was
  refused: <error> (<description>).`), and nothing is stored.

- **On Windows a sign-in opens its whole URL in the browser** (#727). The
  browser was launched with `cmd.exe /c start`, and `cmd.exe` ended the
  command at the first `&`: the browser got `…/oauth/authorize?response_type=code`
  without `client_id`, `redirect_uri`, `state` and the rest, and the sign-in
  page could not go on. The URL now goes to `rundll32.exe
  url.dll,FileProtocolHandler` from the system directory as one argument, with
  no shell in between. This covers every place metacodes opens a browser:
  Metask's sign-in and its device-code page, ChatGPT's and other providers'
  OAuth, OpenRouter's, an MCP server's, and a provider's page for creating a
  key.

- **A busy tunnel port on an SSH executor no longer fails `egress =
  "workbench"`** (#716). Setup's 容器出网 step and each run picked the
  executor-side port of their `ssh -R` tunnel at random from 20000–59999,
  mostly inside Linux's ephemeral range, so a port an outgoing connection held
  made `ssh` exit at once (`ExitOnForwardFailure`): setup then blamed the
  executor's firewall, and the run failed as a lost SSH connection. The port
  now comes from 20000–32767, below the ephemeral ranges, and when the
  executor cannot listen on it, setup and the run try another port, up to 5.
  When none works, they say the tunnel port could not be bound on the
  executor, which may also not allow remote forwarding for the account.

- **A model whose output limit is its whole context window can be used.**
  Metask's gateway lists kimi-k3.1-pro with a 1,048,576-token window and the
  same output limit. The request asked for all of it and the whole of it was
  reserved from the window, which left no room for the input: every message
  stopped before it was sent (`context blocking limit reached ...
  effective_window=0`). A request now asks for at most half the model's window
  as output, and the input keeps the other half; models whose output limit is
  under half their window (every other model the gateway lists today) send
  what they did before. An explicit `--max-tokens` is sent as given.

- **Reasoning can be switched off and on for Metask models that name no
  level.** For DeepSeek-V4.1-Flash-1017, hy4 and kimi-k3.1-pro the gateway
  says thinking can be turned off and on but lists no levels, and the sign-in
  offered `none` alone, which sent nothing: thinking was whatever the gateway
  chose. `metacodes login` and `/login` now offer `off` and `on`, and `/model`
  offers Thinking `none` or `high`; on sends `thinking: {"type":"enabled"}`
  and off sends `{"type":"disabled"}`. `none` on a gateway model that lists
  levels and can be turned off now sends `disabled` as well. A model with a
  single choice is no longer asked for one.

- **Closing the terminal or `kill` ends an idle metacodes at once** (#758).
  SIGHUP and SIGTERM were acted on only at a turn boundary, so while the
  prompt waited for input the process lived on until the 45-second fallback
  alarm ended it, without the normal shutdown. The prompt now checks for them
  while it waits and leaves the normal way within a fraction of a second,
  with the resume hint where the terminal is still open.

- **`\` then Enter starts a new line while the model answers** (#757). At
  the prompt a `\` at the end of a line followed by Enter is a newline, the
  way Apple Terminal users start one; during a reply Enter queued the draft
  with the `\` still in it. It is a newline there as well now.

- **What you type while the model answers is still in the box when it ends**
  (#756). Text typed into the input box during a reply and not sent was
  dropped when the reply ended, and the prompt came back empty. It now stays,
  with the cursor where it was, also through the reply to a message queued
  before it.

- **A paste while the model answers stays whole in the input box** (#755).
  During a reply each line break of a pasted text acted as Enter: the first
  line was queued on its own and sent as soon as the reply ended, and the
  rest stayed in the box. The paste now goes into the box whole, line breaks
  included, as at the prompt; a paste of more than three lines or 1,600 bytes
  is held as `[Pasted text #N +M lines]` there too, and the model gets the
  whole text when it is sent.

- **A language server that never publishes diagnostics no longer slows every
  Edit and Write** (#669). Each Edit and Write waited for diagnostics up to
  8 s before the write and 6 s after it, so a server that answered
  `initialize` but stayed silent (still indexing, publishing only on save, or
  stuck) added about 15 s to every call. Now, when a wait for a file runs out,
  metacodes stops waiting for that file, and for the whole server if it has
  never published anything, until the server publishes diagnostics for the
  file. A silent server costs one wait of up to 8 s; servers that publish keep
  getting their diagnostics attached.

- **Cancelling a bench build on macOS reports the cancel.** Stopping a
  process group whose leader had just exited raised `PermissionError` on
  macOS, so a cancelled `metacodes bench` build (and the worker's and
  WorkBuddy image build's stops) failed with that error instead of
  「构建已取消」. An already exited group is now treated as stopped.

- **A gateway that never answers no longer holds the start or the prompt**
  (#666, #668). A start with no stored `/v1/models` list (the first for an
  endpoint and key, or the first after a day) waited for the gateway with no
  limit, and so did a Metask sign-in session's catalog; a gateway that
  accepted the connection and stalled kept the prompt from ever appearing. The
  start now waits at most 5 s, then opens on the local model table and takes
  the list when it comes. Typing `/model` or `/models` on the Metask key route
  fetched the account's key list on the input thread, so keys, Esc and Ctrl+C
  did nothing until it answered; picking a key re-fetched `/v1/models` the same
  way. Both now load in the background: the menu says `(loading)` and fills in
  when the answer comes, and the prompt stays live. Every one of these GETs
  ends at a deadline (connect, head and body together).

- **Ctrl+D with the `/model` picker open leaves the draft alone** (#649). Over
  a draft whose cursor was not at its end, Ctrl+D went past the picker and
  deleted the character under the cursor, at the prompt and in the box under a
  reply. Now it does nothing while the draft has text; on an empty prompt it
  still counts toward the double-press exit, so the picker never traps the
  session.

- **A background job that finishes while the model is answering wakes the
  agent** (#719). When a job the model had started finished during the
  model's last answer, the turn ended without waiting, because the job was no
  longer running, and the exit only came with the next message: the agent
  stopped although its job was done. The end of a turn now also counts a
  finished job whose exit has not been announced, so the exit is delivered
  and the agent goes on, as when the job finishes during the wait.

- **The agent carries on when a background job it waits for finishes**
  (#714). After the model said it would wait for a background job, the job
  could finish and the agent stay idle until the next message, which then
  brought the job's exit along. The wait looked for finished jobs, found
  none, and then, if the job ended right then, found nothing running and
  ended the turn. It now checks what is still running before it looks for
  finished jobs.

- **A foreground Bash command is collected as soon as it exits** (#670). The
  wait slept 100 ms before it first looked at the job, so every foreground
  call, even `true`, cost at least 100 ms. It now checks at once and then
  polls in steps that grow from 1 ms back to 100 ms, checking abort before
  each one.

- **A writing Bash command no longer re-hashes a stale-index workspace on
  every call** (#670). The file-change observation asked `git status` about
  the whole workspace before each command, and `--no-optional-locks` never
  writes the refreshed index back, so a copied or synced checkout re-hashed
  every file each time (about 1 s per call at 20,000 files). Files whose
  lstat has not moved since the previous observation, with the index,
  attribute sources and ignore rules unchanged, keep git's previous answer;
  only the rest are asked, and none at all when nothing moved. The listing
  before and after the command is unchanged.

- **A paste with the `/model` picker open goes to its filter** (#650). At the
  prompt the pasted text landed in the draft under the picker; during a reply
  it reached the picker key by key, so a newline in it was Enter and applied
  the model under the cursor, moving the bill to that provider. Now, at the
  prompt and during a reply, the text up to the paste's first line break is
  added to the filter as one edit, control characters dropped; the draft is
  untouched and a paste never applies a model.

- **Shift+Tab cycles the permission mode in terminals that report modified
  keys.** iTerm2 3.7.7 and later, Ghostty, kitty, Alacritty and tmux with
  `extended-keys` send Shift+Tab as the kitty protocol's `ESC [ 9 ; 2 u` or
  xterm modifyOtherKeys' `ESC [ 27 ; 2 ; 9 ~` instead of `ESC [ Z`, and the
  TUI ignored both. The key parser now reads both forms through one table, so
  modifyOtherKeys' Shift+Enter, Ctrl+Enter, Esc and Ctrl+letters work as
  their CSI u forms do (#643).

- **FindSymbol and CodeMap no longer give up early on a language server
  that is busy publishing diagnostics, and the LSP waits around Edit and Write
  end on time** (#741). The LSP client counted its waits in 150 ms steps
  instead of keeping a deadline, and every response or diagnostics push from
  the server used up a step. A `documentSymbol` request to a server
  publishing diagnostics for other files could fail long before its 10 s
  limit, which FindSymbol and CodeMap reported as a language server that
  could not be started. A wait that nothing woke ran one step past its limit,
  plus the scheduling delay of every step: the 8 s diagnostics wait before an
  Edit or Write took about 8.3 s on an idle machine. Both waits now end at
  their deadline, and still check for an interrupt every 150 ms.

- **The TTY relogin revocation cases replay the screen with line wrap**
  (#673). The `/login` dialog shows a sign-in URL wider than the terminal and
  climbs over the rows a real terminal wraps it into; the cases replayed the
  output on a screen that cuts long lines instead, so each redraw seemed to
  climb two rows too far and erased the sign-in lines above the dialog. When
  the dialog redrew twice with the URL up, that reached the HTTP 500 notice
  and the case failed. Both relogin cases now replay with wrap, and the
  refused/unanswered case checks the whole sign-in transcript in order.

- **`/logout` and the notice under the banner follow `.env`'s
  `METACODES_PRESET`** (#489). Signed in to Metask with a `.env` that names a
  preset, `/logout` moved the session to the file's `METACODES_PROVIDER` (or
  the one provider whose key it holds), or left it without a model when the
  file named only the preset, while the next start used the preset (level 6
  of the startup order). The notice under the banner named that provider, or
  nothing. Both now take the file's choice as a start does: its preset when
  `config.json` defines it, with the preset's reasoning effort and the file's
  `METACODES_MODEL` if it sets one, else its provider. The notice reads
  `.env configures the preset fast (DeepSeek · deepseek-v4-pro); the default
  is Metask. To use it: /model, or /logout`. A preset whose provider has no
  key leaves the session without a model after `/logout`, as a start on it
  does, instead of falling to the file's provider.

- **A TinyKG service that does not answer no longer holds the prompt**
  (#667). The interactive REPL probed TinyKG, built its summary and mirrored
  its tasks before drawing the input box, so a service that accepted the
  connection and never answered cost every start the transport's 35 s
  deadline. That work now runs in the background and the REPL adopts its
  outcome before the first request (the spinner reads `Starting TinyKG`; Esc
  stops the wait), so what the model sees does not depend on the timing.
  TinyKG reads give way to the session's abort signal, so leaving the REPL or
  pressing Esc during the recall before a turn no longer waits out the
  deadline.

- **The `/model` picker takes the keys with `/vim` on** (#606). Vim's keymap
  read every key before the picker did: typing went into the input box
  instead of the filter, Esc only switched the editor to NORMAL mode, and
  Enter sent the input box to the model as a prompt while the picker was
  still drawn. Now an open picker owns the keyboard as it does without vim
  mode: typing filters, Esc clears the filter and then closes it, Enter
  applies the model under the cursor, and the input box is left alone. Vim's
  keymap takes over again once the picker closes.

- **A Metask key in `.env` no longer outranks the preset the same file
  names** (#748, part of #489). A `<state root>/.env` with
  `METACODES_PRESET=fast` (a DeepSeek preset, say) and `METASK_API_KEY`
  started on Metask, without a word: the file's key counted as a Metask
  sign-in (level 5 of the startup order) unless its `METACODES_PROVIDER`
  named another provider, so the file's own preset (level 6) was never
  reached. The file's preset now counts as its choice too: the key signs
  Metask in only when that preset's route is Metask, and otherwise waits
  until Metask is chosen, as beside `METACODES_PROVIDER`. A preset
  `config.json` does not define holds the key back as well, so the start
  reports the name instead of quietly using Metask. `metacodes login
  status` says why the key waits.

- **A stalled HTTP MCP server no longer holds `/exit` or the first message**
  (#671). The session DELETE a Streamable HTTP client sends at close now has
  1 s and goes through the abort registry, so a server that never answers it
  delays the exit by about that much instead of forever. Connecting (DNS, TCP,
  TLS) now races the startup timeout and the interrupt: an `https://` server
  that accepts TCP and stalls the TLS handshake fails at its startup timeout,
  and leaving while it connects returns at once.
- **The final OTLP flush at exit is bounded** (#672). The last flush, an
  export already in flight included, gets at most 1 s (or the export timeout
  when it is shorter) instead of `OTEL_EXPORTER_OTLP_TIMEOUT` (10 s by
  default); spans it cuts off are dropped and counted. Exports during the
  session keep the configured timeout.

- **Ctrl+C closes the `/model` picker and keeps the draft** (#607). With the
  picker open over a draft (Ctrl+O while typing), Ctrl+C went past it to the
  prompt: the draft was discarded, `Press Ctrl-C again to exit` appeared
  under a picker that stayed open, and a second Ctrl+C left metacodes. Now
  the first Ctrl+C at the prompt closes the picker whatever it shows, as Esc
  does on an empty filter (`kept …`), and the draft stays; the next Ctrl+C
  arms the exit as before. During a reply Ctrl+C still interrupts it. Ctrl+D
  leaves a non-empty draft alone, as described above.

- **Bench listeners stop listening when they are closed** (#659). On Linux,
  closing a socket does not wake a thread blocked in `accept`, so a closed
  egress proxy or Docker-gateway forwarder kept its port open and relayed one
  more connection after its run ended, and the Colima relay check left its
  probe port open. They are now shut down before they are closed.

- **The arrow keys, Home, End, Delete, Page Up and Page Down work with Caps
  Lock or Num Lock on** (#658). Under the kitty keyboard protocol a terminal
  counts the lock keys as modifiers, Caps Lock adding 64 and Num Lock 128:
  with Caps Lock on, Ghostty sends Up as `ESC [ 1 ; 65 A` and Delete as
  `ESC [ 3 ; 65 ~`. The key parser read a modifier only in `CSI u` and
  modifyOtherKeys sequences, so these keys did nothing: Up recalled no
  history at the prompt, and in the permission dialog Down, Down, Enter,
  meant to pick "No", approved the write as "Yes once". A modifier that holds
  only lock bits now leaves the key as it is; with Shift, Alt or Ctrl these
  keys are still ignored, as before.

- **The permission and question dialogs take Esc and Ctrl+C in every
  encoding** (#657). Both dialogs looked only at the first byte of each read.
  A terminal with the kitty keyboard protocol on (Alacritty, Windows Terminal
  and iTerm2 over ssh since metacodes 0.9.0; iTerm2 3.7.7 and later, Ghostty
  and kitty) sends Ctrl+C as `ESC [ 99 ; 5 u` and Esc as `ESC [ 27 u`, and
  the dialogs dropped both: Ctrl+C no longer refused in the permission
  dialog, and neither key cancelled the question dialog, whose footer says
  `Esc to cancel`. Keys that arrived in one read were cut to the first, so
  `abc` typed fast into "Type something" was answered as `a`. The dialogs now
  read keys through the prompt's key parser: these keys act as their one-byte
  forms do, and every key of a read counts. A bracketed paste never answers
  a dialog: the permission dialog ignores it, and the question dialog types
  it into "Type something" or the note being edited, line breaks as spaces.

- **The prompt's shortcuts work with `/vim` on** (#660). Only Ctrl+C and
  Ctrl+D reached them: in INSERT mode Shift+Tab, Ctrl+O, Ctrl+R, Ctrl+T,
  Ctrl+G, the Ctrl+X prefix, `?` help, the `/` and `@` menus and history on
  Up/Down did nothing, and NORMAL mode fed the terminal's raw bytes to vim, so
  Left (`ESC [ D`) deleted to the end of the line, Right changed it, Up
  appended, a paste ran as vim commands, and Ctrl+C and Ctrl+D did nothing.
  Now INSERT mode handles every key as the prompt does without vim, except the
  Esc that switches to NORMAL mode; an open help, menu or agent list takes
  that Esc first. NORMAL mode reads keys, not bytes: the arrows move the
  cursor as `h`, `j`, `k` and `l`, Enter submits as before, a paste goes in
  as text, and the other keys reach the prompt's shortcuts, so Ctrl+C and
  Ctrl+D arm the exit as in INSERT mode; a key that only edits the line
  (Backspace, Ctrl+U, Ctrl+W, …) still does nothing there. A command typed
  within 200 ms of the Esc that left INSERT mode runs; it used to go into the
  box. `D` deletes to the end of the cursor's line; it used to drop every line
  below it too.

### Fixed

- **A default model kept with `/model` from Metask's own list no longer stops
  the next start.** The models a Metask session's gateway lists are fetched
  only once the terminal UI has started, so one of them kept for every future
  session pinned an offer the start did not have yet: the next `metacodes`
  printed `the stored selection pins offer …, which the current catalog does
  not offer` and exited. With a Metask session, a start whose stored default
  is not among the built-in models now fetches the gateway's model list first
  and runs on the stored default when it is there, as OpenRouter's list is
  downloaded for an OpenRouter default (#622). Each request of that fetch
  waits at most 5 s, as the terminal UI's own fetch of the list does (a list
  in pages gets 5 s a page, and renewing the session's token first is not
  part of it), and a `401` renews the session once, as a request does. When
  the list does not have the model, or cannot be fetched, the start stops,
  says why, and names the ways out: `--provider/--model` (`--provider metask`
  starts on the Metask sign-in without it), removing `global_selection` from
  `config.json`, or signing in again when the sign-in has expired.
  `metacodes login status` no longer calls such a default `set`: it says that
  no model list on this machine has it and that a start looks for it in
  Metask's list.

- **A `204` or `304` answer no longer holds a request until the server
  closes the connection** (#579). Zig 0.16's HTTP client reads the body of a
  1xx, 204 or 304 answer, which has none, to the end of the connection, and
  `Request.deinit` does the same for a GET or DELETE whose connection it
  could reuse. On a connection the server keeps open (HTTP/1.1's default),
  ending an MCP Streamable HTTP session the server answers with
  `204 No Content` waited in its `DELETE`, with no deadline, until the server
  dropped the idle connection; so did an MCP stream resumption, MCP OAuth
  discovery, the API key list, catalog downloads and the OAuth token
  requests answered that way. Every answer is now received and read through
  `api/http_connection.zig`: a body-less answer reads as empty at once, and
  its connection is closed instead of drained, so it is not reused. The
  System-One advisor, TinyKG, sealed skills and OTLP export said
  `connection: close`, so nothing waited there; they no longer depend on it.

- **System-One, TinyKG, sealed skills, OTLP export and the legacy MCP SSE
  stream no longer ask the server to close the connection** (#661). Like the
  model requests before #573, they said `connection: close`, and a server
  told so closes right after its last byte; behind a transparent proxy that
  close can overtake bytes the proxy has not forwarded yet. An answer cut that
  way read as malformed from System-One and as invalid from TinyKG, and it
  failed a sealed skill's call, whose result is the last message of its
  stream: the part #573 lost. Some MCP hosts drop a request that says
  `connection: close` without answering, and the legacy SSE stream's GET said
  it. These requests now ask the server to keep the connection open
  (`http_connection.keepServerOpen`) and close it themselves once they have
  the answer; no connection is reused. `zig build test:keep-server-open`, part
  of `gate:static`, refuses a request with `keep_alive = false` that does not
  make that call before it is sent.

### Security

- **Monitor asks before it starts a command.** Monitor runs the shell
  command it is given in the background, and was permissioned as a read:
  `default`, `acceptEdits` and `auto` started it without asking. It is now
  permissioned as executing, so those modes ask before it starts (`-p`,
  with nobody to ask, refuses it); `dontAsk` and `bypassPermissions` decide
  it as before. A Monitor command that reads a credential store asks even
  under an allow rule or in `bypassPermissions`, as a Bash command does. To
  keep Monitor running without a prompt, allow it:
  `{"permissions": {"allow": ["Monitor"]}}` in a settings file, or
  `Monitor(<pattern>)` for the commands that match the pattern. `Bash(...)`
  rules do not apply to Monitor.

- **EnterWorktree and ExitWorktree ask before they run.** EnterWorktree
  runs `git worktree add` or makes an existing directory the session's
  working directory, and ExitWorktree with `remove` runs
  `git worktree remove`. They were permissioned as reads and are now
  permissioned as executing: `default`, `acceptEdits` and `auto` ask before
  they run (`-p` refuses them), and `dontAsk` and `bypassPermissions` decide
  them as before. Allow them by name
  (`{"permissions": {"allow": ["EnterWorktree", "ExitWorktree"]}}`) to keep
  them running without a prompt.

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
