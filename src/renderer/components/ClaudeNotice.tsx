import type { ReactElement } from 'react'

const RULES = 'https://code.claude.com/docs/en/legal-and-compliance'
const RISK =
  'AI Pulse reads your limits with your Claude Code login. Anthropic does not permit other apps to use that login on your behalf and may act without notice, so this could affect your Claude account.'

/** What the user should know before turning Claude on, and may want to read again later. */
export function ClaudeNotice({ enabled, openExternal }: { enabled: boolean; openExternal: (url: string) => Promise<void> }): ReactElement {
  return (
    <p className="notice">
      {enabled ? RISK : `${RISK} Turn Claude on only if you accept that.`}{' '}
      <button type="button" onClick={() => void openExternal(RULES)}>
        Read Anthropic's rules
      </button>
    </p>
  )
}
