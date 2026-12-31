import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ClaudeNotice } from '../src/renderer/components/ClaudeNotice'

/** The visible text of the notice. */
const notice = (enabled: boolean): string =>
  renderToStaticMarkup(<ClaudeNotice enabled={enabled} openExternal={async () => undefined} />)
    .replace(/<[^>]+>/g, '')
    .replace(/&#x27;/g, "'")

describe('ClaudeNotice', () => {
  it('says what the user accepts before turning Claude on, and keeps saying it after', () => {
    for (const enabled of [false, true]) {
      expect(notice(enabled)).toContain('Anthropic does not permit other apps to use that login on your behalf and may act without notice')
      expect(notice(enabled)).toContain("Read Anthropic's rules")
    }
    expect(notice(false)).toContain('Turn Claude on only if you accept that.')
    expect(notice(true)).not.toContain('Turn Claude on')
  })
})
