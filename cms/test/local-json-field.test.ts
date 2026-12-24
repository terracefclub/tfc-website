import { expect, test } from 'bun:test'
import { withDOM } from '@lexical/headless/dom'
import { FieldContext } from '@payloadcms/ui'
import type { Access, Field } from 'payload'
import { createElement, type ContextType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { LocalJSONField } from '../src/components/LocalJSONField'
import { localJSONField } from '../src/components/local-json-config'
import { formatJSONInput, guardJSONForm, parseJSONInput } from '../src/components/local-json-state'
import config from '../src/payload.config'

function* editorFields(fields: Field[]): Generator<Extract<Field, { type: 'json' | 'code' }>> {
  for (const field of fields) {
    if (field.type === 'json' || field.type === 'code') yield field
    if ('fields' in field) yield* editorFields(field.fields)
    if (field.type === 'tabs') for (const tab of field.tabs) yield* editorFields(tab.fields)
    if (field.type === 'blocks') for (const block of field.blocks) yield* editorFields(block.fields)
  }
}

test('each accessible JSON or code field resolves to the first-party admin control', async () => {
  const { collections, globals } = await config
  const fields = []
  const adminRequest = { req: { user: { id: 7, collection: 'users', role: 'admin' } } } as unknown as Parameters<Access>[0]
  for (const collection of collections) {
    if (collection.slug === 'payload-preferences') expect(collection.admin.hidden).toBe(true)
    if (collection.slug === 'payload-kv') {
      expect(collection.admin.hidden).toBe(true)
      for (const operation of ['create', 'read', 'update', 'delete'] as const) {
        expect(await collection.access[operation]?.(adminRequest)).toBe(false)
      }
      continue
    }
    for (const field of editorFields(collection.fields)) {
      expect(field.admin?.components?.Field).toBe(localJSONField)
      fields.push(`${collection.slug}.${field.name}`)
    }
  }
  for (const global of globals) for (const field of editorFields(global.fields)) {
    expect(field.admin?.components?.Field).toBe(localJSONField)
  }
  expect(fields.sort()).toEqual([
    'events.wpReviewFlags', 'initiatives.wpReviewFlags', 'media.wpReviewFlags', 'menus.wpReviewFlags', 'newsletters.wpReviewFlags',
    'pages.categories', 'pages.tags', 'pages.wpReviewFlags', 'payload-preferences.value',
    'posts.categories', 'posts.tags', 'posts.wpReviewFlags', 'roster-runs.counts',
    'wp-import-journal.preImage', 'wp-import-runs.counts',
  ])
})

test('read-only JSON remains keyboard-focusable and React renders markup-like values as literal text', () => {
  const path = 'wpReviewFlags'
  const literal = '<em data-json-literal>Editorial text</em>'
  const state: ContextType<typeof FieldContext> = {
    path, value: [literal], disabled: false, formInitializing: false, formProcessing: false,
    formSubmitted: false, showError: false, setValue: () => { throw new Error('Read-only value changed') },
  }
  const field = {
    name: path, label: 'Review flags',
    admin: { description: 'Importer data.', readOnly: true, editorOptions: undefined, maxHeight: undefined },
  }
  const markup = renderToStaticMarkup(createElement(
    FieldContext.Provider, { value: state }, createElement(LocalJSONField, { field, path, readOnly: true }),
  ))
  withDOM(window => {
    const document = new window.DOMParser().parseFromString(markup, 'text/html')
    const input = document.querySelector('textarea')!
    expect(input.readOnly).toBe(true)
    expect(input.disabled).toBe(false)
    expect(input.tabIndex).toBe(0)
    expect(document.querySelector('label')?.htmlFor).toBe(input.id)
    expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toBe('Importer data.')
    expect(JSON.parse(input.value)).toEqual([literal])
    expect(document.querySelector('[data-json-literal]')).toBeNull()
    expect(document.querySelector('script')).toBeNull()
  })
})

test('valid editor text keeps JSON types and malformed text never enters form data', () => {
  for (const value of [null, false, 0, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, 1.25, '', 'null', '9007199254740993', ['<em>literal</em>'], { nested: ['text', null] }]) {
    expect(parseJSONInput(formatJSONInput(value))).toEqual({ value })
  }
  for (const text of [' ', '[', '{value: 5}', '1e400', '{"number": -1e400}', '9007199254740992', '[9007199254740993]', '{"number":-9007199254740993}']) {
    expect(parseJSONInput(text)).toBeUndefined()
  }
})

test('two invalid editors block draft, native submit, and programmatic form controls until both recover', () => {
  withDOM(window => {
    const form = window.document.createElement('form')
    const draft = form.appendChild(window.document.createElement('div')).appendChild(window.document.createElement('button'))
    draft.parentElement!.className = 'form-submit'
    draft.type = 'button'
    const cancel = form.appendChild(window.document.createElement('button'))
    cancel.type = 'button'
    const updates: boolean[] = []
    const setDisabled = (disabled: boolean) => updates.push(disabled)
    const categories = Symbol()
    const tags = Symbol()
    const event = (type: string) => new window.Event(type, { bubbles: true, cancelable: true })
    guardJSONForm(setDisabled, categories, true, { element: form })
    guardJSONForm(setDisabled, tags, true, { disabled: true, element: form })
    expect(draft.dispatchEvent(event('click'))).toBe(false)
    expect(form.dispatchEvent(event('submit'))).toBe(false)
    expect(cancel.dispatchEvent(event('click'))).toBe(true)
    guardJSONForm(setDisabled, categories, false)
    expect(draft.dispatchEvent(event('click'))).toBe(false)
    expect(updates).toEqual([true])
    guardJSONForm(setDisabled, tags, false)
    expect(draft.dispatchEvent(event('click'))).toBe(true)
    expect(form.dispatchEvent(event('submit'))).toBe(true)
    expect(updates).toEqual([true, false])
  })
})

test('correction and unmount leave independently disabled or newly read-only forms disabled', () => {
  const updates: boolean[] = []
  const setDisabled = (disabled: boolean) => updates.push(disabled)
  const field = Symbol()
  guardJSONForm(setDisabled, field, true, { disabled: true })
  guardJSONForm(setDisabled, field, false)
  expect(updates).toEqual([])
  guardJSONForm(setDisabled, field, true)
  guardJSONForm(setDisabled, field, false, { canEnable: false })
  expect(updates).toEqual([true])
})
