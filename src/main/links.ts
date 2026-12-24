import type { WebContents } from 'electron'

type Contents = Pick<WebContents, 'on' | 'getURL' | 'setWindowOpenHandler'>

/**
 * Links never navigate the app window, since any page loaded there would get the `window.pulse`
 * bridge; https links open in the browser.
 */
export function keepOnOwnPage(contents: Contents, openExternal: (url: string) => void): void {
  const openInBrowser = (url: string): void => {
    if (url.startsWith('https://')) openExternal(url)
  }
  contents.on('will-navigate', (event) => {
    if (event.url === contents.getURL()) return
    event.preventDefault()
    openInBrowser(event.url)
  })
  contents.setWindowOpenHandler(({ url }) => {
    openInBrowser(url)
    return { action: 'deny' }
  })
}
