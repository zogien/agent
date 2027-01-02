import json
import os
import sys
import unittest
from pathlib import Path

import metacodes
from mock_provider import MockProvider


class SavedSessions(unittest.TestCase):
    def status(self, code, operation, *args, **kwargs):
        with self.assertRaises(metacodes.AgentCoreError) as caught:
            operation(*args, **kwargs)
        self.assertEqual(caught.exception.status_name, code)
        return caught.exception

    def test_no_root(self):
        for name in ("HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "METACODES_HOME", "METASK_HOME"):
            os.environ.pop(name, None)
        with metacodes.Runtime(library=os.environ["METACODES_AGENTCORE_LIB"], tools=[]) as runtime:
            self.status("INVALID_STATE", runtime.session, "mock-model", workspace=str(Path.cwd()),
                        api_key="test-key", persist_transcript=True)

    def test_saved_sessions(self):
        cwd = str(Path.cwd())
        state = Path(cwd, "state")
        state.mkdir()
        price = dict(model="mock-model", input_per_mtok=1, output_per_mtok=2, cache_read_per_mtok=3, cache_write_per_mtok=4)
        settings = dict(state_dir=str(state), model_prices=[price], log_level="info", log_modules="agentcore:debug",
                        log_file=str(Path(cwd, "runtime.log")), log_stderr="suppressed", signal_policy="default",
                        install_layout="release", telemetry="off", kg_service_executable=sys.executable)
        for key in settings:
            with self.subTest(key=key), self.assertRaises(TypeError):
                metacodes.Runtime(settings={key: 42})
        for key in price:
            with self.subTest(key=key), self.assertRaises(TypeError):
                metacodes.Runtime(settings={"model_prices": [{**price, key: False}]})
        with self.assertRaises(TypeError):
            metacodes.Runtime(settings=[])
        script = [("text", "ephemeral"), ("text", "first reply"), ("text", "discard this"), ("text", "continued"), ("text", "restored")]
        with metacodes.Runtime(tools=[], settings=settings) as runtime, MockProvider(script) as provider:
            def session(workspace=cwd, **options):
                return runtime.session("mock-model", workspace=workspace, api_key="test-key", base_url=provider.base_url, **options)

            metacodes.Runtime(settings=settings).close()
            self.status("INVALID_ARGUMENT", metacodes.Runtime, settings={**settings, "model_prices": []})
            self.assertIn("runtime settings applied", Path(settings["log_file"]).read_text(encoding="utf-8"))
            for options in (dict(persist_transcript=1), dict(saved_session_id=None)):
                with self.assertRaises(TypeError):
                    session(**options)
            for method, args in (
                (runtime.list_sessions, [cwd]), (runtime.resolve_session_id, [cwd, "a"]),
                (runtime.read_messages, [cwd, "x", 0, 1]), (runtime.import_session, [cwd, "claude-code", cwd]),
            ):
                for i in range(len(args)):
                    with self.subTest(method=method.__name__, arg=i), self.assertRaises(TypeError):
                        method(*args[:i], False, *args[i + 1:])

            ephemeral = session(persist_transcript=False)
            self.assertEqual(ephemeral.run("temporary").text, "ephemeral")
            ephemeral.close()
            self.assertEqual(runtime.list_sessions(cwd)["sessions"], [])

            saved = session(persist_transcript=True)
            first = saved.run("first question")
            self.assertEqual(first.text, "first reply")
            self.assertEqual(first.transcript_outcome, "written")
            self.assertIsNone(first.transcript_error)
            sid = saved.describe()["session_id"]
            listing = runtime.list_sessions(cwd)
            entry, = listing["sessions"]
            self.assertEqual((entry["session_id"], entry["message_count"]), (sid, 2))
            project = Path(listing["project_dir"])
            self.assertEqual(project.parent, state / "projects")
            meta = json.loads((project / sid / "meta.json").read_text(encoding="utf-8"))
            self.assertEqual(entry["last_modified_ns"], meta["last_modified_ns"])
            self.assertIs(entry["diverged"], False)
            resolved = {key: value for key, value in entry.items() if key != "diverged"}
            for query in (sid, entry["title"]):
                self.assertEqual(runtime.resolve_session_id(cwd, query), resolved)
            self.assertEqual(runtime.resolve_session_id(cwd, latest=True), resolved)
            error = self.status("INVALID_ARGUMENT", runtime.resolve_session_id, cwd, sid[:6])
            self.assertEqual(error.failure["error"], "no_matching_session")
            error = self.status("INVALID_ARGUMENT", runtime.resolve_session_id, cwd, "absent")
            self.assertEqual(error.failure["error"], "no_matching_session")
            messages = runtime.read_messages(cwd, sid)["messages"]
            self.assertEqual([m["role"] for m in messages], ["user", "assistant"])
            for message, expected in zip(messages, ("first question", "first reply")):
                self.assertIn({"type": "text", "text": expected, "host_injected": False}, message["blocks"])
            self.assertEqual(runtime.read_messages(cwd, sid, 1, 1)["messages"][0]["index"], 1)
            resume = dict(persist_transcript=True, saved_session_id=sid)
            self.status("LOGICAL_SESSION_CONFLICT", session, **resume)
            other_workspace = Path(cwd, "other")
            other_workspace.mkdir()
            self.status("LOGICAL_SESSION_CONFLICT", session, workspace=str(other_workspace), **resume)
            self.status("INVALID_ARGUMENT", session, saved_session_id=sid)
            saved.run("discarded question")
            self.assertEqual(runtime.read_messages(cwd, sid)["total"], 4)
            saved.set_model("updated-model")
            self.assertEqual(saved.describe()["model"], "updated-model")
            self.assertEqual(runtime.list_sessions(cwd)["sessions"][0]["model"], "mock-model")
            saved.rewind_to_user_message(3)
            self.assertEqual(runtime.read_messages(cwd, sid)["total"], 2)
            self.assertEqual(runtime.list_sessions(cwd)["sessions"][0]["model"], "updated-model")
            saved.close()
            self.status("INVALID_ARGUMENT", session, workspace=str(other_workspace), **resume)
            reopened = session(**resume)
            secret = "sk-abcdefgh12345678"
            self.assertEqual(reopened.run("another question " + secret).text, "continued")
            history = json.dumps(provider.requests[-1]["messages"])
            self.assertIn("first question", history)
            self.assertIn("first reply", history)
            self.assertNotIn("discarded question", history)
            self.assertEqual(runtime.read_messages(cwd, sid)["total"], 4)
            held, missing = runtime.session_occupancy(cwd, [sid, "0" * 24])["sessions"]
            self.assertEqual((held["occupancy"]["state"], held["occupancy"]["self"]), ("held", True))
            self.assertEqual(missing, {"session_id": "0" * 24, "exists": False, "deleted": False})
            error = self.status("LOGICAL_SESSION_CONFLICT", runtime.rename_session, cwd, sid, "busy")
            self.assertEqual(error.refusal, error.failure)
            reopened.close()
            self.assertEqual(runtime.request_handoff(cwd, sid), {"outcome": "free"})

            dest_dir = str(Path(cwd, "export"))
            Path(dest_dir).mkdir()
            bundle = runtime.export_session(cwd, sid, dest_dir)
            transcript = Path(dest_dir, "transcript.jsonl")
            exported = next(file for file in bundle["files"] if file["name"] == transcript.name)
            self.assertGreater(exported["masked_lines"], 0)
            contents = transcript.read_text(encoding="utf-8")
            self.assertIn("[REDACTED]", contents)
            self.assertNotIn(secret, contents)
            error = self.status("INVALID_ARGUMENT", runtime.export_session, cwd, sid, dest_dir)
            self.assertEqual(error.failure["error"], "dest_dir_occupied")
            restored = runtime.import_session(cwd, "metacodes", str(transcript), report_id="case-42")
            restored_id = restored["session_id"]
            self.assertNotEqual(restored_id, sid)
            self.assertTrue(restored["title"].startswith("[case-42]"))
            with session(persist_transcript=True, saved_session_id=restored_id) as continued:
                self.assertEqual(continued.run("after import").text, "restored")
                self.assertIn("first reply", json.dumps(provider.requests[-1]["messages"]))
            self.assertEqual(runtime.delete_session(cwd, restored_id), {"session_id": restored_id, "deleted": True})
            self.assertEqual([entry["session_id"] for entry in runtime.list_sessions(cwd)["sessions"]], [sid])

            file = str(Path(__file__).resolve().parents[2] / "fixtures/saved-claude-code.jsonl")
            imported = runtime.import_session(cwd, "claude-code", file)
            self.assertEqual(imported["model"], "imported:claude-code")
            session(persist_transcript=True, saved_session_id=imported["session_id"]).close()
            for source, path, kind in (("unknown", file, "invalid_source"), ("claude-code", "relative", "invalid_path")):
                error = self.status("INVALID_ARGUMENT", runtime.import_session, cwd, source, path)
                self.assertEqual(error.failure["error"], kind)


if __name__ == "__main__":
    unittest.main()
