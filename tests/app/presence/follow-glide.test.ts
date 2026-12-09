import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, test } from 'bun:test'

import { createEditorStore } from '@/app/editor/session/create'
import { glideViewTo } from '@/app/presence/motion/cursor'

const stores: ReturnType<typeof createEditorStore>[] = []
const frames: FrameRequestCallback[] = []
const savedFrame = globalThis.requestAnimationFrame
const savedCancel = globalThis.cancelAnimationFrame

beforeEach(() => {
  // Frames run only when the test steps them.
  globalThis.requestAnimationFrame = (callback) => frames.push(callback)
  globalThis.cancelAnimationFrame = () => undefined
})

afterEach(() => {
  for (const store of stores.splice(0)) store.dispose()
  frames.length = 0
  globalThis.requestAnimationFrame = savedFrame
  globalThis.cancelAnimationFrame = savedCancel
})

function setup() {
  const store = createEditorStore()
  stores.push(store)
  // No canvas element here: the view's middle is the viewport's.
  const { width, height } = store.getViewportSize()
  store.viewportCanvasCenter = () => ({ x: width / 2, y: height / 2 })
  const moves: Array<[number, number]> = []
  const move = (x: number, y: number) => moves.push([x, y])
  return { store, moves, move }
}

test('following glides to work within sight', () => {
  const { store, moves, move } = setup()
  const { width } = store.getViewportSize()
  glideViewTo(store, { x: width / 4, y: 0 }, store.state.zoom, move)
  expect(moves).toEqual([])
  expect(frames.length).toBeGreaterThan(0)
})

test('following jumps to work farther away than the view shows', () => {
  const { store, moves, move } = setup()
  const { width, height } = store.getViewportSize()
  const far = { x: width * 10, y: height * 10 }
  glideViewTo(store, far, store.state.zoom, move)
  expect(moves).toEqual([[far.x, far.y]])
})
