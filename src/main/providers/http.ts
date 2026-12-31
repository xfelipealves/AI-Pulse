import { createHash } from 'node:crypto'

export class HttpError extends Error {
  constructor(
    readonly status: number,
    /** From `Retry-After`, when the server sent one. */
    readonly retryAfterMs?: number,
    /** The answer was a web page, so it came from something in between, such as a firewall or a proxy. */
    readonly webPage = false
  ) {
    super(`HTTP ${status}`)
  }
}

/** GET by default; a `body` is sent as a JSON POST, or form-encoded when it is a URLSearchParams. */
export type FetchJson = (url: string, headers: Record<string, string>, body?: Record<string, unknown> | URLSearchParams) => Promise<unknown>

const request: FetchJson = async (url, headers, body) => {
  const init: RequestInit = { headers: { Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(15_000) }
  if (body instanceof URLSearchParams) Object.assign(init, { method: 'POST', body })
  else if (body) Object.assign(init, { method: 'POST', body: JSON.stringify(body), headers: { ...init.headers, 'Content-Type': 'application/json' } })
  const response = await fetch(url, init)
  if (!response.ok) throw new HttpError(response.status, retryAfter(response.headers.get('retry-after')), /^text\/html\b/i.test(response.headers.get('content-type') ?? ''))
  return response.json()
}

function retryAfter(value: string | null): number | undefined {
  if (!value) return undefined
  const ms = /^\d+$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return ms > 0 ? ms : undefined
}

const FIRST_WAIT_MS = 60_000
const LONGEST_WAIT_MS = 60 * 60_000
const LONGEST_GUESS_MS = 15 * 60_000

/** A URL and login that is not asked again until `until`, and the `status` it answered last. */
type Wait = { status: number; since: number; until: number; next: number }

/**
 * After a 429 or a refused login, fails the same way at once instead of calling again until
 * `Retry-After` has passed, or for 1, 2, 4, 8 and then 15 minutes without that header.
 * Each URL and login waits on its own, so a new login is tried right away.
 */
export function withBackoff(fetch: FetchJson, now: () => number = Date.now, waits = new Map<string, Wait>()): FetchJson {
  return async (url, headers, body) => {
    const key = createHash('sha256')
      .update(JSON.stringify([url, headers, body instanceof URLSearchParams ? body.toString() : body]))
      .digest('hex')
    const wait = waits.get(key)
    // Before `since`, the clock was set back and the time left is unknown, so ask again.
    if (wait && now() >= wait.since && now() < wait.until) throw new HttpError(wait.status, wait.until - now())
    try {
      const result = await fetch(url, headers, body)
      waits.delete(key)
      return result
    } catch (error) {
      if (error instanceof HttpError && (error.status === 429 || refusedLogin(error, body))) {
        const guess = wait?.next ?? FIRST_WAIT_MS
        waits.set(key, { status: error.status, since: now(), until: now() + Math.min(error.retryAfterMs ?? guess, LONGEST_WAIT_MS), next: Math.min(guess * 2, LONGEST_GUESS_MS) })
      }
      throw error
    }
  }
}

/** A form is only sent to renew a login, and OAuth servers answer 400 when they no longer accept it. */
function refusedLogin(error: HttpError, body: unknown): boolean {
  return !error.webPage && (error.status === 401 || (error.status === 400 && body instanceof URLSearchParams))
}

const waits = new Map<string, Wait>()
export const fetchJson: FetchJson = withBackoff(request, Date.now, waits)

/** Lets the next refresh try refused logins again, for one that the user asked for. A rate limit still holds. */
export function forgetRefusedLogins(): void {
  for (const [key, wait] of waits) if (wait.status !== 429) waits.delete(key)
}

export const NO_ACCESS = 'This account has no access to its usage data.'

/**
 * The card's message for a failed request. All providers answer 401 to a login they do not accept,
 * so signing in again does not help with a 403.
 */
export function failureMessage(error: unknown, rejected: string): string {
  if (!(error instanceof HttpError) || error.webPage) return 'Usage unavailable'
  return error.status === 401 ? rejected : error.status === 403 ? NO_ACCESS : 'Usage unavailable'
}

const KNOWN_WINDOWS: Array<[label: string, seconds: number]> = [
  ['5h', 5 * 3600],
  ['Weekly', 7 * 24 * 3600]
]

export function windowLabel(seconds: number | undefined): string {
  if (!seconds) return 'Limit'
  // Lengths can be a little off, such as 299 minutes; Codex allows for 5% too.
  const known = KNOWN_WINDOWS.find(([, length]) => Math.abs(seconds - length) <= length * 0.05)
  if (known) return known[0]
  const hours = seconds / 3600
  if (hours >= 24 && hours % 24 === 0) return `${hours / 24}d`
  return Number.isInteger(hours) ? `${hours}h` : `${Math.round(seconds / 60)}m`
}

export function percent(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : undefined
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

/**
 * The body of a usage answer. Throws when it has none of the fields the provider sends to every account:
 * an error or a new format says nothing about the usage, unlike a known field that is empty.
 */
export function usageAnswer(body: unknown, fields: string[]): Record<string, unknown> {
  const data = record(body)
  if (!data || !fields.some((field) => field in data)) throw new Error('Unexpected answer')
  return data
}

export function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

export function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}
