import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, rm, lstat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';

const run = promisify(execFile);
async function processStart(pid) {
  try {
    const { stdout } = await run('/bin/ps', ['-p', String(pid), '-o', 'lstart=']);
    return stdout.trim() || null;
  } catch (error) {
    if (error.code === 1) return null;
    throw error;
  }
}

// Both development chats share one app. Serializing the package replacement
// prevents a parallel build from installing an older source snapshot over it.
export async function acquirePackageLock(root) {
  const directory = path.join(root, 'research/.chatnpd-package-lock');
  const file = path.join(directory, 'owner.json'), nonce = randomUUID();
  try { await mkdir(directory, { mode: 0o700 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const metadata = await lstat(directory);
    assert.ok(metadata.isDirectory() && !metadata.isSymbolicLink());
    let previous;
    try { previous = JSON.parse(await readFile(file)); }
    catch { throw Error('Another package operation is acquiring the application lock; try again after it finishes.'); }
    assert.equal(previous.component, 'chatnpd-package-lock');
    assert.ok(Number.isSafeInteger(previous.pid) && previous.pid > 0 && typeof previous.started === 'string');
    if (await processStart(previous.pid) === previous.started)
      throw Error('ChatNPD is being packaged by PID ' + previous.pid + '; wait for that operation to finish.');
    // Only this fixed, owned lock is removed after its exact process ended.
    assert.equal(JSON.parse(await readFile(file)).nonce, previous.nonce);
    await rm(directory, { recursive: true });
    await mkdir(directory, { mode: 0o700 });
  }
  const owner = { component: 'chatnpd-package-lock', pid: process.pid, started: await processStart(process.pid), nonce };
  assert.ok(owner.started);
  await writeFile(file, JSON.stringify(owner), { flag: 'wx', mode: 0o600 });
  return async () => {
    const current = JSON.parse(await readFile(file));
    assert.equal(current.nonce, nonce, 'Application package lock owner changed');
    await rm(directory, { recursive: true });
  };
}
