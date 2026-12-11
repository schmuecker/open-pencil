import type { ShapedText } from '@open-pencil/fig/node-change'
import type { SceneGraph } from '@open-pencil/scene-graph'
import { standardStyleName } from '@open-pencil/scene-graph/font-style'
import { appendAll } from '@open-pencil/std/arrays'
import { errorMessage } from '@open-pencil/std/errors'

import { exportFigFile } from '#core/io/formats/fig/export'
import { textDecorations } from '#core/io/formats/fig/export/runtime'
import { deserializeSceneGraph, type SerializedSceneGraph } from '#core/kiwi/fig/parse/transfer'
import { applyFigGraphEdits } from '#core/kiwi/fig/population/edits'

import type { FigReplicaRequest, FigReplicaResponse } from './protocol'

/**
 * The worker's side of a copy of a document: it takes the document once, then its edits, and
 * writes the `.fig` from the copy, so the main thread never encodes it.
 */
export function createFigReplicaHost(respond: (response: FigReplicaResponse) => void) {
  let graph: SceneGraph | null = null
  let nodes: SerializedSceneGraph['nodes'] = []
  // Edits are applied in order, and an export waits for those sent before it.
  let queue: Promise<void> = Promise.resolve()
  // This thread has none of the document's fonts: text comes shaped from the main thread, and
  // faces are named from its table, as `faceStyleName` names them there.
  const shaped = new Map<string, ShapedText>()
  const faces = new Map<string, Array<[number, boolean, string]>>()
  let fontDigests = new Map<string, Uint8Array>()
  const runtime = () => ({
    shapeText: (node: { id: string }) => shaped.get(node.id) ?? null,
    textDecorations,
    fontStyleName: (family: string, weight: number, italic: boolean) =>
      faces.get(family)?.find(([w, i]) => w === weight && i === italic)?.[2] ??
      standardStyleName(weight, italic),
    fontDigests
  })

  async function handle(request: FigReplicaRequest): Promise<void> {
    if (request.type === 'nodes') {
      appendAll(nodes, request.nodes)
      return
    }
    if (request.type === 'load') {
      graph = deserializeSceneGraph({ ...request.graph, nodes })
      nodes = []
      return
    }
    if (!graph) throw new Error('The document copy has not been loaded')
    if (request.type === 'edits') applyFigGraphEdits(graph, request.edits)
    else if (request.type === 'fonts') {
      for (const [id, text] of request.shaped) {
        if (text) shaped.set(id, text)
        else shaped.delete(id)
      }
      faces.clear()
      for (const [family, named] of request.faces) faces.set(family, named)
      fontDigests = new Map(request.digests)
    } else if (request.type === 'images') {
      for (const [hash, bytes] of request.added) graph.images.set(hash, bytes)
      for (const hash of request.removed) graph.images.delete(hash)
    } else {
      const { requestId, options } = request
      try {
        respond({
          type: 'exported',
          requestId,
          bytes: await exportFigFile(graph, { ...options, runtime: runtime() })
        })
      } catch (error) {
        respond({ type: 'failed', requestId, error: errorMessage(error) })
      }
    }
  }

  return (request: FigReplicaRequest): Promise<void> => {
    queue = queue
      .then(() => handle(request))
      .catch((error: unknown) => {
        graph = null
        respond({ type: 'broken', error: errorMessage(error) })
      })
    return queue
  }
}
