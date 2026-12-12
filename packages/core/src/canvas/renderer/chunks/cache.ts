import type { SkPicture } from '@open-pencil/canvaskit'
import type { SceneGraph } from '@open-pencil/scene-graph'
import type { VisualBounds } from '@open-pencil/scene-graph/geometry'

import { recordSamplingDetail } from '#core/canvas/images/sampling'
import {
  type SampledPicture,
  type SamplingSlots,
  samplingSlotsFor
} from '#core/canvas/renderer/sampling-slots'
import type { SkiaRenderer } from '#core/canvas/renderer/skia'
import { recordingChunk } from '#core/canvas/text/draw/greek'

import { indexableChunkBounds, MAX_CHUNK_NODES, subtreeBounds } from './build'
import { withEstimatedTextInk } from './estimate'
import type { RenderChunk } from './index'
import { recordRenderChunk } from './record'

interface CachedChunkPicture extends SampledPicture {
  picture: SkPicture
  fontGeneration: number
  /** The detail the picture's image previews were chosen for; none when it drew no preview. */
  previewDetail: number | null
}

/** Read after recording, through a call, so the flag reset before it is not taken as final. */
function drewPreviews(renderer: Pick<SkiaRenderer, 'images'>): boolean {
  return renderer.images.previewsDrawn
}

/** What each visible layer of a subtree chunk draws, keyed by layer, as one recording drew it. */
function layerBounds(graph: SceneGraph, rootId: string): Map<string, VisualBounds> {
  const layers = new Map<string, VisualBounds>()
  const pending = [rootId]
  while (pending.length > 0) {
    const id = pending.pop()
    const node = id === undefined ? undefined : graph.getNode(id)
    if (!node?.visible) continue
    const bounds = subtreeBounds(graph, node.id)
    if (bounds) layers.set(node.id, bounds)
    for (const childId of node.childIds) pending.push(childId)
  }
  return layers
}

function containsBounds(outer: VisualBounds, inner: VisualBounds): boolean {
  return (
    inner.minX >= outer.minX &&
    inner.minY >= outer.minY &&
    inner.maxX <= outer.maxX &&
    inner.maxY <= outer.maxY
  )
}

export class RenderChunkPictureCache {
  private readonly entries = new Map<string, SamplingSlots<CachedChunkPicture>>()
  /**
   * The layers of each subtree chunk where its latest picture drew them. The tiles show that
   * picture, so a layer's change redraws only where it was and where it is now. A dropped
   * picture keeps its layers until the chunk is recorded again, as its tiles still show them.
   */
  private readonly drawnLayers = new Map<string, Map<string, VisualBounds>>()
  /**
   * Chunks whose texts, set to draw them, reach past the bounds estimated for them; the page's
   * content takes them at the next frame and builds their subtrees again (`takeOutgrown`).
   */
  private outgrown: RenderChunk[] = []

  /**
   * A picture holds for the renderer's fonts, and, when it drew image previews, for a detail no
   * finer than it was recorded at: a tile two levels in asks for sharper previews than one
   * recorded at a page's fit zoom, and gets them recorded again.
   */
  private current(renderer: SkiaRenderer, cached: CachedChunkPicture | undefined): boolean {
    return (
      cached !== undefined &&
      cached.fontGeneration === renderer.fontGeneration &&
      (cached.previewDetail === null || cached.previewDetail >= renderer.images.detailScale)
    )
  }

  private sampledAlike(renderer: SkiaRenderer, chunkId: string): CachedChunkPicture | undefined {
    return this.entries.get(chunkId)?.at(renderer.images.detailScale)
  }

  private dropStale(chunkId: string, stale: CachedChunkPicture): void {
    const slots = this.entries.get(chunkId)
    slots?.drop(stale)
    if (slots?.size === 0) {
      this.entries.delete(chunkId)
    }
  }

  get(renderer: SkiaRenderer, graph: SceneGraph, chunk: RenderChunk): SkPicture {
    const cached = this.sampledAlike(renderer, chunk.id)
    if (cached && this.current(renderer, cached)) {
      return cached.picture
    }
    if (cached) {
      this.dropStale(chunk.id, cached)
    }
    renderer.images.previewsDrawn = false
    const {
      value: { value: recorded, greeked },
      detail
    } = recordSamplingDetail(renderer, () =>
      recordingChunk(renderer, () => recordRenderChunk(renderer, graph, chunk))
    )
    // A chunk is split past this many layers unless it draws as one, as under opacity or a mask;
    // recording every layer of a larger one would cost more than redrawing it whole.
    if (chunk.kind === 'subtree' && chunk.nodeCount <= MAX_CHUNK_NODES) {
      // Greeked text draws inside its box, which its estimated ink holds: its glyphs stay unset.
      const layers = () => layerBounds(graph, chunk.nodeId)
      this.drawnLayers.set(chunk.id, greeked ? withEstimatedTextInk(layers) : layers())
    } else {
      this.drawnLayers.delete(chunk.id)
    }
    // A picture that greeked a text leaves the check to a finer one, which sets its glyphs.
    if (chunk.estimated && !greeked) this.checkEstimate(graph, chunk)
    samplingSlotsFor(this.entries, chunk.id).put({
      picture: recorded.picture,
      fontGeneration: renderer.fontGeneration,
      previewDetail: drewPreviews(renderer) ? renderer.images.detailScale : null,
      samplingDetail: detail
    })
    return recorded.picture
  }

  /** Whether the chunk's ink, its texts set now that it is drawn, stays inside its bounds. */
  private checkEstimate(graph: SceneGraph, chunk: RenderChunk): void {
    chunk.estimated = false
    const node = graph.getNode(chunk.nodeId)
    const ink = node ? indexableChunkBounds(graph, node, chunk.kind) : null
    if (!ink || containsBounds(chunk, ink)) return
    this.outgrown.push(chunk)
  }

  /** Whether a chunk drawn since `takeOutgrown` last ran outgrew its estimated bounds. */
  hasOutgrown(): boolean {
    return this.outgrown.length > 0
  }

  /** The chunks drawn since the last call whose ink outgrew their estimated bounds. */
  takeOutgrown(): RenderChunk[] {
    const outgrown = this.outgrown
    this.outgrown = []
    return outgrown
  }

  /** Whether `chunk`'s picture is recorded for the renderer's current fonts and detail. */
  has(renderer: SkiaRenderer, chunk: RenderChunk): boolean {
    return this.current(renderer, this.sampledAlike(renderer, chunk.id))
  }

  invalidate(chunkId: string): void {
    this.entries.get(chunkId)?.release()
    this.entries.delete(chunkId)
  }

  /** Drops `chunkId`'s picture and the layers it drew, as when the chunk is built again. */
  forget(chunkId: string): void {
    this.invalidate(chunkId)
    this.drawnLayers.delete(chunkId)
  }

  /**
   * Where the latest picture of `chunkId` drew `nodeId`: null when it drew nothing of it, and
   * undefined when no picture of the chunk recorded its layers.
   */
  drawnBounds(chunkId: string, nodeId: string): VisualBounds | null | undefined {
    const layers = this.drawnLayers.get(chunkId)
    if (!layers) return undefined
    return layers.get(nodeId) ?? null
  }

  clear(): void {
    this.outgrown = []
    for (const slots of this.entries.values()) {
      slots.release()
    }
    this.entries.clear()
    this.drawnLayers.clear()
  }

  size(): number {
    return this.entries.size
  }
}
