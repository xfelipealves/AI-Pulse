import { execFileSync, spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { loadCursor, parseUsage, userIdFromToken } from '../src/main/providers/cursor'
import { HttpError } from '../src/main/providers/http'
import { idToken, tempDir } from './helpers'

const token = idToken({ sub: 'google-oauth2|user_123' })
const summary = {
  billingCycleEnd: '2026-10-26T20:57:52.000Z',
  membershipType: 'pro',
  individualUsage: { plan: { used: 2000, limit: 2000, autoPercentUsed: 49.79, apiPercentUsed: 100, totalPercentUsed: 51.07 } }
}

describe('loadCursor', () => {
  it('prefers the Cursor CLI session and shows the three plan meters', async () => {
    const fetch = vi.fn(async (url: string) => (url.endsWith('/auth/me') ? { email: 'c@example.com' } : summary))
    const readAppState = vi.fn()

    const accounts = await loadCursor({ home: '/nowhere', readKeychain: async (service) => (service === 'cursor-access-token' ? token : undefined), readAppState, fetch })

    expect(readAppState).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledWith('https://cursor.com/api/usage-summary', { Cookie: `WorkosCursorSessionToken=user_123%3A%3A${token}` })
    expect(accounts).toEqual([
      {
        id: 'cursor:user_123',
        provider: 'cursor',
        email: 'c@example.com',
        plan: 'Cursor Pro',
        active: true,
        windows: [
          { label: 'Total', usedPercent: 51.07, resetsAt: summary.billingCycleEnd },
          { label: 'Cursor', usedPercent: 49.79, resetsAt: summary.billingCycleEnd },
          { label: 'Other', usedPercent: 100, resetsAt: summary.billingCycleEnd }
        ]
      }
    ])
  })

  it('falls back to the Cursor app login and its cached email', async () => {
    const fetch = vi.fn(async (url: string) => (url.endsWith('/auth/me') ? Promise.reject(new HttpError(500)) : summary))
    const [account] = await loadCursor({ home: '/nowhere', readKeychain: async () => undefined, readAppState: async () => ({ accessToken: token, email: 'app@example.com' }), fetch })
    expect(account.email).toBe('app@example.com')
  })

  it('asks for the email of each user only until it is known', async () => {
    const emails = new Map<string, string>()
    let user = 'user_1'
    let online = false
    const fetch = vi.fn(async (url: string) => (!url.endsWith('/auth/me') ? summary : online ? { email: `${user}@example.com` } : Promise.reject(new HttpError(500))))
    const load = async (): Promise<string | undefined> => {
      const [account] = await loadCursor({ home: '/nowhere', readKeychain: async () => idToken({ sub: `auth0|${user}` }), readAppState: async () => undefined, emails, fetch })
      return account.email
    }
    const questions = (): number => fetch.mock.calls.filter(([url]) => url.endsWith('/auth/me')).length

    expect(await load()).toBeUndefined()
    online = true
    expect([await load(), await load(), await load()]).toEqual(Array(3).fill('user_1@example.com'))
    expect(questions()).toBe(2)
    user = 'user_2'
    expect(await load()).toBe('user_2@example.com')
    expect(questions()).toBe(3)
  })

  it("reads the Cursor app's own database, also while Cursor is writing to it", async () => {
    const home = await tempDir()
    const folder = path.join(home, 'Library/Application Support/Cursor/User/globalStorage')
    const database = path.join(folder, 'state.vscdb')
    await mkdir(folder, { recursive: true })
    const load = (): ReturnType<typeof loadCursor> => loadCursor({ home, readKeychain: async () => undefined, fetch: async () => Promise.reject(new HttpError(500)) })
    expect(await load()).toEqual([])

    const rows = { accessToken: token, cachedEmail: "o'neil@example.com", other: 'x' }
    const inserts = Object.entries(rows).map(([key, value]) => `insert into ItemTable values ('cursorAuth/${key}', '${value.replaceAll("'", "''")}');`)
    execFileSync('/usr/bin/sqlite3', [database, `create table ItemTable (key text, value blob); ${inserts.join(' ')}`])
    expect(await load()).toMatchObject([{ id: 'cursor:user_123', email: "o'neil@example.com" }])

    const writer = spawn('/usr/bin/sqlite3', [database], { stdio: ['pipe', 'pipe', 'inherit'] })
    writer.stdin.write('begin exclusive; select 1;\n')
    await new Promise((resolve) => writer.stdout.once('data', resolve))
    setTimeout(() => writer.stdin.end('commit;\n'), 300)
    expect(await load()).toHaveLength(1)

    await writeFile(database, 'not a database')
    await expect(load()).rejects.toThrow('The Cursor database could not be read')
  })

  it('uses the Cursor app login when the CLI left an expired or unreadable token behind', async () => {
    const appToken = idToken({ sub: 'google-oauth2|user_app' })
    const readAppState = async () => ({ accessToken: appToken, email: 'app@example.com' })
    let status = 401
    const fetch = vi.fn(async (url: string, headers: Record<string, string>) => {
      if (!headers.Cookie.includes('user_app')) throw new HttpError(status)
      return url.endsWith('/auth/me') ? { email: 'app@example.com' } : summary
    })

    for (const [cliToken, answer] of [
      [token, 401],
      [token, 403],
      ['not-a-jwt', 401]
    ] as const) {
      status = answer
      const accounts = await loadCursor({ home: '/nowhere', readKeychain: async () => cliToken, readAppState, fetch })
      expect(accounts).toMatchObject([{ email: 'app@example.com', windows: [{ usedPercent: 51.07 }, {}, {}] }])
      expect(accounts[0].error).toBeUndefined()
    }
  })

  it('reports an unreadable Keychain only when the app has no login either', async () => {
    const options = { home: '/nowhere', readKeychain: async () => Promise.reject(new Error('locked')), fetch: async () => summary }
    await expect(loadCursor({ ...options, readAppState: async () => undefined })).rejects.toThrow('locked')
    expect(await loadCursor({ ...options, readAppState: async () => ({ accessToken: token }) })).toHaveLength(1)
  })

  it('does not try the app login when the CLI session works or the service is down', async () => {
    const readAppState = vi.fn()
    const [account] = await loadCursor({ home: '/nowhere', readKeychain: async () => token, readAppState, fetch: async () => Promise.reject(new HttpError(500)) })
    expect(account.error).toBe('Usage unavailable')
    expect(readAppState).not.toHaveBeenCalled()
  })

  it('returns nothing when Cursor is not signed in, and reports a rejected session', async () => {
    expect(await loadCursor({ home: '/nowhere', readKeychain: async () => undefined, readAppState: async () => undefined })).toEqual([])
    expect(await loadCursor({ home: '/nowhere', readKeychain: async () => 'not-a-jwt' })).toEqual([])
    const [account] = await loadCursor({ home: '/nowhere', readKeychain: async () => token, fetch: async () => Promise.reject(new HttpError(401)) })
    expect(account.error).toBe('Session expired. Sign in to Cursor again.')
  })
})

describe('parseUsage', () => {
  it('derives the total from used and limit when no percentage is given', () => {
    expect(parseUsage({ individualUsage: { plan: { used: 50, limit: 200 } } })).toEqual([{ label: 'Total', usedPercent: 25, resetsAt: undefined }])
    expect(parseUsage({ individualUsage: { plan: { used: 50, limit: 0 } } })).toEqual([])
  })
})

describe('userIdFromToken', () => {
  it('takes the last segment of the subject', () => {
    expect(userIdFromToken(token)).toBe('user_123')
    expect(userIdFromToken(undefined)).toBeUndefined()
  })
})
