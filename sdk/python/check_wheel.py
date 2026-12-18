import argparse
import os
import subprocess
import sys
import tempfile
import venv
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description="Install one AgentCore wheel offline and run the Python SDK tests.")
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    wheels = list(args.directory.glob("*.whl"))
    if len(wheels) != 1:
        parser.error(f"expected one wheel in {args.directory}, found {len(wheels)}")

    env = dict(os.environ, METACODES_PY_SDK_TEST_INSTALLED="1", METACODES_PY_SDK_REQUIRE_LIB="1")
    for key in ("PYTHONPATH", "METACODES_AGENTCORE_LIB", "METACODES_AGENTCORE_SDK"):
        env.pop(key, None)
    with tempfile.TemporaryDirectory() as tmp:
        venv.create(tmp, with_pip=True)
        python = Path(tmp) / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
        subprocess.run(
            [python, "-I", "-m", "pip", "--isolated", "install", "--no-index", "--no-deps", wheels[0]],
            env=env, check=True,
        )
        subprocess.run(
            [python, "-I", "-X", "faulthandler", "-m", "unittest", "discover", "-s", "sdk/python/tests"],
            env=env, check=True,
        )


if __name__ == "__main__":
    main()
