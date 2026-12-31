import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const SECURITY = '/usr/bin/security'
const UNREADABLE = 'The Keychain could not be read'

/** Exit code of `security` for an item that does not exist. */
const NOT_FOUND = 44
/** Exit code when macOS could not show its prompt, so nobody has refused anything. */
const NOT_ASKED = 36

const REFUSED_WAIT_MS = 15 * 60_000
/** When each refused item was asked for. Without a wait, the prompt would come back on every refresh. */
const refusals = new Map<string, number>()

/** Forgets the refusals, for a refresh that the user asked for. */
export function askKeychainAgain(): void {
  refusals.clear()
}

/**
 * Reads a generic password from the login Keychain; undefined when the item does not exist.
 * Throws when the Keychain could not be read (locked, denied, timeout): that says nothing about the login.
 * After a refusal, it fails for 15 minutes without asking again.
 */
export async function readKeychain(service: string, security = SECURITY, now: () => number = Date.now): Promise<string | undefined> {
  const waited = now() - (refusals.get(service) ?? -Infinity)
  // Less than nothing: the clock was set back, so ask again.
  if (waited >= 0 && waited < REFUSED_WAIT_MS) throw new Error(UNREADABLE)
  refusals.delete(service)
  const result = await execFileAsync(security, ['find-generic-password', '-s', service, '-w'], { timeout: 10_000 }).then(
    ({ stdout }) => ({ secret: stdout.trim() || undefined, failed: false }),
    // Only the exit code is kept, since the error may carry command output.
    (error: { code?: unknown }) => {
      // A timeout has no exit code: the Mac may just be busy.
      if (typeof error.code === 'number' && error.code !== NOT_FOUND && error.code !== NOT_ASKED) refusals.set(service, now())
      return { secret: undefined, failed: error.code !== NOT_FOUND }
    }
  )
  if (result.failed) throw new Error(UNREADABLE)
  return result.secret
}

export async function deleteKeychain(service: string): Promise<void> {
  await execFileAsync(SECURITY, ['delete-generic-password', '-s', service], { timeout: 10_000 }).catch(() => undefined)
}

export type KeychainReader = (service: string) => Promise<string | undefined>
