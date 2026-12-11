import type { CanvasKit, TypefaceFontProvider } from '@open-pencil/canvaskit'
import type { ShapedText } from '@open-pencil/fig/node-change'
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import { errorMessage } from '@open-pencil/std/errors'

import { shapeText } from '#core/canvas/text/shape'
import { getCanvasKit } from '#core/canvaskit'
import { exportFigFile as writeOnThisThread } from '#core/io/formats/fig/export'
import { settleFontDigestMap } from '#core/kiwi/fig/node-change/font/digests'
import { serializeSceneGraph } from '#core/kiwi/fig/parse/transfer'
import { trackFigGraphEdits } from '#core/kiwi/fig/population/edits'
import { figArchive } from '#core/kiwi/fig/session/archive/access'
import { hasPendingReaderPages, readerCheckpoint } from '#core/kiwi/fig/session/document-state'
import { fontManager } from '#core/text/font/manager'

import type { FigReplicaExportOptions, FigReplicaRequest, FigReplicaResponse } from './protocol'

/** What the client talks to: a worker, or in tests the host in the same thread. */
export interface FigReplicaPort {
  postMessage(request: FigReplicaRequest, transfer?: Transferable[]): void
  onmessage: ((event: MessageEvent<FigReplicaResponse>) => void) | null
  onerror?: ((event: ErrorEvent) => void) | null
  terminate?(): void
}

export function createFigReplicaWorker(): FigReplicaPort {
  return new Worker(new URL('./worker.js', import.meta.url), {
    type: 'module'
  })
}

export interface FigExportReplica {
  /**
   * The document as a `.fig`, written by the copy; null for a document opened from an archive,
   * whose write reuses that archive, which only the main thread holds, and once the worker failed.
   */
  exportFigFile(options?: FigReplicaExportOptions): Promise<Uint8Array> | null
  stop(): void
}

/** Layers, or shaped texts, per message to the copy. */
const BATCH = 20_000

/**
 * A copy of `graph` in `port`'s thread that takes every edit as it is made, layout included, so a
 * `.fig` is written there: the main thread only sends what changed. The document is copied over
 * at the first write, not before, so an editor that never writes one pays nothing.
 */
