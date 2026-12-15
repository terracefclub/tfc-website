type SetDisabled = (disabled: boolean) => void
type FormGuard = { invalidFields: Set<symbol>; ownsDisable: boolean; detach: () => void }
const formGuards = new WeakMap<SetDisabled, FormGuard>()

function guardSubmitControls(element: HTMLFormElement | null | undefined): () => void {
  if (!element) return () => {}
  // Payload's draft and publish buttons can hold a previously rendered submit
  // callback. Capture their activation even before Payload rerenders its controls.
  const block = (event: Event) => {
    const target = event.target as Element | null
    if (event.type === 'click' && !target?.closest?.('.form-submit button, button[type="submit"], input[type="submit"]')) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  element.addEventListener('submit', block, true)
  element.addEventListener('click', block, true)
  return () => {
    element.removeEventListener('submit', block, true)
    element.removeEventListener('click', block, true)
  }
}

// Save Draft bypasses validation but still observes Payload's disabled form state.
// Each editable JSON field contributes independently to the document-wide guard.
export function guardJSONForm(
  setDisabled: SetDisabled, field: symbol, invalid: boolean,
  { disabled = false, canEnable = true, element }: { disabled?: boolean; canEnable?: boolean; element?: HTMLFormElement | null } = {},
) {
  let guard = formGuards.get(setDisabled)
  if (invalid) {
    if (!guard) {
      guard = { invalidFields: new Set(), ownsDisable: !disabled, detach: guardSubmitControls(element) }
      formGuards.set(setDisabled, guard)
      if (guard.ownsDisable) setDisabled(true)
    }
    guard.invalidFields.add(field)
  } else if (guard?.invalidFields.delete(field) && guard.invalidFields.size === 0) {
    formGuards.delete(setDisabled)
    guard.detach()
    if (guard.ownsDisable && canEnable) setDisabled(false)
  }
}

export function parseJSONInput(text: string): { value: unknown } | undefined {
  try {
    return { value: text === '' ? null : JSON.parse(text, (_key, value: unknown) => {
      // Payload stores JavaScript numbers. Refuse overflow and integers that cannot be stored safely.
      if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) {
        throw new RangeError()
      }
      return value
    }) }
  } catch {
    return undefined
  }
}

export function formatJSONInput(value: unknown): string {
  return value == null ? '' : JSON.stringify(value, null, 2) ?? ''
}
