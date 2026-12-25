# tests/

分层测试体系。层级是约定(L1–L5),命令是真实存在的 build steps;两者的对应关系
如下表。所有命令在仓库根运行,`zig build --help` 列出完整 step 清单。

| 层 | 内容 | 主要命令 | 依赖 |
|---|---|---|---|
| L1 单元 | `packages/*/src/**/*.zig`、`src/*.zig` 内联 `test` 块 + `tests/unit/` spike | `zig build test:lib`、`zig build test:<包>` | std + testing.allocator |
| L2 组件 | `tests/component/*.zig`(mock HTTP / pty / 子进程) | `zig build test:spike` | 进程内 mock SSE server |
| L3 集成 | `tests/integration/*.zig`(真 fs、真子进程、真本地 TinyKG) | 同上,或 `zig build test:integration-monolithic` 单进程对照 | tmp 目录 + bundled TinyKG |
| L4 合约/门禁 | AgentCore ABI、TinyKG 边界、eval 框架、平台层 | `zig build agentcore:test` / `test:tinykg-binary` / `test:eval` / `test:platform` | 见下 |
| L5 E2E(可选) | `tests/e2e/` 上游 CLI 的真实模型测试 | 为 `tests/e2e/run_e2e.sh` 设置 `E2E_BIN_PATH` | 单独提供的上游 CLI 和真实 API key |

各命令的分片方式与参数见下方"常用命令"。

L2 必要条件:一条组件测试要跨 ≥3 个真实模块接线(声明=接线=测试),不 mock
被测边界本身;mock 只允许出现在进程外边界(HTTP、pty、子进程)。

## 常用命令

```bash
zig build test                   # 完整离线门:core + 聚合 L2/L3 + eval + TinyKG 合约 + 规则传感器 + 隔离根(platform/lsp/provider)
zig build test:lib               # core 全图;默认 4 个确定性、fail-closed 分片
zig build test:lib -Dlib-test-shards=2   # 资源紧张机器可降低并发,不减覆盖
zig build test:lib-monolithic    # 单进程诊断/与分片基线对照
zig build test:lib-times         # 逐测试耗时、slow buckets 与 top-N
zig build test:lib-shard-harness # 分片归属与汇总器负例
zig build test:spike             # 聚合 component/integration 套件(8 分片)
zig build test:integration-times # 聚合 L2/L3 逐测试耗时
zig build test:integration-monolithic # 聚合 L2/L3 单进程对照
zig build test:eval              # harness 评估框架(Python 合同测试 + 原生零付费 smoke)
zig build test:platform          # 可移植平台抽象层(fork 子进程的测试另需 METACODES_PROC_TEST=1)
zig build test:mem               # 记忆系统 L2(隔离)
zig build test:lsp               # lsp 包的内联测试;属于 test:units
zig build agentcore:test         # AgentCore 二进制 ABI v1 测试
zig build dev                    # 编译 Debug SDK 动态库
zig build dev:full               # 编译 Debug SDK 动态库并安装 TinyKG

# 单测试调试:图内文件经主套件 + -Dtfilter 过滤(直接 zig test 单文件会因
# 模块内相对 import 失败);自包含的平台层文件可以单测
zig build test:lib -Dtfilter="max_turns"
METACODES_PROC_TEST=1 zig test packages/base/src/platform/process.zig -lc --test-filter "capture cwd"
```

TinyKG 相关门禁:`test:tinykg-binary`(bundled/显式二进制边界)、
`test:kg-daemon-transport`(认证共享 Store daemon L2)、`test:kg-governance`、
`test:kg-ontology-feedback`、`test:kg-experience-feedback`。发布相关门禁:
`agentcore:gate`、`windows:gate`、`http-status:gate`。规则控制面:
`test:rule-control`(传感器负例,并在已检入的树上观测 `control-plane/rules.json`
的每条规则;`zig build test` 包含它,Lean 判定与反馈回放仍只在
`zig build --build-file control-plane/build.zig rule-check`)。完整清单与语义见
`zig build --help` 与 [doc/README.md](../doc/README.md)。

`scripts/eval/tests` 中依赖已编译 Lean SDK 的用例在
`control-plane/lean/.lake/build` 缺失时显式 skip;本地先
`cd control-plane/lean && lake build` 可打开这部分覆盖(CI 由
leanprover/lean-action 构建)。

## 目录

