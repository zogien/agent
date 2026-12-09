from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Callable, Dict, Iterable, List, Optional, Sequence, Set, Tuple

import agentcore_contract as contract
import release_archive
from release_common import CutError


ROOT = Path(__file__).resolve().parents[1]


def ledger_at(root: Path, rev: str) -> Optional[contract.Ledger]:
    for path in (contract.LEDGER, "sdk/agentcore-releases.json"):
        proc = subprocess.run(
            ["git", "-C", str(root), "show", f"{rev}:{path}"],
            capture_output=True,
            check=False,
        )
        if proc.returncode == 0:
            return contract.parse_ledger(proc.stdout.decode("utf-8"))
    return None


def state_findings(root: Path, revisions: Iterable[str]) -> List[str]:
    ledger = contract.load_ledger(root)
    version = contract.sdk_version(root)
    contract.abi_revision(root)
    findings = contract.package_version_findings(root)
    if contract.BARE_RE.fullmatch(version):
        findings.append(f"{contract.SDK_VERSION}: use X.Y.Z-dev or X.Y.Z-fork.N")
    facts = release_archive.collect_git_facts(root)
    tags = facts.fork_tags
    if tags and tags != (f"fork/v{version}",):
        findings.append(f"{contract.SDK_VERSION} declares {version}, but HEAD has fork tags {', '.join(tags)}")
    if tags and facts.dirty:
        findings.append("AgentCore fork release tags require a clean checkout")
    for rev in revisions:
        older = ledger_at(root, rev)
        if older is not None:
            rewritten = contract.is_prefix_of(older, ledger)
            if rewritten:
                findings.append(f"{rewritten} (since {rev}); released entries are immutable")
    return findings


def probe_library_abi(library: Path) -> Tuple[int, int]:
    """(abi_version, abi_revision) a shared library itself reports."""
    import ctypes

    handle = ctypes.CDLL(str(library))
    entry = handle.metask_agentcore_get_api
    entry.restype = ctypes.c_void_p
    entry.argtypes = [ctypes.c_uint32]
    api = entry(1)
    if not api:
        raise CutError(f"{library.name} refused ABI v1")
    words = (ctypes.c_uint32 * 3).from_address(api)
    return int(words[1]), int(words[2])


def host_runs(target: dict) -> bool:
    """Whether this interpreter can load a library built for `target`."""
    import platform

    machine = {"amd64": "x86_64", "arm64": "aarch64"}.get(platform.machine().lower(), platform.machine().lower())
    system = {"darwin": "macos"}.get(platform.system().lower(), platform.system().lower())
    return target.get("architecture") == machine and target.get("os") == system


def verify_package_inputs(
    bundle_root: Path,
    root: Path = ROOT,
    formal: bool = False,
    probe: Callable[[Path], Tuple[int, int]] = probe_library_abi,
    head: Optional[str] = None,
) -> dict:
    bundle = release_archive.load_bundle(bundle_root)
    manifest = bundle.manifest
    contract.check_bundle_contents(manifest, lambda rel: bundle_root.joinpath(*PurePosixPath(rel).parts).read_bytes())
    facts = release_archive.collect_git_facts(root)
    fork_release = contract.FORK_VERSION_RE.fullmatch(bundle.version) is not None
    if formal and not fork_release:
        raise CutError(f"{bundle.version} is not a tagged AgentCore fork release")
    if fork_release:
        release_archive.enforce_channel(bundle, facts)
    findings = contract.correspondence_findings(manifest, root)
    findings.extend(contract.package_version_findings(root))
    current = head if head is not None else facts.head_commit
    if current is None or manifest["source"]["commit"] != current:
        findings.append(f"the bundle was built from {manifest['source']['commit']}, but this checkout is {current}")
    if findings:
        raise CutError("; ".join(findings))
    library = bundle_root.joinpath(*PurePosixPath(manifest["shared_library"]["path"]).parts)
    if host_runs(manifest["target"]) or probe is not probe_library_abi:
        version, revision = probe(library)
        expected = (manifest["contract"]["binary_abi_version"], manifest["contract"]["binary_abi_revision"])
        if (version, revision) != expected:
            raise CutError(f"{library.name} reports ABI v{version} revision {revision}, but its manifest says v{expected[0]} revision {expected[1]}")
    return manifest


