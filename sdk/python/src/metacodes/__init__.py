"""Embed the metacodes agent runtime in Python.

    import metacodes

    with metacodes.Runtime(tools=["Read"]) as runtime:
        session = runtime.session("claude-sonnet-4-5", workspace=".")
        result = session.run("Summarize this repository in three lines.")
        print(result.text)

The package talks to the AgentCore C ABI (``libmetask_agentcore``) through
ctypes and has no third-party dependencies. See README.md for the library
lookup order, events, Python tools and permission requests.
"""

from ._client import (
    DEFAULT_TOOLS,
    EventStream,
    ModelCapability,
    ModelPrice,
    ModelError,
    RunResult,
    Runtime,
    RuntimeSettings,
    Session,
    SessionDescription,
    StreamSink,
    StreamTool,
    Tool,
    ToolContext,
    ToolError,
    UiRequest,
    WebSearchBackend,
    current_tool_context,
    stream_tool,
    tool,
)
from ._native import (
    ABI_REVISION,
    ABORT_TIMEOUT,
    ABORT_USER_REQUEST,
    BUILTIN_TOOLS,
    HOST_FAILED,
    HOST_REJECTED,
    UI_CANCELLED,
    UI_UNRENDERABLE,
    AgentCoreError,
    candidate_library_paths,
    kg_service_executable,
    permission_mode_code,
)

__version__ = "0.23.0+fork.2"

__all__ = [
    "ABI_REVISION",
    "ABORT_TIMEOUT",
    "ABORT_USER_REQUEST",
    "AgentCoreError",
    "BUILTIN_TOOLS",
    "DEFAULT_TOOLS",
    "HOST_FAILED",
    "HOST_REJECTED",
    "UI_CANCELLED",
    "UI_UNRENDERABLE",
    "EventStream",
    "ModelCapability",
    "ModelPrice",
    "ModelError",
    "RunResult",
    "Runtime",
    "RuntimeSettings",
    "Session",
    "SessionDescription",
    "StreamSink",
    "StreamTool",
    "Tool",
    "ToolContext",
    "ToolError",
    "UiRequest",
    "WebSearchBackend",
    "candidate_library_paths",
    "kg_service_executable",
    "current_tool_context",
    "stream_tool",
    "permission_mode_code",
    "tool",
    "__version__",
]