export function createFigExportReplica(graph: SceneGraph, port: FigReplicaPort): FigExportReplica {
  let loaded = false
  let failed = false
  let nextRequest = 0
  const sentImages = new Set<string>()
  const waiting = new Map<
    number,
    { resolve(bytes: Uint8Array): void; reject(error: Error): void }
  >()
  const post = (request: FigReplicaRequest, transfer: Transferable[] = []) =>
    port.postMessage(request, transfer)
  // Text is shaped here, where the fonts are: again only where it changed, or all of it once the
  // fonts did.
  const changedText = new Set<string>()
  let shapedWithFonts = -1
  const tracker = trackFigGraphEdits(
    graph,
    (edits) => {
      for (const node of edits.nodes) if (node.type === 'TEXT') changedText.add(node.id)
      for (const id of edits.removed) changedText.add(id)
      post({ type: 'edits', edits })
    },
    { derivedLayout: true }
  )

  port.onmessage = ({ data }) => {
    if (data.type === 'broken') {
      fail(data.error)
      return
    }
    const request = waiting.get(data.requestId)
    if (!request) return
    waiting.delete(data.requestId)
    if (data.type === 'exported') request.resolve(data.bytes)
    else request.reject(new Error(data.error))
  }

  // A worker that failed answers nothing more, so what waits on it fails, and later writes are
  // the main thread's.
  port.onerror = (event) => fail(event.message)

  function fail(error: string) {
    console.warn('[Document copy] The worker failed; files are written on this thread:', error)
    failed = true
    tracker.stop()
    for (const request of waiting.values()) request.reject(new Error(error))
    waiting.clear()
  }

  function load() {
    // Edits made before the copy are already in it.
    tracker.flush()
    const snapshot = serializeSceneGraph(graph)
    for (const [hash] of snapshot.images) sentImages.add(hash)
    // One message holding every layer of a large document outgrows what a structured clone can.
    for (let start = 0; start < snapshot.nodes.length; start += BATCH) {
      post({ type: 'nodes', nodes: snapshot.nodes.slice(start, start + BATCH) })
    }
    // Copied, not transferred: the images stay the document's.
    post({ type: 'load', graph: { ...snapshot, nodes: [] } })
    loaded = true
  }

  function syncImages() {
    const added: Array<[string, Uint8Array]> = []
    for (const [hash, bytes] of graph.images) {
      if (sentImages.has(hash)) continue
      sentImages.add(hash)
      added.push([hash, bytes])
    }
    const removed = [...sentImages].filter((hash) => !graph.images.has(hash))
    for (const hash of removed) sentImages.delete(hash)
    if (added.length > 0 || removed.length > 0) post({ type: 'images', added, removed })
  }

  function shapedText(canvasKit: CanvasKit): Array<[string, ShapedText | null]> {
    const generation = fontManager.generation()
    const ids =
      generation === shapedWithFonts
        ? [...changedText]
        : [...graph.nodes.values()].filter((node) => node.type === 'TEXT').map((node) => node.id)
    shapedWithFonts = generation
    changedText.clear()
    if (ids.length === 0) return []
    const provider = fontManager.acquireProvider(canvasKit)
    try {
      return ids.map((id) => {
        const node = graph.getNode(id)
        return [id, node && writerShapes(node) ? shapeOrNull(canvasKit, provider, node) : null]
      })
    } finally {
      fontManager.releaseProvider(provider)
    }
  }

  async function write(options: FigReplicaExportOptions): Promise<Uint8Array> {
    const [canvasKit, digests] = await Promise.all([getCanvasKit(), settleFontDigestMap(graph)])
    if (failed) throw new Error('The document copy failed')
    // From here to the request nothing waits, so the copy gets the document as it is now.
    try {
      if (loaded) tracker.flush()
      else load()
      syncImages()
      const faces = fontManager
        .familiesWithFoundFaces()
        .map((family): [string, Array<[number, boolean, string]>] => [
          family,
          (fontManager.familyFacesSync(family) ?? []).map((face) => [
            face.weight,
            face.italic,
            face.style
          ])
        ])
      const shaped = shapedText(canvasKit)
      // Every batch names the faces and digests again; the copy keeps the last.
      for (let start = 0; start === 0 || start < shaped.length; start += BATCH) {
        post({
          type: 'fonts',
          shaped: shaped.slice(start, start + BATCH),
          faces,
          digests: [...digests]
        })
      }
    } catch (error) {
      // A message the copy cannot take leaves it behind the document: this thread writes.
      fail(errorMessage(error))
      return writeOnThisThread(graph, options)
    }
    const requestId = ++nextRequest
    return new Promise<Uint8Array>((resolve, reject) => {
      waiting.set(requestId, { resolve, reject })
      post({ type: 'export', requestId, options })
    })
  }

  return {
    exportFigFile(options = {}) {
      if (failed || figArchive(graph) || readerCheckpoint(graph) || hasPendingReaderPages(graph)) {
        return null
      }
      return write(options)
    },
    stop() {
      tracker.stop()
      port.terminate?.()
      for (const request of waiting.values()) request.reject(new Error('The document copy stopped'))
      waiting.clear()
    }
  }
}

/** The text the `.fig` writer shapes: text without glyphs of its own, not set along a path. */
function writerShapes(node: SceneNode): boolean {
  return (
    node.type === 'TEXT' && !!node.text && !node.derivedTextGlyphs?.length && !node.textPathData
  )
}

/** As the writer does: text that fails to shape is written without glyphs. */
function shapeOrNull(
  canvasKit: CanvasKit,
  provider: TypefaceFontProvider,
  node: SceneNode
): ShapedText | null {
  try {
    return shapeText(canvasKit, provider, node)
  } catch {
    return null
  }
}
