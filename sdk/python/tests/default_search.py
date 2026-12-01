import sys
from pathlib import Path

import metacodes


with metacodes.Runtime() as runtime:
    assert runtime.tools == ("Read", "Glob", "Grep")
    session = runtime.session("mock-model", base_url=sys.argv[1], api_key="test-key", workspace=str(Path.cwd()))
    assert session.run("search the workspace").stop_reason == "end_turn"
