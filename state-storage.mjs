import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function parseSavedState(text) {
  const state = JSON.parse(text);
  if (!state || !Array.isArray(state.groups) || !Array.isArray(state.agents)
    || state.groups.some(group => !group || typeof group.id !== 'string' || !Array.isArray(group.messages))) {
    throw new Error('存档结构不完整');
  }
  return state;
}

// Write beside the destination so rename is atomic on the same filesystem.
export function atomicWrite(file, text) {
  const temp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let fd;
  try {
    fd = fs.openSync(temp, 'wx', 0o600);
    fs.writeFileSync(fd, text, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temp, file);
    // The file itself is durable even on filesystems without directory fsync.
    // Windows 不能对文件夹 fsync（报 EPERM，服务会起不来），那边跳过这一步。
    let directory;
    if (process.platform !== 'win32') try { directory = fs.openSync(path.dirname(file), 'r'); fs.fsyncSync(directory); }
    catch (error) { if (!['EINVAL', 'ENOTSUP', 'EBADF'].includes(error.code)) throw error; }
    finally { if (directory !== undefined) fs.closeSync(directory); }
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(temp, { force: true });
  }
}

export function saveStateFile(file, state) {
  const next = JSON.stringify(state);
  parseSavedState(next);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) {
    const previous = fs.readFileSync(file, 'utf8');
    // Never replace a damaged primary or poison its last known-good backup.
    parseSavedState(previous);
    atomicWrite(`${file}.bak`, previous);
  }
  atomicWrite(file, next);
}
