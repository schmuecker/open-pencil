import { beforeAll, describe, expect, test } from 'bun:test'

import { SceneGraph } from '@open-pencil/scene-graph'
import { getAxisAlignedWorldBounds } from '@open-pencil/scene-graph/coordinate'

import { Engine, GraphMirror } from '../src'

let module: WebAssembly.Module

beforeAll(async () => {
  module = await WebAssembly.compile(
    await Bun.file(new URL('../wasm/engine.wasm', import.meta.url)).arrayBuffer()
  )
})

async function mirrored(graph: SceneGraph) {
  return new GraphMirror(graph, await Engine.instantiate(module))
}

/** Every layer's bounds from the mirror against the graph's own. */
function expectSameBounds(graph: SceneGraph, mirror: GraphMirror) {
  for (const node of graph.getAllNodes()) {
    if (node.id === graph.rootId || node.type === 'CANVAS') continue
    const want = getAxisAlignedWorldBounds(node, graph)
    const got = mirror.bounds(node.id)
    expect(got, node.name).not.toBeNull()
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      expect(got?.[key], `${node.name}.${key}`).toBeCloseTo(want[key], 6)
    }
  }
}

function turnedTree(graph: SceneGraph) {
  const page = graph.getPages()[0].id
  const frame = graph.createNode('FRAME', page, {
    name: 'Frame',
    x: 100,
    y: 40,
    width: 300,
    height: 200,
    rotation: 30
  })
  const flipped = graph.createNode('FRAME', frame.id, {
    name: 'Flipped',
    x: 20,
    y: 10,
    width: 120,
    height: 80,
    flipX: true
  })
  graph.createNode('RECTANGLE', flipped.id, {
    name: 'Rect',
    x: 5,
    y: 6,
    width: 40,
    height: 20,
    rotation: -75
  })
  graph.createNode('LINE', frame.id, {
    name: 'Line',
    x: 10,
    y: 150,
    width: 90,
    height: 0,
    rotation: 45
  })
  return { page, frame, flipped }
}

describe('GraphMirror', () => {
  test('gives every layer the world bounds the graph gives it, through turns and flips', async () => {
    const graph = new SceneGraph()
    turnedTree(graph)
    expectSameBounds(graph, await mirrored(graph))
  })

  test('follows moves, reparents, and deletes', async () => {
    const graph = new SceneGraph()
    const mirror = await mirrored(graph)
    const { page, frame, flipped } = turnedTree(graph)
    graph.updateNode(frame.id, { x: -400, rotation: 90, flipY: true })
    graph.reparentNode(flipped.id, page)
    expectSameBounds(graph, mirror)

    graph.deleteNode(flipped.id)
    expect(mirror.bounds(flipped.id)).toBeNull()
    expect(mirror.layersIn(page, { x: -1e6, y: -1e6, width: 2e6, height: 2e6 }).sort()).toEqual(
      [frame.id, ...frame.childIds].sort()
    )
  })

  test('finds the layers a view shows on its page and no other', async () => {
    const graph = new SceneGraph()
    const page = graph.getPages()[0].id
    const other = graph.addPage('Other').id
    const near = graph.createNode('RECTANGLE', page, { x: 10, y: 10, width: 20, height: 20 })
    graph.createNode('RECTANGLE', page, { x: 5000, y: 5000, width: 20, height: 20 })
    graph.createNode('RECTANGLE', other, { x: 10, y: 10, width: 20, height: 20 })
    const mirror = await mirrored(graph)
    expect(mirror.layersIn(page, { x: 0, y: 0, width: 100, height: 100 })).toEqual([near.id])
  })
})
