import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { findGeminiOAuthClient, loadGemini, parseQuota } from '../src/main/providers/gemini'
import { HttpError } from '../src/main/providers/http'
import { loadMiniMax, parseRemains } from '../src/main/providers/minimax'
import { loadOpenCode } from '../src/main/providers/opencode'
import { KEY_PROBLEMS } from '../src/main/settings'
import { idToken, tempDir } from './helpers'

const NOW = Date.parse('2026-10-06T12:00:00.000Z')

async function geminiHome(expiry: number, refreshToken = 'refresh'): Promise<string> {
  const home = await tempDir()
  await mkdir(path.join(home, '.gemini'))
  await writeFile(path.join(home, '.gemini/oauth_creds.json'), JSON.stringify({ access_token: 'old', refresh_token: refreshToken, expiry_date: expiry, id_token: idToken({ email: 'g@example.com' }) }))
  return home
}

describe('loadGemini', () => {
  it('uses a valid token and reports one meter per model family', async () => {
    const fetch = vi.fn(async (url: string) =>
      url.endsWith(':loadCodeAssist')
        ? { cloudaicompanionProject: 'proj-1', paidTier: { name: 'Gemini Code Assist Standard' } }
        : {
            buckets: [
              { modelId: 'gemini-2.5-pro', remainingFraction: 0.25, resetTime: '2026-10-07T00:00:00Z' },
              { modelId: 'gemini-2.5-flash', remainingFraction: 0.9 },
              { modelId: 'gemini-2.5-flash-lite', remainingFraction: 1 }
            ]
          }
    )

    const [account] = await loadGemini({ home: await geminiHome(NOW + 3_600_000), fetch, now: () => NOW })

    expect(fetch).toHaveBeenCalledWith('https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota', { Authorization: 'Bearer old' }, { project: 'proj-1' })
    expect(account).toMatchObject({ email: 'g@example.com', plan: 'Gemini Code Assist Standard' })
    expect(account.windows.map((window) => [window.label, window.usedPercent])).toEqual([
      ['Flash', 10],
      ['Flash Lite', 0],
      ['Pro', 75]
    ])
  })

  it('renews an expired token in memory once an hour, and explains a missing license', async () => {
    const home = await geminiHome(NOW - 1)
    const saved = await readFile(path.join(home, '.gemini/oauth_creds.json'), 'utf8')
    let renewals = 0
    const fetch = vi.fn(async (url: string, headers: Record<string, string>) => {
      if (url === 'https://oauth2.googleapis.com/token') return { access_token: `new-${++renewals}`, expires_in: 3600 }
      expect(headers.Authorization).toBe(`Bearer new-${renewals}`)
      throw new HttpError(403)
    })

    for (const [minute, expected] of [
      [0, 1],
      [58, 1],
      [60, 2]
    ]) {
      const [account] = await loadGemini({ home, findOAuthClient: async () => ({ clientId: 'id', clientSecret: 'secret' }), fetch, now: () => NOW + minute * 60_000 })
      expect(account.error).toBe('This Google account has no Gemini CLI quota.')
      expect(renewals).toBe(expected)
    }
    expect(await readFile(path.join(home, '.gemini/oauth_creds.json'), 'utf8')).toBe(saved)
  })

  it('tells a missing CLI from a login that Google no longer renews', async () => {
    const home = await geminiHome(NOW - 1, 'never-renewed')
    const [withoutCli] = await loadGemini({ home, findOAuthClient: async () => undefined, fetch: vi.fn(), now: () => NOW })
    expect(withoutCli.error).toBe('Could not find the Gemini CLI, which is needed to renew this login.')

    const [rejected] = await loadGemini({
      home,
      findOAuthClient: async () => ({ clientId: 'id', clientSecret: 'other' }),
      fetch: async () => Promise.reject(new HttpError(400)),
      now: () => NOW + 7_200_000
    })
    expect(rejected.error).toBe('Session expired. Run `gemini` to sign in again.')
  })

  it('finds the OAuth client of a Gemini CLI installed anywhere in PATH', async () => {
    const root = await tempDir()
    const cli = path.join(root, 'lib/node_modules/@google/gemini-cli')
    await mkdir(path.join(cli, 'bundle'), { recursive: true })
    await mkdir(path.join(root, 'bin'))
    await writeFile(path.join(cli, 'package.json'), JSON.stringify({ name: '@google/gemini-cli' }))
    await writeFile(path.join(cli, 'bundle/chunk.js'), 'var OAUTH_CLIENT_ID = "invented.example.com";\nvar OAUTH_CLIENT_SECRET = "invented-value";')
    await symlink(path.join(cli, 'bundle/chunk.js'), path.join(root, 'bin/gemini'))

    expect(await findGeminiOAuthClient(['/missing', path.join(root, 'bin')].join(path.delimiter))).toEqual({ clientId: 'invented.example.com', clientSecret: 'invented-value' })
    expect(await findGeminiOAuthClient('/missing')).toBeUndefined()
  })

  it('returns nothing without a Gemini CLI login', async () => {
    expect(await loadGemini({ home: await tempDir() })).toEqual([])
    expect(parseQuota({})).toEqual([])
  })
})

