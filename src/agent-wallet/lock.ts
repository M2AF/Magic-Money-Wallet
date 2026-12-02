/**
 * One service per data folder. Two processes on the same folder would each keep
 * their own copy of the payout journal, so caps could be counted twice or not
 * at all. The lock file holds the owner's pid; a lock left by a process that is
 * no longer running is replaced.
 */
import * as fs from 'node:fs'
import { join } from 'node:path'

export const LOCK_FILE = 'service.lock'
export const LOCK_HELD = 'Another agent wallet service is already running for this data folder.'

export interface LockFs {
  openSync(path: string, flags: string, mode?: number): number
  writeSync(fd: number, data: string): number
  closeSync(fd: number): void
  readFileSync(path: string, encoding: 'utf8'): string
  unlinkSync(path: string): void
}
const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
}

/** Acquire the folder lock or throw. Returns a release function. */
export function acquireLock(dir: string, options: { pid?: number; isAlive?: (pid: number) => boolean; fs?: LockFs } = {}): () => void {
  const io = options.fs ?? (fs as unknown as LockFs)
  const pid = options.pid ?? process.pid
  const isAlive = options.isAlive ?? alive
  const path = join(dir, LOCK_FILE)
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = io.openSync(path, 'wx', 0o600)
      try { io.writeSync(fd, String(pid)) } finally { io.closeSync(fd) }
      let released = false
      return () => {
        if (released) return
        released = true
        try { if (io.readFileSync(path, 'utf8').trim() === String(pid)) io.unlinkSync(path) } catch { /* already gone */ }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      let holder = NaN
      try { holder = Number.parseInt(io.readFileSync(path, 'utf8').trim(), 10) } catch { /* unreadable: treat as held */ }
      if (!Number.isSafeInteger(holder) || holder <= 0 || holder === pid || isAlive(holder)) throw new Error(LOCK_HELD)
      try { io.unlinkSync(path) } catch { throw new Error(LOCK_HELD) } // stale: try again once
    }
  }
  throw new Error(LOCK_HELD)
}
