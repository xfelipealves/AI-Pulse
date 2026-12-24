import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const SECURITY = '/usr/bin/security'

/** Exit code of `security` for an item that does not exist. */
const NOT_FOUND = 44

/**
 * Reads a generic password from the login Keychain; undefined when the item does not exist.
 * Throws when the Keychain could not be read (locked, denied, timeout): that says nothing about the login.
 */
export async function readKeychain(service: string, security = SECURITY): Promise<string | undefined> {
  const result = await execFileAsync(security, ['find-generic-password', '-s', service, '-w'], { timeout: 10_000 }).then(
    ({ stdout }) => ({ secret: stdout.trim() || undefined, failed: false }),
    // Only the exit code is kept, since the error may carry command output.
    (error: { code?: unknown }) => ({ secret: undefined, failed: error.code !== NOT_FOUND })
  )
  if (result.failed) throw new Error('The Keychain could not be read')
  return result.secret
}

export async function deleteKeychain(service: string): Promise<void> {
  await execFileAsync(SECURITY, ['delete-generic-password', '-s', service], { timeout: 10_000 }).catch(() => undefined)
}

export type KeychainReader = (service: string) => Promise<string | undefined>
