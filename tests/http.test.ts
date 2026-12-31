import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpError, NO_ACCESS, failureMessage, fetchJson, forgetRefusedLogins, percent, windowLabel, withBackoff } from '../src/main/providers/http'

const servers: Server[] = []
afterEach(() => servers.splice(0).forEach((server) => server.close()))

async function serve(handler: (request: IncomingMessage, response: ServerResponse, body: string) => void): Promise<string> {
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk)).on('end', () => handler(request, response, body))
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const failure = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => undefined,
    (error: unknown) => error
  )

describe('fetchJson', () => {
  it('sends GET, JSON and form requests', async () => {
    const url = await serve((request, response, body) => response.end(JSON.stringify({ method: request.method, type: request.headers['content-type'], token: request.headers.authorization, body })))

    expect(await fetchJson(url, { Authorization: 'Bearer invented' })).toEqual({ method: 'GET', token: 'Bearer invented', body: '' })
    expect(await fetchJson(url, {}, { project: 'p' })).toMatchObject({ method: 'POST', type: 'application/json', body: '{"project":"p"}' })
    expect(await fetchJson(url, {}, new URLSearchParams({ a: '1' }))).toMatchObject({ method: 'POST', type: expect.stringMatching(/^application\/x-www-form-urlencoded/), body: 'a=1' })
  })

  it('reports the status, and Retry-After as seconds or as a date', async () => {
    const headers: Record<string, string> = { '/seconds': '120', '/date': new Date(Date.now() + 60_000).toUTCString(), '/past': new Date(0).toUTCString() }
    const url = await serve((request, response) => {
      const value = headers[request.url!]
      response.writeHead(503, value ? { 'Retry-After': value } : {}).end()
    })
    const wait = async (path: string): Promise<unknown> => ((await failure(fetchJson(url + path, {}))) as HttpError).retryAfterMs

    expect(await failure(fetchJson(url, {}))).toMatchObject({ status: 503, retryAfterMs: undefined })
    expect(await wait('/seconds')).toBe(120_000)
    expect(await wait('/date')).toBeGreaterThan(55_000)
    expect(await wait('/past')).toBeUndefined()
  })

  it('does not send the token along when redirected to another origin', async () => {
    const elsewhere = await serve((request, response) => response.end(JSON.stringify({ token: request.headers.authorization ?? null, cookie: request.headers.cookie ?? null })))
    const url = await serve((_request, response) => response.writeHead(302, { Location: elsewhere }).end())

    expect(await fetchJson(url, { Authorization: 'Bearer invented', Cookie: 'session=invented' })).toEqual({ token: null, cookie: null })
  })

  it('tries a refused login again when the user asks for it, but still respects a rate limit', async () => {
    const asked: string[] = []
    const url = await serve((request, response) => {
      asked.push(request.url!)
      response.writeHead(request.url === '/refused' ? 401 : 429).end()
    })
    const refresh = async (): Promise<number> => {
      await failure(fetchJson(`${url}/refused`, {}))
      await failure(fetchJson(`${url}/limited`, {}))
      return asked.length
    }

    expect([await refresh(), await refresh()]).toEqual([2, 2])
    forgetRefusedLogins()
    expect(await refresh()).toBe(3)
    expect(asked).toEqual(['/refused', '/limited', '/refused'])
  })
})

describe('failureMessage', () => {
  it('asks to sign in again only when the provider rejected the login', async () => {
    const answers: Record<string, [status: number, type: string]> = {
      '/rejected': [401, 'application/json'],
      '/no-access': [403, 'application/json; charset=utf-8'],
      '/firewall': [403, 'text/html; charset=UTF-8'],
      '/proxy': [401, 'text/html'],
      '/down': [502, 'text/html']
    }
    const url = await serve((request, response) => {
      const [status, type] = answers[request.url!]
      response.writeHead(status, { 'Content-Type': type }).end(type.startsWith('text/html') ? '<html>Just a moment...</html>' : '{"error":"invented"}')
    })
    const message = async (path: string): Promise<string> => failureMessage(await failure(fetchJson(url + path, {})), 'Sign in again.')

    expect(await message('/rejected')).toBe('Sign in again.')
    expect(await message('/no-access')).toBe(NO_ACCESS)
    for (const path of ['/firewall', '/proxy', '/down']) expect(await message(path)).toBe('Usage unavailable')
    expect(failureMessage(new TypeError('fetch failed'), 'Sign in again.')).toBe('Usage unavailable')
  })
})

