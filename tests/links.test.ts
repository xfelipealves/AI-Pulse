import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { keepOnOwnPage } from '../src/main/links'

const APP_PAGE = 'file:///Applications/AI%20Pulse.app/Contents/Resources/app.asar/out/renderer/index.html'

function appWindow() {
  const openExternal = vi.fn()
  const setWindowOpenHandler = vi.fn<WebContents['setWindowOpenHandler']>()
  const contents = Object.assign(new EventEmitter(), { getURL: () => APP_PAGE, setWindowOpenHandler })
  keepOnOwnPage(contents as unknown as WebContents, openExternal)
  return {
    openExternal,
    /** Whether the page may leave for `url`. */
    navigate: (url: string): boolean => {
      const event = { url, preventDefault: vi.fn() }
      contents.emit('will-navigate', event, url)
      return event.preventDefault.mock.calls.length === 0
    },
    open: (url: string) => setWindowOpenHandler.mock.calls[0][0]({ url } as Electron.HandlerDetails)
  }
}

describe('app window links', () => {
  it.each(['https://example.com/', 'http://127.0.0.1:8080/', 'file:///tmp/other.html', 'data:text/html,hello'])('never leaves the app page for %s', (url) => {
    expect(appWindow().navigate(url)).toBe(false)
  })

  it('may reload the app page', () => {
    expect(appWindow().navigate(APP_PAGE)).toBe(true)
  })

  it('opens https links, and nothing else, in the browser', () => {
    const { navigate, open, openExternal } = appWindow()
    expect(open('https://example.com/window')).toEqual({ action: 'deny' })
    expect(open('file:///tmp/other.html')).toEqual({ action: 'deny' })
    navigate('https://example.com/link')
    navigate('http://127.0.0.1:8080/')
    navigate(APP_PAGE)
    expect(openExternal.mock.calls).toEqual([['https://example.com/window'], ['https://example.com/link']])
  })
})
