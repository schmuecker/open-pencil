import type { SceneGraph, SceneNode, SpatialIndex } from '@open-pencil/scene-graph'
import { strokeReach } from '@open-pencil/scene-graph/outline'

import { type Engine, NO_SLOT, SlotKind } from './engine'

/** World bounds as the scene graph's `getAxisAlignedWorldBounds` gives them. */
export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

/**
 * A graph's layers kept in an engine store from the graph's own events, so their world bounds
 * and the layers a view of a page shows come from WebAssembly memory rather than a walk of
 * the graph. It serves as the graph's spatial index while it lives.
 */
export class GraphMirror implements SpatialIndex {
  readonly #slots = new Map<string, number>()
  readonly #ids: (string | undefined)[] = []
  readonly #unsubscribe: () => void

  constructor(
    private readonly graph: SceneGraph,
    private readonly engine: Engine
  ) {
    engine.reserve(graph.nodes.size)
    const root = graph.getNode(graph.rootId)
    if (root) this.#addTree(root)
    this.#unsubscribe = graph.onNodeEvents({
      created: (node) => this.#addTree(node),
      // Placing a layer costs less than telling which fields move it or reach its stroke.
      updated: (id) => this.#place(id),
      previewUpdated: (id) => this.#place(id),
      deleted: (id) => this.#remove(id),
      // A reparent keeps the layer's place on the canvas by new coordinates, with no update event.
      reparented: (id) => {
        this.#parent(id)
        this.#place(id)
      },
      reordered: (id) => this.#parent(id)
    })
    graph.spatialIndex = this
  }

  #addTree(node: SceneNode): void {
    if (this.#slots.has(node.id)) return
    const slot = this.engine.add(this.#kindOf(node))
    this.#slots.set(node.id, slot)
    this.#ids[slot] = node.id
    this.#parent(node.id)
    this.#place(node.id)
    for (const childId of node.childIds) {
      const child = this.graph.getNode(childId)
      if (child) this.#addTree(child)
    }
  }

  #kindOf(node: SceneNode): SlotKind {
    if (node.id === this.graph.rootId) return SlotKind.root
    return node.type === 'CANVAS' ? SlotKind.page : SlotKind.layer
  }

  #parent(id: string): void {
    const slot = this.#slots.get(id)
    const parentId = this.graph.getNode(id)?.parentId
    if (slot === undefined) return
    this.engine.setParent(slot, (parentId ? this.#slots.get(parentId) : undefined) ?? NO_SLOT)
  }

  #place(id: string): void {
    const slot = this.#slots.get(id)
    const node = this.graph.getNode(id)
    if (slot === undefined || !node) return
    const flags = (node.flipX ? 1 : 0) | (node.flipY ? 2 : 0) | (node.type === 'LINE' ? 4 : 0)
    const outset = strokeReach(node)
    this.engine.place(slot, node.x, node.y, node.width, node.height, node.rotation, outset, flags)
  }

  #remove(id: string): void {
    const slot = this.#slots.get(id)
    if (slot === undefined) return
    for (const freed of this.engine.remove(slot)) {
      const freedId = this.#ids[freed]
      if (freedId !== undefined) this.#slots.delete(freedId)
      this.#ids[freed] = undefined
    }
  }

  bounds(id: string): Bounds | null {
    const slot = this.#slots.get(id)
    if (slot === undefined) return null
    const [x0, y0, x1, y1] = this.engine.bounds(slot)
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
  }

  /** The ids of the layers on `pageId` whose bounds meet the rectangle, in no order. */
  layersIn(pageId: string, x0: number, y0: number, x1: number, y1: number): string[] | null {
    const page = this.#slots.get(pageId)
    if (page === undefined) return null
    const slots = this.engine.query(page, x0, y0, x1, y1)
    const ids: string[] = []
    for (const slot of slots) {
      const id = this.#ids[slot]
      if (id !== undefined) ids.push(id)
    }
    return ids
  }

  dispose(): void {
    this.#unsubscribe()
    if (this.graph.spatialIndex === this) this.graph.spatialIndex = null
    this.engine.dispose()
  }
}
