import { expect, test } from 'bun:test'
import { withDOM } from '@lexical/headless/dom'
import { $getRoot } from '@payloadcms/richtext-lexical/lexical'
import { createHeadlessEditor } from '@payloadcms/richtext-lexical/lexical/headless'
import { $generateHtmlFromNodes, $generateNodesFromDOM } from '@payloadcms/richtext-lexical/lexical/html'

test('Payload headless rich text preserves formatting through the DOM', () => {
  // Lexical's Node implementation of withDOM creates and closes a Happy DOM window.
  withDOM(window => {
    const editor = createHeadlessEditor()
    const parser = new window.DOMParser()
    const original = parser.parseFromString('<p>Terrace <strong>editor</strong></p>', 'text/html')
    editor.update(() => {
      $getRoot().append(...$generateNodesFromDOM(editor, original))
    }, { discrete: true })

    const state = editor.getEditorState()
    expect(state.toJSON().root.children).toMatchObject([{
      type: 'paragraph',
      children: [{ type: 'text', text: 'Terrace ', format: 0 }, { type: 'text', text: 'editor', format: 1 }],
    }])
    const roundTrip = parser.parseFromString(state.read(() => $generateHtmlFromNodes(editor)), 'text/html')
    expect(roundTrip.querySelector('p')?.textContent).toBe('Terrace editor')
    expect(roundTrip.querySelector('strong')?.textContent).toBe('editor')
  })
})
