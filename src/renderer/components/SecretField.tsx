import { useState, type ReactElement } from 'react'

/** Write-only field: shows whether a value is stored, never the value itself. */
export function SecretField({ label, stored, placeholder, onSave }: { label: string; stored: boolean; placeholder: string; onSave: (value: string | null) => Promise<void> }): ReactElement {
  const [value, setValue] = useState('')
  const [failed, setFailed] = useState(false)
  const save = async (next: string | null): Promise<void> => {
    setFailed(false)
    await onSave(next).then(
      () => setValue(''),
      () => setFailed(true)
    )
  }
  return (
    <label className="field">
      <span className="fieldLabel">
        {label} <span className={`badge ${stored ? 'active' : ''}`}>{stored ? 'Saved' : 'Not saved'}</span>
      </span>
      <div className="inlineForm">
        <input type="password" value={value} placeholder={stored ? '••••••••' : placeholder} onChange={(event) => setValue(event.target.value)} spellCheck={false} autoComplete="off" />
        <button type="button" className="smallButton" disabled={!value.trim()} onClick={() => void save(value)}>
          Save
        </button>
        {stored ? (
          <button type="button" className="smallButton ghost" onClick={() => void save(null)}>
            Forget
          </button>
        ) : null}
      </div>
      {failed ? <p className="formError">Not saved. Reopen AI Pulse, choose Always Allow when macOS asks for access, and try again.</p> : null}
    </label>
  )
}