```
tests/
├── README.md                本文件
├── _harness/                共享测试 harness(不被直接跑)
│   ├── mock_sse_server.zig  进程内 TCP SSE server
│   ├── fixture_loader.zig
│   └── diff.zig             彩色 diff 输出
├── unit/                    独立 spike 单元(stream reader)
├── component/               组件测试(mock HTTP / pty)
├── integration/             集成测试(子进程、真 fs)
├── integration_suite.zig    聚合 L2/L3 的 inventory source of truth
├── contract/                对外契约快照(test:contract):ABI、Zig API、请求字节、事件流、落盘格式、CLI
├── agentcore_artifact_consumer/  source-free AgentCore 消费端 fixture
├── e2e/                     使用上游 CLI 的真实模型测试
├── fixtures/ helpers/       数据与辅助
```

新增 component/integration 测试文件必须登记进 `tests/integration_suite.zig`
(build graph 会在构建期强制检查,漏登记直接失败)。

### TLS 模式

生产请求 100% 走 HTTPS,而 `MockServer`/`LossyProxy` 只说明文 HTTP。Zig 0.16 的 TLS
writer 每次只吃一个记录(约 16KB),明文本机 socket 一次吃下整个 body,所以只在 TLS 上出现的
传输语义(记录切分、close_notify、记录中间断开)在明文测试里看不到:2026-12-01 token 刷新后
重发的 body 被改写,就只在 TLS 上复现。

传输敏感的用例用 `harness.Endpoint` 同时跑明文和 TLS 两个变体:

```zig
var srv = try harness.MockServer.startCassette(&.{sse}, 0);
defer srv.stop();
const endpoint = try harness.Endpoint.open(transport, srv.port); // .plain 或 .tls
defer endpoint.close();
const url = try endpoint.urlOwned(a); // http(s)://127.0.0.1:<port>/v1/messages
var client = cc.client_mod.Client.initWithBaseUrl(a, io, key, model, url);
try endpoint.trust(&client.http_client); // 把前端的自签证书钉进这个 std.http.Client
```

`.tls` 起一个 `tests/_harness/tls_front.py`:python3 + openssl 生成临时 RSA 自签证书,把每个
TLS 连接转到后端端口,请求照样由 `MockServer` 记录。后端关连接时按 `TlsOptions.ending` 收尾
(`close_notify`,或断在记录中间的 `cut_record`;std 的 TLS 客户端开着
`allow_truncation_attacks`,在记录边界断开和 close_notify 对它没有区别);后端 RST 时
前端对客户端也发 RST。`TlsFront.pinnedToken` 给出 `mcpeer-<hex>.<cert>`,走
`http_connection.managerClient` 的证书钉扎路径。

内核组件、集成、契约测试及其辅助程序通过 `@import("test_core")` 访问实现。根模块 `tests/helpers/test_core.zig` 从 `metacodes-internal` 导出测试需要的声明。

在 Linux 和 macOS 上设置 `METACODES_TEST_REQUIRE_TLS=1` 可要求环境提供 Python 和 OpenSSL。Windows 跳过 TLS 前端用例。

沙箱测试(`tests/component/sandbox_bench.zig`)在 Linux 上没有可用的 bubblewrap 时跳过,设了 `METACODES_TEST_REQUIRE_SANDBOX=1` 则算失败;macOS 上没有 `sandbox-exec` 一律算失败。

## 已知执行覆盖缺口(登记非沉默)

以下工具无法在纯 L2 自动化里做执行冒烟,只有 schema 覆盖
(`tool_schema_coverage_test`),执行路径依赖 L5/人工验证:

- WebFetch(需真实网络)
- Cron(需时钟推进)
- PushNotification(发真实系统通知)
- AskUserQuestion(需宿主响应交互请求)
- Monitor(长驻进程)
- Worktree(改 cwd + 真实 git 状态)
- MCP 工具族(需外部 server;mock server 只覆盖协议层)

变更这些工具的执行语义时,用真实宿主验证实际行为,
不要以 schema 测试通过冒充执行覆盖。来源:`tests/component/tool_smoke_test.zig`
头注释;新增缺口时同步更新两处。

## 性能实验纪律

构建/测试性能实验必须同时记录 `compile wall`、测试执行 critical path、
完整 wall/CPU/max RSS、测试 pass/skip/fail/leak 数、shard 数、目标平台、
Zig 版本和 cache 状态。冷缓存与暖缓存是两个实验条件,不能混作同一组比较;
分片测试虽把 stdout 捕获成报告,但 build graph 强制每次重新执行,缓存命中只能
省编译,不能拿旧测试结果冒充本轮反馈;
日常迭代用 `zig build dev` 编译 Debug SDK 动态库，需要安装或更新 TinyKG 时用
`zig build dev:full`。完整测试用 `zig build test`。
`python3 scripts/rule_control.py check` 的
`build.test-throughput-integrity.l2` 规则会用 Lean 固定五项覆盖/失败语义,
并以真实分片、单体和负例反馈重观测,耗时下降但规则缺失时仍 fail closed。