def gh_json(argv: Sequence[str]):
    return json.loads(subprocess.run(["gh", *argv], capture_output=True, check=True).stdout.decode("utf-8"))


def read_archive(path: Path) -> Dict[str, bytes]:
    """Every regular member by name; nothing is written to disk."""
    members: Dict[str, bytes] = {}
    if path.name.endswith((".zip", ".whl")):
        with zipfile.ZipFile(path) as archive:
            for info in archive.infolist():
                if not info.is_dir():
                    members[info.filename] = archive.read(info)
        return members
    with tarfile.open(path, "r:gz") as archive:
        for member in archive.getmembers():
            if member.isfile():
                members[member.name] = archive.extractfile(member).read()
    return members


LOCK_SCHEMA = "metacodes.agentcore-lock/v1"
LOCK_KEYS = {"schema", "repository", "target", "abi_revision", "sha256"}
REPOSITORY = "zogien/agent"
REPOSITORY_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
COMMIT_RE = re.compile(r"^[0-9a-f]{40}$")
DEV_WORKFLOW = "agentcore-dev.yml"
CONSUMER_BUILD = "tests/agentcore_artifact_consumer/build.zig"


@dataclass(frozen=True)
class Pin:
    repository: str
    target: str
    commit: Optional[str] = None
    version: Optional[str] = None

    @property
    def label(self) -> str:
        return f"AgentCore {self.commit or self.version} for {self.target} from {self.repository}"


@dataclass(frozen=True)
class Lock:
    pin: Pin
    abi_revision: int
    sha256: str

    def as_json(self) -> dict:
        source = {"commit": self.pin.commit} if self.pin.commit else {"version": self.pin.version}
        return {
            "schema": LOCK_SCHEMA,
            "repository": self.pin.repository,
            **source,
            "target": self.pin.target,
            "abi_revision": self.abi_revision,
            "sha256": self.sha256,
        }


def make_pin(repository: str, target: str, commit: Optional[str], version: Optional[str]) -> Pin:
    if not isinstance(repository, str) or not REPOSITORY_RE.match(repository):
        raise CutError(f"lock repository {repository!r} is not OWNER/NAME")
    if not isinstance(target, str) or not release_archive.SAFE_COORDINATE.fullmatch(target):
        raise CutError(f"lock target {target!r} is not a target id")
    if (commit is None) == (version is None):
        raise CutError("a lock names exactly one of commit or version")
    if commit is not None and not (isinstance(commit, str) and COMMIT_RE.match(commit)):
        raise CutError(f"lock commit {commit!r} is not a full 40-hex commit")
    if version is not None and not (isinstance(version, str) and (contract.BARE_RE.fullmatch(version) or contract.FORK_VERSION_RE.fullmatch(version))):
        raise CutError(f"lock version {version!r} is not a released X.Y.Z or X.Y.Z-fork.N")
    return Pin(repository, target, commit, version)


def parse_lock(data: object) -> Lock:
    if not isinstance(data, dict) or data.get("schema") != LOCK_SCHEMA:
        raise CutError(f"a lock entry is a JSON object with schema {LOCK_SCHEMA}")
    if set(data) not in (LOCK_KEYS | {"commit"}, LOCK_KEYS | {"version"}):
        raise CutError(f"a lock entry has exactly {', '.join(sorted(LOCK_KEYS))} and one of commit or version")
    pin = make_pin(data["repository"], data["target"], data.get("commit"), data.get("version"))
    revision = data["abi_revision"]
    if type(revision) is not int or revision < 1:
        raise CutError(f"lock abi_revision {revision!r} is not a positive integer")
    if not isinstance(data["sha256"], str) or not contract.DIGEST_RE.match(data["sha256"]):
        raise CutError("lock sha256 is not 64 lowercase hex digits")
    return Lock(pin, revision, data["sha256"])


