import { SIZE_FIELDS, TRANSFORM_FIELDS } from '../fields/geometry'
import type { SceneNode } from '../types'

/**
 * The layout results a format keeps apart from what it saved once an edit moves or sizes. A path
 * and outlines layout scaled with a new size are among them, so the saved ones are not kept.
 */
const EDITED_GEOMETRY_FIELDS: ReadonlySet<keyof SceneNode> = new Set([
  ...TRANSFORM_FIELDS,
  ...SIZE_FIELDS,
  'vectorNetwork',
  'fillGeometry',
  'strokeGeometry'
])

const PLACE_FIELDS: ReadonlySet<keyof SceneNode> = new Set(['x', 'y'])

/**
 * One layer's writes as flat runs of four: the field, its value before the first write, whether a
 * write changed it, and whether an edit's layout wrote it. A layer takes a few fields, and layout
 * writes every layer of a page, so a flat list costs less than an object and sets per layer.
 */
type LayerWrites = unknown[]

const STRIDE = 4

/**
 * What one layout run writes to each layer: the values before its first write, and the keys it
 * actually changed. Layout passes can size a layer and size it back, such as a frame laid out on
 * its own and then by its parent, so a key that changed and came back is left out of the update.
 */
export class LayoutWrites {
  private readonly layers = new Map<string, LayerWrites>()
  private changedInputs = 0

  get changedInputCount(): number {
    return this.changedInputs
  }

  /** Call before `changes` are applied to `node`; `edit` when an edit's layout writes them. */
  record(node: SceneNode, changes: Partial<SceneNode>, edit: boolean): void {
    let layer = this.layers.get(node.id)
    if (!layer) {
      layer = []
      this.layers.set(node.id, layer)
    }
    for (const key of Object.keys(changes) as (keyof SceneNode)[]) {
      let at = layer.indexOf(key)
      while (at > 0 && at % STRIDE !== 0) at = layer.indexOf(key, at + 1)
      if (at < 0) {
        at = layer.length
        layer.push(key, node[key], false, false)
      }
      if (!Object.is(node[key], changes[key])) layer[at + 2] = true
      if (edit && EDITED_GEOMETRY_FIELDS.has(key)) layer[at + 3] = true
    }
    this.countChangedInputs(node, changes)
  }

  countChangedInputs(node: SceneNode, changes: Partial<SceneNode>): void {
    for (const key of Object.keys(changes) as (keyof SceneNode)[]) {
      if (!PLACE_FIELDS.has(key) && !Object.is(node[key], changes[key])) {
        this.changedInputs++
      }
    }
  }

  /**
   * Calls `publish` with each written layer's update: the values layout changed and kept, and
   * values it wrote as they already were, which a preview's commit writes to publish what it
   * showed. With it come the geometry fields of that update an edit's layout wrote, which count as
   * edited.
   */
  forEachUpdate(
    getNode: (id: string) => SceneNode | undefined,
    publish: (node: SceneNode, changes: Partial<SceneNode>, edited: (keyof SceneNode)[]) => void
  ): void {
    for (const [id, layer] of this.layers) {
      const node = getNode(id)
      if (!node) continue
      const changes: Partial<SceneNode> = {}
      const edited: (keyof SceneNode)[] = []
      let any = false
      for (let at = 0; at < layer.length; at += STRIDE) {
        const key = layer[at] as keyof SceneNode
        if (layer[at + 2] === true && Object.is(node[key], layer[at + 1])) continue
        Reflect.set(changes, key, node[key])
        any = true
        if (layer[at + 3] === true) edited.push(key)
      }
      if (any) publish(node, changes, edited)
    }
  }
}
