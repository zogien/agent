'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { createHash } = require('node:crypto');

const MAX_CHECKPOINT = 1024 * 1024 * 1024;
const MAX_BLOB = 128 * 1024 * 1024;
const MAX_STORE = 1024 * 1024 * 1024;
const DIGEST = /^[0-9a-f]{64}$/;
const SESSION_ID = /^[0-9a-f]{24}$/;
const CHECKPOINT_MESSAGE_BYTES_OFFSET = 72;
const CHECKPOINT_DIGEST_BYTES = 32;
const CHECKPOINT_BLOCK_FIELDS = [
  null, ['text'], ['id', 'name', 'input'], ['id', 'toolResult', 'isError'],
  ['thinking'], ['mediaType', 'data'], ['model', 'reasoning'], null, ['unknown'],
];
// Message trailer (session_checkpoint.zig writeMessage): role bit, then flags.
const CHECKPOINT_ROLE_TRAILER = 0x80;
const TRAILER_ORIGIN = 1, TRAILER_EXTRA_JSON = 2, TRAILER_BLOCK_EXTRAS = 4, TRAILER_DELIVERED_IMAGES = 8;

async function directory(root, parts, create = false) {
  let dir = root;
  for (const part of parts) {
    dir = path.join(dir, part);
    if (create) await fsp.mkdir(dir, { mode: 0o700 }).catch(e => { if (e.code !== 'EEXIST') throw e; });
    if (!(await fsp.lstat(dir)).isDirectory()) throw new Error('Expected a directory at ' + dir);
  }
  return dir;
}

async function regular(file, limit) {
  const before = await fsp.lstat(file);
  if (!before.isFile() || before.size > limit) throw new Error('Invalid snapshot file ' + file);
  const handle = await fsp.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.ino !== before.ino || stat.dev !== before.dev || stat.size > limit)
      throw new Error('Snapshot file changed ' + file);
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function transfer(source, destination, limit, expected) {
  const input = await regular(source, limit);
  try {
    const output = destination && await fsp.open(destination, 'wx', 0o600);
    try {
      const digest = createHash('sha256');
      const buffer = Buffer.allocUnsafe(65536);
      let size = 0;
      for (;;) {
        const { bytesRead } = await input.read(buffer);
        if (!bytesRead) break;
        size += bytesRead;
        if (size > limit) throw new Error('Snapshot size limit exceeded');
        const chunk = buffer.subarray(0, bytesRead);
        digest.update(chunk);
        if (output) await output.writeFile(chunk);
      }
      const sha256 = digest.digest('hex');
      if (expected && (expected.sha256 !== sha256 || expected.size !== size)) throw new Error('Snapshot integrity check failed');
      return { sha256, size };
    } finally { if (output) await output.close(); }
  } finally { await input.close(); }
}

async function exclusive(native, lockPath, work) {
  let lock;
  try { lock = native.lockPath(lockPath); } catch (error) {
    if (error.code === 'EBUSY') throw new Error('Snapshot is locked by another writer: ' + lockPath);
    throw error;
  }
  try { return await work(); }
  finally { native.unlockPath(lock); }
}

function* checkpointToolResults(bytes) {
  const end = bytes.length - CHECKPOINT_DIGEST_BYTES;
  let offset = end - Number(bytes.readBigUInt64LE(CHECKPOINT_MESSAGE_BYTES_OFFSET));
  const string = () => {
    const length = Number(bytes.readBigUInt64LE(offset));
    offset += 8;
    if (length > end - offset) throw new Error('Invalid checkpoint field length');
    offset += length;
    return bytes.subarray(offset - length, offset);
  };
  while (offset < end) {
    const trailer = (bytes.readUInt8(offset) & CHECKPOINT_ROLE_TRAILER) !== 0;
    const blocks = bytes.readUInt32LE(offset + 1);
    offset += 5;
    for (let i = 0; i < blocks; i++) {
      const fields = CHECKPOINT_BLOCK_FIELDS[bytes.readUInt8(offset++)];
      if (!fields) throw new Error('Unknown checkpoint block');
      for (const field of fields) {
        if (field === 'isError') {
          offset++;
          continue;
        }
        const content = string();
        if (field === 'toolResult') yield content;
      }
    }
    if (!trailer) continue;
    const flags = bytes.readUInt8(offset++);
    if (flags & TRAILER_ORIGIN) string();
    if (flags & TRAILER_EXTRA_JSON) string();
    if (flags & TRAILER_BLOCK_EXTRAS) {
      const extras = bytes.readUInt32LE(offset);
      offset += 4;
      for (let i = 0; i < extras; i++) {
        offset += 4;
        string();
      }
    }
    if (flags & TRAILER_DELIVERED_IMAGES) offset += 4 + 4 * bytes.readUInt32LE(offset);
  }
}

async function referencedArtifacts(checkpoint) {
  const hashes = new Set();
  for (const content of checkpointToolResults(await fsp.readFile(checkpoint))) {
    if (!content.includes('artifact_id')) continue;
    let result;
    try { result = JSON.parse(content.toString('utf8')); } catch { continue; }
    for (const id of [result?.artifact_id, result?.stdout_artifact_id, result?.stderr_artifact_id]) {
      if (typeof id === 'string' && id.startsWith('sha256:') && DIGEST.test(id.slice(7))) hashes.add(id.slice(7));
    }
  }
  return hashes;
}

const CAS_PARTS = ['tool-results', 'sha256'];