def archive_suffix(target: str) -> str:
    return ".zip" if "-windows-" in target else ".tar.gz"


def dev_artifact_name(commit: str, target: str) -> str:
    return f"metask-agentcore-dev-{commit}-{target}"


Candidates = Callable[[Pin, Path], Iterable[Path]]


class DownloadRefused(CutError):
    """An artifact is listed but `gh run download` refused it."""


class NothingPublished(CutError):
    """No candidate archive was found at all."""


def gh_candidates(pin: Pin, work: Path, root: Path = ROOT) -> Iterable[Path]:
    if pin.version is not None:
        if contract.FORK_VERSION_RE.fullmatch(pin.version):
            tag = f"fork/v{pin.version}"
        else:
            entry = contract.load_ledger(root).by_version(pin.version)
            if entry is None:
                raise CutError(f"{contract.LEDGER} has no AgentCore {pin.version}")
            tag = entry.built_by
        name = f"metask-agentcore-{pin.version}-{pin.target}{archive_suffix(pin.target)}"
        subprocess.run(["gh", "release", "download", tag, "-R", pin.repository, "--pattern", name, "--dir", str(work), "--clobber"], check=True)
        yield work / name
        return
    query = f"repos/{pin.repository}/actions/workflows/{DEV_WORKFLOW}/runs?head_sha={pin.commit}&per_page=100"
    name = dev_artifact_name(pin.commit, pin.target)
    refusals = []
    for run in gh_json(["api", query])["workflow_runs"]:
        listed = gh_json(["api", f"repos/{pin.repository}/actions/runs/{run['id']}/artifacts?name={name}"])["artifacts"]
        if not any(not artifact["expired"] for artifact in listed):
            continue
        directory = work / str(run["id"])
        downloaded = subprocess.run(["gh", "run", "download", str(run["id"]), "-R", pin.repository, "--name", name, "--dir", str(directory)], capture_output=True)
        if downloaded.returncode != 0:
            refusals.append(f"run {run['id']}: {downloaded.stderr.decode('utf-8', 'replace').strip()}")
            continue
        yield from sorted(p for p in directory.iterdir() if p.name.endswith((".zip", ".tar.gz")))
    if refusals:
        raise DownloadRefused(
            f"{name} is published but could not be downloaded ({'; '.join(refusals)}); "
            "downloading an artifact needs an authenticated gh (GH_TOKEN or gh auth login)"
        )


def archive_manifest(archive: Path) -> Tuple[str, dict, Dict[str, bytes]]:
    suffix = ".zip" if archive.name.endswith(".zip") else ".tar.gz"
    coordinate = archive.name[: -len(suffix)]
    members = read_archive(archive)
    manifest_bytes = members.get(f"{coordinate}/manifest.json")
    if manifest_bytes is None:
        raise CutError(f"{archive.name} has no manifest.json at its root")
    return coordinate, json.loads(manifest_bytes.decode("utf-8")), members


def single_archive(path: Path) -> Path:
    if not path.is_dir():
        return path
    archives = sorted(p for p in path.glob("metask-agentcore-*") if p.name.endswith((".zip", ".tar.gz")))
    if len(archives) != 1:
        raise CutError(f"{path} holds {len(archives)} AgentCore archives, not one")
    return archives[0]


def lock_of(archive: Path, repository: str) -> Lock:
    archive = single_archive(archive)
    _, manifest, _ = archive_manifest(archive)
    version = manifest["version"]
    commit = manifest["source"]["commit"] if contract.base_of_built(version)[1] else None
    pin = make_pin(repository, manifest["target"]["id"], commit, None if commit else version)
    return Lock(pin, manifest["contract"]["binary_abi_revision"], release_archive.sha256_file(archive))


