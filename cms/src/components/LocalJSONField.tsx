'use client'

import { FieldDescription, FieldLabel, useDocumentInfo, useField, useForm, useLocale } from '@payloadcms/ui'
import type { JSONFieldClientComponent, Validate } from 'payload'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { formatJSONInput, guardJSONForm, parseJSONInput } from './local-json-state'

const invalidMessage = 'Enter valid JSON before saving. Put integers outside JavaScript’s safe range in quotes.'
type Draft = { text: string; formText: string; document: string; invalid: boolean }

export const LocalJSONField: JSONFieldClientComponent = ({ field, path: pathFromProps, readOnly, validate }) => {
  const form = useForm()
  const { setDisabled } = form
  const { collectionSlug, globalSlug, id } = useDocumentInfo()
  const { code: locale } = useLocale()
  const fieldToken = useRef(Symbol())
  const [draft, setDraft] = useState<Draft>()
  const inputId = useId()
  const invalidId = `${inputId}-error`
  const descriptionId = `${inputId}-description`
  const fieldValidate = useCallback<Validate>((candidate, options) => (
    validate?.(candidate, { ...options, name: field.name, type: 'json', required: field.required, jsonSchema: field.jsonSchema }) ?? true
  ), [field.jsonSchema, field.name, field.required, validate])
  const {
    disabled, errorMessage, initialValue, path, readOnly: fieldReadOnly, setValue, showError, value,
  } = useField({ potentiallyStalePath: pathFromProps, validate: fieldValidate })
  const locked = Boolean(readOnly || fieldReadOnly || field.admin?.readOnly)
  const canEnable = useRef(!locked && !disabled)
  canEnable.current = !locked && !disabled
  const formText = formatJSONInput(value === undefined ? initialValue : value)
  const document = JSON.stringify([collectionSlug, globalSlug, id, locale, path])
  const currentDraft = draft?.document === document && draft.formText === formText ? draft : undefined
  const invalid = Boolean(currentDraft?.invalid && !locked)
  const message = invalid ? invalidMessage : showError ? errorMessage : undefined
  const description = field.admin?.description

  useEffect(() => {
    if (draft && !currentDraft) setDraft(undefined)
  }, [currentDraft, draft])

  useEffect(() => {
    const token = fieldToken.current
    return () => guardJSONForm(setDisabled, token, false, { canEnable: canEnable.current })
  }, [setDisabled])

  useEffect(() => {
    if (!invalid) guardJSONForm(setDisabled, fieldToken.current, false, { canEnable: canEnable.current })
  }, [invalid, setDisabled])

  return <div className={`field-type textarea${message ? ' error' : ''}${locked ? ' read-only' : ''}`}>
    <FieldLabel htmlFor={inputId} label={field.label} localized={field.localized} path={path} required={field.required} />
    <div className="field-type__wrap">
      <div className="textarea-outer"><textarea
        id={inputId}
        value={locked ? formText : currentDraft?.text ?? formText}
        readOnly={locked || disabled}
        required={field.required && !locked}
        aria-describedby={[description && descriptionId, message && invalidId].filter(Boolean).join(' ') || undefined}
        aria-invalid={Boolean(message)}
        rows={5}
        spellCheck={false}
        onChange={({ currentTarget }) => {
          if (locked || disabled) return
          const text = currentTarget.value
          const parsed = parseJSONInput(text)
          guardJSONForm(setDisabled, fieldToken.current, !parsed, { disabled: form.disabled, element: form.formRef?.current })
          if (parsed) setValue(parsed.value)
          else form.setModified(true)
          setDraft({ text, formText: parsed ? formatJSONInput(parsed.value) : formText, document, invalid: !parsed })
        }}
      /></div>
      {message && <p id={invalidId} role="alert">{message}</p>}
    </div>
    {description && <div id={descriptionId}><FieldDescription description={description} path={path} /></div>}
  </div>
}
