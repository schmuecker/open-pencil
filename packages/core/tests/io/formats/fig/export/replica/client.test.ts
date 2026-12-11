import { expect, test } from 'bun:test'

import { SceneGraph } from '@open-pencil/scene-graph'
import { expectDefined } from '@open-pencil/test-support/assert'

import { exportFigFile } from '#core/io/formats/fig/export'
import {
  createFigExportReplica,
  type FigReplicaPort
} from '#core/io/formats/fig/export/replica/client'
import { createFigReplicaHost } from '#core/io/formats/fig/export/replica/host'
import type { FigReplicaResponse } from '#core/io/formats/fig/export/replica/protocol'
import { computeAllLayouts } from '#core/layout'

const IMAGE_HASH = 'a'.repeat(40)

/** The host in this thread, behind the structured clone a worker's messages go through. */
function inProcessPort(): FigReplicaPort {
  const port: FigReplicaPort = {
    onmessage: null,
    postMessage(request) {
      void handle(structuredClone(request))
    }
  }
  const handle = createFigReplicaHost((response: FigReplicaResponse) =>
    port.onmessage?.({
      data: structuredClone(response)
    } as MessageEvent<FigReplicaResponse>)
  )
  return port
}

function documentWithLayout() {
  const graph = new SceneGraph()
  const page = expectDefined(graph.getPages()[0], 'page')
  const stack = graph.createNode('FRAME', page.id, {
    name: 'Stack',
    layoutMode: 'VERTICAL',
    itemSpacing: 8,
    primaryAxisSizing: 'HUG'
  })
  const first = graph.createNode('RECTANGLE', stack.id, {
    width: 100,
    height: 40
  })
  graph.createNode('TEXT', stack.id, { text: 'Label', width: 100, height: 20 })
  const layOut = () => graph.applyDerivedLayoutDuring(() => computeAllLayouts(graph, page.id))
  layOut()
  return { graph, page, stack, first, layOut }
}

test('a .fig written by the copy equals one written from the document, after edits', async () => {
  const { graph, page, stack, first, layOut } = documentWithLayout()
  const replica = createFigExportReplica(graph, inProcessPort())
  try {
    expect(await replica.exportFigFile({ documentName: 'Doc' })).toEqual(
      await exportFigFile(graph, { documentName: 'Doc' })
    )

    graph.updateNode(first.id, { height: 120, name: 'Taller' })
    graph.createNode('ELLIPSE', stack.id, { width: 30, height: 30 })
    layOut()
    graph.images.set(IMAGE_HASH, new Uint8Array([1, 2, 3, 4]))
    graph.createNode('RECTANGLE', page.id, {
      fills: [
        {
          type: 'IMAGE',
          imageHash: IMAGE_HASH,
          color: { r: 0, g: 0, b: 0, a: 1 },
          visible: true,
          opacity: 1
        }
      ]
    })
    const collection = graph.createCollection('Theme')
    graph.createVariable('Accent', 'COLOR', collection.id, {
      r: 1,
      g: 0,
      b: 0,
      a: 1
    })
    graph.documentColorSpace = 'display-p3'
    graph.addPage('Second')

    expect(await replica.exportFigFile({ documentName: 'Doc' })).toEqual(
      await exportFigFile(graph, { documentName: 'Doc' })
    )
    expect(graph.getNode(stack.id)?.height).toBeGreaterThan(160)
  } finally {
    replica.stop()
  }
})

test('the copy leaves the document its images', async () => {
  const { graph } = documentWithLayout()
  const bytes = new Uint8Array([9, 9, 9])
  graph.images.set('kept', bytes)
  const replica = createFigExportReplica(graph, inProcessPort())
  try {
    await replica.exportFigFile()
    expect(graph.images.get('kept')).toEqual(new Uint8Array([9, 9, 9]))
    expect(bytes.byteLength).toBe(3)
  } finally {
    replica.stop()
  }
})

test('a copy that could not take an edit hands writes back to this thread', async () => {
  const { graph, first } = documentWithLayout()
  const port = inProcessPort()
  const replica = createFigExportReplica(graph, port)
  const warn = console.warn
  console.warn = () => undefined
  try {
    await replica.exportFigFile()
    const send = port.postMessage.bind(port)
    port.postMessage = (request, transfer) =>
      send(request.type === 'edits' ? { ...request, edits: null as never } : request, transfer)
    graph.updateNode(first.id, { name: 'Broken edit' })
    await expect(expectDefined(replica.exportFigFile(), 'export')).rejects.toThrow()
    expect(replica.exportFigFile()).toBeNull()
  } finally {
    console.warn = warn
    replica.stop()
  }
})

test('a document too large to send to the copy is written on this thread', async () => {
  const { graph } = documentWithLayout()
  const port = inProcessPort()
  port.postMessage = () => {
    throw new DOMException('Data cannot be cloned, out of memory.', 'DataCloneError')
  }
  const replica = createFigExportReplica(graph, port)
  const warn = console.warn
  console.warn = () => undefined
  try {
    expect(await replica.exportFigFile({ documentName: 'Doc' })).toEqual(
      await exportFigFile(graph, { documentName: 'Doc' })
    )
    expect(replica.exportFigFile()).toBeNull()
  } finally {
    console.warn = warn
    replica.stop()
  }
})