def lock_findings(manifest: dict, coordinate: str, lock: Lock) -> List[str]:
    findings = []
    version = manifest["version"]
    if manifest["target"]["id"] != lock.pin.target:
        findings.append(f"the bundle is for {manifest['target']['id']}, the lock for {lock.pin.target}")
    if coordinate != f"metask-agentcore-{version}-{manifest['target']['id']}":
        findings.append(f"{coordinate} does not match its manifest ({version}, {manifest['target']['id']})")
    if manifest["contract"]["binary_abi_revision"] != lock.abi_revision:
        findings.append(f"the bundle implements ABI revision {manifest['contract']['binary_abi_revision']}, the lock pins revision {lock.abi_revision}")
    if manifest["source"]["dirty"] is not False:
        findings.append("the bundle was built from a dirty tree")
    if lock.pin.commit is not None and (not contract.base_of_built(version)[1] or manifest["source"]["commit"] != lock.pin.commit):
        findings.append(f"the bundle is {version} from {manifest['source']['commit']}, not the development build of {lock.pin.commit}")
    if lock.pin.version is not None and version != lock.pin.version:
        findings.append(f"the bundle is {version}, the lock pins {lock.pin.version}")
    return findings


def executable_members(archive: Path) -> Set[str]:
    if archive.name.endswith(".zip"):
        with zipfile.ZipFile(archive) as opened:
            return {info.filename for info in opened.infolist() if (info.external_attr >> 16) & 0o111}
    with tarfile.open(archive, "r:gz") as opened:
        return {member.name for member in opened.getmembers() if member.isfile() and member.mode & 0o111}


def safe_member_path(rel: str) -> PurePosixPath:
    path = PurePosixPath(rel)
    if path.is_absolute() or ".." in path.parts or "\\" in rel or ":" in rel or rel != path.as_posix():
        raise CutError(f"unsafe bundle path {rel!r}")
    return path


def unpack_locked(archive: Path, lock: Lock, out: Path) -> Path:
    coordinate, manifest, members = archive_manifest(archive)
    findings = lock_findings(manifest, coordinate, lock)
    try:
        contract.check_bundle_contents(manifest, lambda rel: members[f"{coordinate}/{rel}"])
    except KeyError as exc:
        findings.append(f"the bundle lacks {exc}")
    except CutError as exc:
        findings.append(str(exc))
    listed = {"manifest.json"} | {item["path"] for item in manifest["files"]}
    findings.extend(f"{name} is not listed in the manifest" for name in sorted(set(members) - {f"{coordinate}/{rel}" for rel in listed}))
    if findings:
        raise CutError(f"{archive.name}: " + "; ".join(findings))
    out.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=f".{coordinate}.", dir=out))
    try:
        staging.chmod(0o755)
        executable = executable_members(archive)
        for rel in sorted(listed):
            data = members.get(f"{coordinate}/{rel}")
            if data is None:
                continue
            path = staging.joinpath(*safe_member_path(rel).parts)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            path.chmod(0o755 if f"{coordinate}/{rel}" in executable else 0o644)
        release_archive.load_bundle(staging)
        destination = out / coordinate
        if destination.exists():
            shutil.rmtree(destination)
        staging.rename(destination)
    finally:
        if staging.exists():
            shutil.rmtree(staging)
    return destination


