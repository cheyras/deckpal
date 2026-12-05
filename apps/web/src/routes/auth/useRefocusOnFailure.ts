import { useCallback, useEffect, useState, type RefObject } from 'react'

/**
 * Put keyboard focus back somewhere useful when a submit fails.
 *
 * Two failures needed it. A submit that fails VALIDATION left focus on the
 * button, with the reasons written under fields a screen reader was not on, so
 * nothing was announced. A submit the SERVER rejects was worse: the fields and
 * the button are disabled while the request is out, the browser drops focus
 * from a control the moment it is disabled, and when the answer came back
 * focus was on `<body>` — a keyboard user had to tab in from the top of the
 * page to retype a password.
 *
 * Call the returned function wherever the form reports a failure. The move
 * happens in an effect, after the render that re-enables the fields and marks
 * the invalid ones: the first invalid field if there is one (its label and its
 * message are then read out together, through `aria-describedby`), otherwise
 * the first field, whose value is what gets corrected after a refusal.
 */
export function useRefocusOnFailure(formRef: RefObject<HTMLFormElement | null>): () => void {
  const [failures, setFailures] = useState(0)
  useEffect(() => {
    if (failures === 0) return
    const form = formRef.current
    if (!form) return
    const target =
      form.querySelector<HTMLInputElement>('input[aria-invalid="true"]:not(:disabled)') ??
      form.querySelector<HTMLInputElement>('input[type="password"]:not(:disabled)') ??
      form.querySelector<HTMLInputElement>('input:not(:disabled)')
    target?.focus()
  }, [failures, formRef])
  return useCallback(() => setFailures((n) => n + 1), [])
}
