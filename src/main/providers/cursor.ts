import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Account, UsageWindow } from '../../shared/types'
import { NO_ACCESS, capitalize, failureMessage, fetchJson, percent, record, text, usageAnswer, type FetchJson } from './http'
import { readKeychain, type KeychainReader } from './keychain'

const execFileAsync = promisify(execFile)
const USAGE_URL = 'https://cursor.com/api/usage-summary'
const ME_URL = 'https://cursor.com/api/auth/me'
const STATE_DB = 'Library/Application Support/Cursor/User/globalStorage/state.vscdb'
/** Where the Cursor CLI (`cursor-agent`) keeps its session. */
const AGENT_KEYCHAIN_SERVICE = 'cursor-access-token'
const EXPIRED = 'Session expired. Sign in to Cursor again.'

export type CursorState = { accessToken?: string; email?: string; membership?: string }

export type CursorOptions = {
  home: string
  readKeychain?: KeychainReader
  /** Defaults to reading the Cursor app's local state database with the system `sqlite3`. */
  readAppState?: () => Promise<CursorState | undefined>
  /** The email of each user ID already asked for. Keep it between calls, so that a refresh costs one request instead of two. */
  emails?: Map<string, string>
  fetch?: FetchJson
}

/**
 * The signed-in Cursor account: the CLI session or, when there is none or it no longer works,
 * the Cursor app.
 */
export async function loadCursor(options: CursorOptions): Promise<Account[]> {
  let failure: unknown
  const readCliState = async (): Promise<CursorState> => ({ accessToken: await (options.readKeychain ?? readKeychain)(AGENT_KEYCHAIN_SERVICE) })
  const readApp = options.readAppState ?? (() => readAppState(path.join(options.home, STATE_DB)))
  let refused: Account[] = []
  for (const readState of [readCliState, readApp]) {
    const state = await readState().catch((error: unknown) => void (failure = error))
    const userId = userIdFromToken(state?.accessToken)
    if (!state?.accessToken || !userId) continue
    const account = await loadAccount(state, userId, options)
    if (account.error !== EXPIRED && account.error !== NO_ACCESS) return [account]
    refused = [account]
  }
  if (refused.length === 0 && failure) throw failure
  return refused
}

/** The three meters Cursor's dashboard shows for the billing cycle: total, Cursor models (`Cursor`) and other models (`Other`). */
async function loadAccount(state: CursorState, userId: string, { fetch = fetchJson, emails = new Map() }: CursorOptions): Promise<Account> {
  const headers = { Cookie: `WorkosCursorSessionToken=${userId}%3A%3A${state.accessToken}` }
  // The person is part of the ID: the CLI session has no email to notice that somebody else signed in.
  const account: Account = { id: `cursor:${userId}`, provider: 'cursor', email: state.email, active: true, windows: [] }
  try {
    const askEmail = async (): Promise<string | undefined> => text(record(await fetch(ME_URL, headers).catch(() => undefined))?.email)
    const [summary, email] = await Promise.all([fetch(USAGE_URL, headers), emails.get(userId) ?? askEmail()])
    if (email) emails.set(userId, email)
    const membership = text(record(summary)?.membershipType) ?? state.membership
    return {
      ...account,
      email: email ?? account.email,
      plan: membership ? `Cursor ${capitalize(membership)}` : undefined,
      windows: parseUsage(summary)
    }
  } catch (error) {
    return { ...account, error: failureMessage(error, EXPIRED) }
  }
}

export function parseUsage(body: unknown): UsageWindow[] {
  const data = usageAnswer(body, ['individualUsage', 'billingCycleEnd', 'membershipType'])
  const plan = record(record(data.individualUsage)?.plan)
  const resetsAt = text(data.billingCycleEnd)
  const used = typeof plan?.used === 'number' ? plan.used : undefined
  const limit = typeof plan?.limit === 'number' && plan.limit > 0 ? plan.limit : undefined
  const total = percent(plan?.totalPercentUsed) ?? (used !== undefined && limit ? percent((used / limit) * 100) : undefined)
  const meters: Array<[string, number | undefined]> = [
    ['Total', total],
    ['Cursor', percent(plan?.autoPercentUsed)],
    ['Other', percent(plan?.apiPercentUsed)]
  ]
  return meters.flatMap(([label, usedPercent]) => (usedPercent === undefined ? [] : [{ label, usedPercent, resetsAt }]))
}

/** Cursor tokens carry `sub: "<provider>|<userId>"`; the web session cookie needs the user ID. */
export function userIdFromToken(token: string | undefined): string | undefined {
  const payload = token?.split('.')[1]
  if (!payload) return undefined
  try {
    const sub = text(record(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')))?.sub)
    return sub?.split('|').at(-1)
  } catch {
    return undefined
  }
}

/** Undefined when the Cursor app is not installed. Throws when its database could not be read: that says nothing about the login. */
async function readAppState(dbPath: string): Promise<CursorState | undefined> {
  const missing = await access(dbPath).then(
    () => false,
    () => true
  )
  if (missing) return undefined
  const query = "select key, value from ItemTable where key in ('cursorAuth/accessToken', 'cursorAuth/cachedEmail', 'cursorAuth/stripeMembershipType')"
  // Cursor locks the database for a moment whenever it saves something.
  const { stdout } = await execFileAsync('/usr/bin/sqlite3', ['-readonly', '-json', '-cmd', '.timeout 5000', dbPath, query], { timeout: 10_000 }).catch(() => {
    // The error may carry command output, so it is dropped.
    throw new Error('The Cursor database could not be read')
  })
  const rows = JSON.parse(stdout || '[]') as Array<{ key: string; value: string }>
  const value = (key: string): string | undefined => rows.find((row) => row.key === `cursorAuth/${key}`)?.value || undefined
  return { accessToken: value('accessToken'), email: value('cachedEmail'), membership: value('stripeMembershipType') }
}