def fetch_bundle(
    lock: Lock,
    out: Path,
    candidates: Candidates = gh_candidates,
    wait: float = 0.0,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> Path:
    """`wait` > 0 is for the job that just uploaded the bundle: GitHub lists a
    finalized artifact a few seconds late, so nothing published (or a listed
    artifact that will not download yet) is asked again until `wait` seconds have
    passed. Bytes other than the locked ones still fail at once."""
    deadline = clock() + wait
    delay = 2.0
    while True:
        try:
            return _fetch_bundle_once(lock, out, candidates)
        except (NothingPublished, DownloadRefused) as exc:
            left = deadline - clock()
            if left <= 0:
                raise
            pause = min(delay, left)
            print(f"agentcore_release: {exc}; asking again in {pause:.0f}s", file=sys.stderr)
            sleep(pause)
            delay *= 2


def _fetch_bundle_once(lock: Lock, out: Path, candidates: Candidates) -> Path:
    seen = []
    with tempfile.TemporaryDirectory() as scratch:
        try:
            for archive in candidates(lock.pin, Path(scratch)):
                digest = release_archive.sha256_file(archive)
                if digest == lock.sha256:
                    return unpack_locked(archive, lock, out)
                seen.append(f"{archive.name} has {digest}")
        except DownloadRefused as exc:
            if not seen:
                raise
            seen.append(str(exc))
    if not seen:
        raise NothingPublished(f"no {lock.pin.label} has the locked SHA-256 {lock.sha256}: nothing was published")
    raise CutError(f"no {lock.pin.label} has the locked SHA-256 {lock.sha256}: {'; '.join(seen)}")


def lock_remote(pin: Pin, candidates: Candidates = gh_candidates) -> Lock:
    with tempfile.TemporaryDirectory() as scratch:
        for archive in candidates(pin, Path(scratch)):
            lock = lock_of(archive, pin.repository)
            if lock.pin != pin:
                raise CutError(f"{archive.name} is {lock.pin.label}, not {pin.label}")
            unpack_locked(archive, lock, Path(scratch) / "check")
            return lock
    raise CutError(f"no {pin.label} is published")


def consumer_link_argv(bundle: Path, zig: str = "zig", root: Path = ROOT) -> List[str]:
    manifest = json.loads((bundle / "manifest.json").read_text(encoding="utf-8"))
    shared = manifest["shared_library"]["path"]
    static = [item["path"] for item in manifest["files"] if item["path"].startswith("lib/") and item["path"] != shared]
    if len(static) != 1:
        raise CutError(f"{bundle.name} pins {len(static)} static libraries beside {shared}, not one")
    return [
        zig,
        "build",
        "--build-file",
        str(root / CONSUMER_BUILD),
        "link",
        f"-Dtarget={manifest['target']['zig_target']}",
        f"-Doptimize={manifest['build']['optimize']}",
        f"-Dbundle-root={bundle}",
        f"-Dlibrary-file={PurePosixPath(static[0]).name}",
        f"-Dshared-library-file={PurePosixPath(shared).name}",
        f"-Dexpected-strip={'true' if manifest['build']['strip'] is True else 'false'}",
    ]


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Lock and fetch AgentCore bundles")
    parser.add_argument("--repo-root", type=Path, default=ROOT)
    commands = parser.add_subparsers(dest="command", required=True)
    locked = commands.add_parser("fetch-bundle", help="download the bundle a lock entry pins, verify it and unpack it")
    locked.add_argument("--lock", type=Path, required=True)
    locked.add_argument("--out", type=Path, required=True)
    locked.add_argument("--link-consumer", action="store_true", help=f"then link {CONSUMER_BUILD} against it")
    locked.add_argument("--zig", default="zig")
    locked.add_argument("--wait-published", type=float, default=0.0, metavar="SECONDS",
                        help="ask again for up to SECONDS while the bundle is not listed or not downloadable yet (the job that just uploaded it)")
    pin = commands.add_parser("lock", help="print the lock entry of a local archive or of a published bundle")
    source = pin.add_mutually_exclusive_group(required=True)
    source.add_argument("--archive", type=Path)
    source.add_argument("--commit")
    source.add_argument("--version")
    pin.add_argument("--target")
    pin.add_argument("--repository", default=REPOSITORY)
    args = parser.parse_args(argv)
    root = args.repo_root
    try:
        if args.command == "fetch-bundle":
            lock = parse_lock(json.loads(args.lock.read_text(encoding="utf-8")))
            bundle = fetch_bundle(lock, args.out.resolve(), lambda pin, work: gh_candidates(pin, work, root), wait=args.wait_published)
            print(bundle)
            if args.link_consumer:
                subprocess.run(consumer_link_argv(bundle, args.zig, root), cwd=str(root), check=True)
        elif args.command == "lock":
            if args.archive is not None:
                lock = lock_of(args.archive, args.repository)
            elif args.target is None:
                parser.error("lock --commit or --version needs --target")
            else:
                lock = lock_remote(make_pin(args.repository, args.target, args.commit, args.version), lambda pin, work: gh_candidates(pin, work, root))
            print(json.dumps(lock.as_json(), indent=2))
    except (CutError, OSError, subprocess.CalledProcessError, ValueError) as exc:
        print(f"agentcore_release: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