async function exportSnapshot(session, target, limits) {
  const { session_id: id, artifacts } = session.describe();
  const stores = [artifacts?.root, artifacts?.earlier_root].filter(Boolean).map(dir => path.resolve(dir));
  const dest = path.resolve(target);
  return exclusive(session._native, dest + '.lock', async () => {
    await fsp.lstat(dest).then(() => { throw new Error('Snapshot destination already exists'); },
      error => { if (error.code !== 'ENOENT') throw error; });
    const stage = await fsp.mkdtemp(dest + '.tmp-');
    try {
      const binary = path.join(stage, 'checkpoint.bin');
      const file = await fsp.open(binary, 'wx', 0o600);
      let report;
      try {
        report = session._native.sessionExport(session._handle, (buffer, length) => fs.writeSync(file.fd, buffer, 0, length), limits);
      } finally { await file.close(); }
      const checkpoint = await transfer(binary, null, report.totalBytes);
      const blobs = [];
      const present = new Set();
      const blobDir = await directory(stage, ['blobs'], true);
      let total = 0;
      for (const store of stores) {
        const source = await directory(store, CAS_PARTS).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        for (const name of source ? (await fsp.readdir(source)).sort() : []) {
          const hash = name.endsWith('.blob') && name.slice(0, -5);
          if (!hash || !DIGEST.test(hash) || present.has(hash)) continue;
          const entry = await transfer(path.join(source, name), path.join(blobDir, name), Math.min(MAX_BLOB, MAX_STORE - total));
          if (entry.sha256 !== hash) throw new Error('Artifact digest mismatch ' + name);
          total += entry.size;
          blobs.push(entry);
          present.add(hash);
        }
      }
      const missingArtifacts = [...await referencedArtifacts(binary)]
        .filter(hash => !present.has(hash)).sort().map(hash => 'sha256:' + hash);
      await fsp.writeFile(path.join(stage, 'manifest.json'), JSON.stringify({ version: 1, sessionId: id, checkpoint, blobs }), { flag: 'wx', mode: 0o600 });
      await fsp.rename(stage, dest);
      return { ...report, digest: report.digest.toString('hex'), missingArtifacts };
    } finally { await fsp.rm(stage, { recursive: true, force: true }); }
  });
}

function validate(entry, limit) {
  if (!entry || typeof entry.sha256 !== 'string' || !DIGEST.test(entry.sha256) ||
      !Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > limit) throw new Error('Invalid snapshot manifest entry');
}

// Feeds the native restore exactly the manifest's bytes, then checks their digest.
async function readSession(file, expected, createSession) {
  const input = await regular(file, expected.size);
  try {
    const digest = createHash('sha256');
    let size = 0;
    const read = (buffer, length) => {
      const count = fs.readSync(input.fd, buffer, 0, Math.min(length, expected.size - size));
      digest.update(buffer.subarray(0, count));
      size += count;
      return count;
    };
    const session = createSession(read);
    try {
      const rest = Buffer.allocUnsafe(65536);
      while (read(rest, rest.length));
      if (size !== expected.size || digest.digest('hex') !== expected.sha256) throw new Error('Snapshot integrity check failed');
      return session;
    } catch (error) {
      session.close();
      throw error;
    }
  } finally { await input.close(); }
}

async function installBlobs(native, store, source, entries) {
  await fsp.mkdir(store, { recursive: true, mode: 0o700 });
  return exclusive(native, store + '.restore.lock', async () => {
    const stage = await fsp.mkdtemp(path.join(path.dirname(store), '.restore-'));
    const installed = [];
    try {
      for (const entry of entries) {
        const name = entry.sha256 + '.blob';
        await transfer(path.join(source, name), path.join(stage, name), entry.size, entry);
      }
      const cas = await directory(store, CAS_PARTS, true);
      for (const entry of entries) {
        const name = entry.sha256 + '.blob';
        const dest = path.join(cas, name);
        try {
          await fsp.link(path.join(stage, name), dest);
          installed.push(dest);
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
          await transfer(dest, null, entry.size, entry);
        }
      }
    } catch (error) {
      for (const file of installed) await fsp.unlink(file);
      throw error;
    } finally { await fsp.rm(stage, { recursive: true, force: true }); }
  });
}

async function restoreSnapshot(native, source, createSession) {
  const root = await fsp.realpath(source);
  const manifest = await regular(path.join(root, 'manifest.json'), 16 * 1024 * 1024);
  let data;
  try { data = JSON.parse(await manifest.readFile('utf8')); }
  finally { await manifest.close(); }
  if (data.version !== 1 || typeof data.sessionId !== 'string' || !Array.isArray(data.blobs)) throw new Error('Invalid snapshot manifest');
  if (!SESSION_ID.test(data.sessionId)) throw new Error('Invalid snapshot session ID');
  validate(data.checkpoint, MAX_CHECKPOINT);
  const hashes = new Set();
  let total = 0;
  for (const entry of data.blobs) {
    validate(entry, Math.min(MAX_BLOB, MAX_STORE - total));
    if (hashes.has(entry.sha256)) throw new Error('Duplicate artifact');
    hashes.add(entry.sha256);
    total += entry.size;
  }
  const blobs = await directory(root, ['blobs']);
  // Refuse a damaged snapshot before the native restore opens its logical Session.
  await transfer(path.join(root, 'checkpoint.bin'), null, data.checkpoint.size, data.checkpoint);
  for (const entry of data.blobs) await transfer(path.join(blobs, entry.sha256 + '.blob'), null, entry.size, entry);
  const session = await readSession(path.join(root, 'checkpoint.bin'), data.checkpoint, createSession);
  try {
    if (session.restoreReport.session_id !== data.sessionId) throw new Error('Checkpoint session ID mismatch');
    const store = session.describe().artifacts?.root;
    if (store) await installBlobs(native, path.resolve(store), blobs, data.blobs);
    else if (data.blobs.length) throw new Error('Restored session has no artifact store');
    return session;
  } catch (error) {
    session.close();
    throw error;
  }
}

module.exports = { exportSnapshot, restoreSnapshot };