describe('withBackoff', () => {
  const setup = () => {
    let time = 0
    const answer = vi.fn(async (): Promise<unknown> => Promise.reject(new HttpError(429)))
    const fetch = withBackoff(answer, () => time)
    const call = (token = 'a') => failure(fetch('https://example.com/usage', { Authorization: token }))
    return { answer, call, wait: (ms: number) => (time += ms) }
  }

  it('waits longer after each 429 without Retry-After, up to 15 minutes', async () => {
    const { answer, call, wait } = setup()
    // A refresh every 20 seconds, as while Codex or Claude Code are working.
    for (let elapsed = 0; elapsed < 60 * 60_000; elapsed += 20_000) {
      expect(await call()).toMatchObject({ status: 429 })
      wait(20_000)
    }
    // At 0, 1, 3, 7, 15, 30 and 45 minutes.
    expect(answer).toHaveBeenCalledTimes(7)
  })

  it('respects Retry-After, within an hour', async () => {
    const { answer, call, wait } = setup()
    answer.mockRejectedValueOnce(new HttpError(429, 300_000)).mockRejectedValueOnce(new HttpError(429, 24 * 60 * 60_000))
    await call()
    wait(299_999)
    await call()
    expect(answer).toHaveBeenCalledTimes(1)
    wait(1)
    await call()
    expect(answer).toHaveBeenCalledTimes(2)
    wait(60 * 60_000)
    await call()
    expect(answer).toHaveBeenCalledTimes(3)
  })

  it('does not wait for days when the clock is set back', async () => {
    const { answer, call, wait } = setup()
    await call()
    wait(-24 * 60 * 60_000)
    await call()
    expect(answer).toHaveBeenCalledTimes(2)
    await call()
    expect(answer).toHaveBeenCalledTimes(2)
  })

  it('keeps reporting a refused login without asking each minute, and tries a new one right away', async () => {
    const { answer, call, wait } = setup()
    answer.mockRejectedValue(new HttpError(401))
    for (let minute = 0; minute < 24 * 60; minute++) {
      expect(await call('expired')).toMatchObject({ status: 401 })
      wait(60_000)
    }
    // At 0, 1, 3 and 7 minutes, and then at the 95 quarters of an hour left in the day.
    expect(answer).toHaveBeenCalledTimes(4 + 95)

    answer.mockResolvedValue({})
    expect(await call('renewed')).toBeUndefined()
  })

  it('waits after a refused renewal, but not for the renewal of another login', async () => {
    const answer = vi.fn(async () => Promise.reject(new HttpError(400)))
    const fetch = withBackoff(answer, () => 0)
    const renew = (refreshToken: string) => failure(fetch('https://example.com/token', {}, new URLSearchParams({ refresh_token: refreshToken })))

    expect([await renew('old'), await renew('old')]).toMatchObject([{ status: 400 }, { status: 400 }])
    expect(answer).toHaveBeenCalledTimes(1)
    await renew('new')
    expect(answer).toHaveBeenCalledTimes(2)
  })

  it('does not wait when a proxy asks for its own login', async () => {
    const { answer, call } = setup()
    answer.mockRejectedValue(new HttpError(401, undefined, true))
    await call()
    await call()
    expect(answer).toHaveBeenCalledTimes(2)
  })

  it('starts over after a success, and does not hold back other logins or errors', async () => {
    const { answer, call, wait } = setup()
    await call()
    await call('b')
    expect(answer).toHaveBeenCalledTimes(2)

    wait(60_000)
    answer.mockResolvedValueOnce({})
    expect(await call()).toBeUndefined()
    await call()
    wait(60_000)
    answer.mockRejectedValue(new HttpError(500))
    await call()
    await call()
    expect(answer).toHaveBeenCalledTimes(6)
  })
})

describe('response helpers', () => {
  it('names windows by their length', () => {
    expect([18_000, 604_800, 2_592_000, 21_600, 5_400, undefined].map(windowLabel)).toEqual(['5h', 'Weekly', '30d', '6h', '90m', 'Limit'])
    expect([299 * 60, 10_079 * 60].map(windowLabel)).toEqual(['5h', 'Weekly'])
  })

  it('accepts only finite percentages, within 0 to 100', () => {
    expect([120, -1, 33.3, NaN, '50', null].map(percent)).toEqual([100, 0, 33.3, undefined, undefined, undefined])
  })
})
