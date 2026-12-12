import { expect, test } from 'bun:test'

import { compact } from 'es-toolkit'

import { type Fill, SceneGraph, type Stroke } from '@open-pencil/scene-graph'

import { Engine, GraphMirror } from '../src'

const solid: Fill[] = [
  { type: 'SOLID', color: { r: 0.2, g: 0.4, b: 0.9, a: 1 }, opacity: 1, visible: true }
]

const stroke = (weight: number): Stroke[] => [{ ...solid[0], weight, align: 'CENTER' }]

/** A page with what hit testing treats apart: turns, flips, thick strokes, groups, locks. */
function page(graph: SceneGraph) {
  const pageId = graph.getPages()[0].id
  const frame = graph.createNode('FRAME', pageId, {
    x: 0,
    y: 0,
    width: 200,
    height: 160,
    fills: solid,
    rotation: 20
  })
  graph.createNode('RECTANGLE', frame.id, { x: 150, y: 120, width: 120, height: 60, fills: solid })
  graph.createNode('ELLIPSE', pageId, {
    x: 260,
    y: 20,
    width: 80,
    height: 80,
    strokes: stroke(24),
    flipX: true
  })
  const group = graph.createNode('GROUP', pageId, { x: 40, y: 220, width: 200, height: 100 })
  graph.createNode('RECTANGLE', group.id, { x: 0, y: 0, width: 60, height: 40, fills: solid })
  graph.createNode('RECTANGLE', group.id, { x: 140, y: 60, width: 60, height: 40, fills: solid })
  graph.createNode('LINE', pageId, {
    x: 300,
    y: 200,
    width: 120,
    height: 0,
    rotation: 60,
    strokes: stroke(6)
  })
  graph.createNode('RECTANGLE', pageId, {
    x: 20,
    y: 20,
    width: 40,
    height: 40,
    fills: solid,
    locked: true
  })
  return pageId
}

test('hit tests answer the same with the engine as by walking the graph', async () => {
  const graph = new SceneGraph()
  const pageId = page(graph)
  const points: [number, number][] = []
  for (let x = -40; x <= 480; x += 7) for (let y = -40; y <= 400; y += 7) points.push([x, y])
  const ask = () =>
    points.map(([x, y]) => [
      graph.hitTest(x, y, pageId)?.id,
      graph.hitTestDeep(x, y, pageId)?.id,
      graph.hitTestDeep(x, y, pageId, 6)?.id
    ])
  const walked = ask()
  const engine = await Engine.instantiate(
    await Bun.file(new URL('../wasm/engine.wasm', import.meta.url)).arrayBuffer()
  )
  const mirror = new GraphMirror(graph, engine)
  expect(graph.spatialIndex).toBe(mirror)
  expect(ask()).toEqual(walked)
  expect(compact(walked.flat()).length).toBeGreaterThan(500)
  mirror.dispose()
  expect(graph.spatialIndex).toBeNull()
})
