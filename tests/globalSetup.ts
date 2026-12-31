import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

/** `ai-pulse-test-<process>-<random>`. The process tells a folder in use from one that a killed run left behind. */
const FOLDER = /^ai-pulse-test-(\d+)-/

/**
 * Gives the whole run one temporary folder, and deletes it at the end. The test files inherit it as `TMPDIR`, so
 * whatever they create in `tmpdir()` goes with it, also when a test fails or the run is interrupted.
 */
export default function setup(): () => void {
  const shared = tmpdir()
  for (const name of readdirSync(shared)) if (isAbandoned(name)) remove(path.join(shared, name))

  const folder = mkdtempSync(path.join(shared, `ai-pulse-test-${process.pid}-`))
  process.env.TMPDIR = folder
  const finish = (): void => {
    process.env.TMPDIR = shared
    remove(folder)
  }
  // After Ctrl-C, Vitest exits without calling the function that it got from here.
  process.once('exit', finish)
  return finish
}

function isAbandoned(name: string): boolean {
  const owner = FOLDER.exec(name)?.[1]
  return owner !== undefined && !isRunning(Number(owner))
}

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0)
  } catch (error) {
    // Any other error is about a process that exists, such as one of another user.
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

/** Retries, since a test that was interrupted may still be writing. What stays is deleted by the next run. */
function remove(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
  } catch {
    // Not worth failing the tests.
  }
}