describe('loadOpenCode', () => {
  it('reads rolling, weekly and monthly usage with the API key', async () => {
    const fetch = vi.fn(async () => ({ usage: { rolling: { usagePercent: 12, resetInSec: 3600 }, weekly: { usagePercent: 40, resetInSec: 86_400 }, monthly: { usagePercent: 5 } } }))

    const [account] = await loadOpenCode({ home: await tempDir(), apiKey: 'key', fetch, now: () => NOW })

    expect(fetch).toHaveBeenCalledWith('https://opencode.ai/zen/go/v1/usage', { Authorization: 'Bearer key' })
    expect(account.windows).toEqual([
      { label: '5h', usedPercent: 12, resetsAt: '2026-10-06T13:00:00.000Z' },
      { label: 'Weekly', usedPercent: 40, resetsAt: '2026-10-07T12:00:00.000Z' },
      { label: 'Monthly', usedPercent: 5, resetsAt: undefined }
    ])
  })

  it('asks for a key when none is available', async () => {
    const [account] = await loadOpenCode({ home: await tempDir(), env: {} })
    expect(account.error).toBe('Add your OpenCode Go API key in Settings.')
  })
})

describe('loadMiniMax', () => {
  it('reads the general bucket from the regional API', async () => {
    const fetch = vi.fn(async () => ({
      base_resp: { status_code: 0 },
      model_remains: [
        { model_name: 'video', current_interval_remaining_percent: 1 },
        {
          model_name: 'general',
          current_interval_remaining_percent: 70,
          end_time: 1_791_400_000_000,
          current_weekly_usage_count: 300,
          current_weekly_total_count: 1000,
          weekly_end_time: 1_791_800_000
        }
      ]
    }))

    const [account] = await loadMiniMax({ apiKey: 'key', region: 'cn', fetch })

    expect(fetch).toHaveBeenCalledWith('https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains', { Authorization: 'Bearer key' })
    expect(account.windows).toEqual([
      { label: 'Interval', usedPercent: 30, resetsAt: new Date(1_791_400_000_000).toISOString() },
      { label: 'Weekly', usedPercent: 70, resetsAt: new Date(1_791_800_000_000).toISOString() }
    ])
  })

  it('surfaces API errors and missing keys', async () => {
    expect((await loadMiniMax({ region: 'global' }))[0].error).toBe('Add your MiniMax API key in Settings.')
    expect((await loadMiniMax({ apiKey: 'k', region: 'global', fetch: async () => ({ base_resp: { status_code: 1004, status_msg: 'invalid api key' } }) }))[0].error).toBe('invalid api key')
    expect(parseRemains({})).toEqual([])
  })
})

describe('a saved API key that cannot be used', () => {
  it.each(['waiting', 'unreadable'] as const)('is explained on the card, and no other key takes its place: %s', async (keyProblem) => {
    const fetch = vi.fn()
    const [opencode] = await loadOpenCode({ home: await tempDir(), keyProblem, env: { OPENCODE_API_KEY: 'another-account' }, fetch })
    const [minimax] = await loadMiniMax({ keyProblem, region: 'global', fetch })

    expect(KEY_PROBLEMS[keyProblem]).toContain('saved API key')
    expect([opencode.error, minimax.error]).toEqual([KEY_PROBLEMS[keyProblem], KEY_PROBLEMS[keyProblem]])
    expect(fetch).not.toHaveBeenCalled()
  })
})
