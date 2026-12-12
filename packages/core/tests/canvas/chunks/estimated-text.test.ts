import { afterEach, beforeAll, describe, expect, test } from 'bun:test'

import { getCanvasKit } from '@open-pencil/core/canvaskit'
import { SceneGraph } from '@open-pencil/scene-graph'
import type { VisualBounds } from '@open-pencil/scene-graph/geometry'
import { expectDefined } from '@open-pencil/test-support/assert'

import { SkiaRenderer } from '#core/canvas'
import { drawAtDetail } from '#core/canvas/images/sampling'
import { RenderChunkPictureCache } from '#core/canvas/renderer/chunks'
import { TileImageCache } from '#core/canvas/renderer/tiles/cache'
import { TilePageContent } from '#core/canvas/renderer/tiles/content'
import { installTextInkMeasurer } from '#core/text/ink'

let ck: Awaited<ReturnType<typeof getCanvasKit>>
let uninstall: (() => void) | null = null

beforeAll(async () => {
  ck = await getCanvasKit()
})

afterEach(() => {
  uninstall?.()
  uninstall = null
})

const resets = { pageSwitched: () => undefined, tooManyStructureChanges: () => undefined }

let measured = 0

/** A page holding one text whose ink, as set, is `ink` in its own axes. */
function textPage(ink: VisualBounds) {
  measured = 0
  uninstall = installTextInkMeasurer(() => {
    measured++
    return ink
  })
  const graph = new SceneGraph()
  const page = expectDefined(graph.getPages()[0], 'page')
  const text = graph.createNode('TEXT', page.id, {
    x: 100,
    y: 100,
    width: 80,
    height: 20,
    fontSize: 16,
    text: 'Ink'
  })
  const surface = expectDefined(ck.MakeSurface(32, 32), 'surface')
  const pictures = new RenderChunkPictureCache()
  const content = new TilePageContent(() => 0, pictures, new TileImageCache())
  content.sync(graph, page.id, 1, resets)
  const chunk = () => expectDefined(content.index?.getChunksForNode(text.id)[0], 'chunk')
  return { graph, page, pictures, content, chunk, renderer: new SkiaRenderer(ck, surface) }
}

describe('texts on a page shown for the first time', () => {
  test('are indexed by estimate, and a chunk drawn inside it stays as built', () => {
    const { graph, page, pictures, content, chunk, renderer } = textPage({
      minX: -2,
      minY: -4,
      maxX: 60,
      maxY: 22
    })
    try {
      const built = chunk()
      expect(built.estimated).toBe(true)
      expect([built.minX, built.minY, built.maxX, built.maxY]).toEqual([84, 84, 196, 136])
      pictures.get(renderer, graph, built)
      expect(content.hasPendingWork()).toBe(false)
      content.sync(graph, page.id, 1, resets)
      expect(chunk()).toBe(built)
    } finally {
      pictures.clear()
      renderer.destroy()
    }
  })

  test('are built again from their ink when a drawn chunk outgrows its estimate', () => {
    const { graph, page, pictures, content, chunk, renderer } = textPage({
      minX: -300,
      minY: 0,
      maxX: 60,
      maxY: 20
    })
    try {
      pictures.get(renderer, graph, chunk())
      expect(content.hasPendingWork()).toBe(true)
      content.sync(graph, page.id, 1, resets)
      const rebuilt = chunk()
      expect(rebuilt.estimated).toBe(false)
      expect(rebuilt.minX).toBe(-200)
    } finally {
      pictures.clear()
      renderer.destroy()
    }
  })
})

describe("text too small to read at a picture's detail", () => {
  test('draws greeked without setting its glyphs, and is set once a finer picture draws it', () => {
    const { graph, pictures, chunk, renderer } = textPage({
      minX: -300,
      minY: 0,
      maxX: 60,
      maxY: 20
    })
    try {
      // 16px text at a tenth of its size is 1.6 device pixels tall.
      const coarse = drawAtDetail(renderer, 0.1, () => pictures.get(renderer, graph, chunk()))
      expect(measured).toBe(0)
      expect(pictures.hasOutgrown()).toBe(false)
      expect(drawAtDetail(renderer, 0.15, () => pictures.get(renderer, graph, chunk()))).toBe(
        coarse
      )
      const fine = drawAtDetail(renderer, 1, () => pictures.get(renderer, graph, chunk()))
      expect(fine).not.toBe(coarse)
      expect(measured).toBeGreaterThan(0)
      expect(pictures.hasOutgrown()).toBe(true)
    } finally {
      pictures.clear()
      renderer.destroy()
    }
  })
})
