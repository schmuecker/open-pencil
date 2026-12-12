import type { SceneGraph } from './graph'
import type { SceneNode } from './types'

/**
 * The page's top-level layers that hold a layer within `pad` of the point, from the graph's
 * spatial index, or null to test every one: off a page, without an index, or when `drawn` says
 * layers are drawn away from where they rest.
 */
export function topLayersNear(
  graph: SceneGraph,
  parent: SceneNode,
  px: number,
  py: number,
  pad: number,
  drawn: unknown
): Set<string> | null {
  if (parent.type !== 'CANVAS' || drawn || !graph.spatialIndex) return null
  const near = graph.spatialIndex.layersIn(parent.id, px - pad, py - pad, px + pad, py + pad)
  if (!near) return null
  const tops = new Set<string>()
  for (const id of near) {
    let node = graph.nodes.get(id)
    while (node?.parentId && node.parentId !== parent.id) node = graph.nodes.get(node.parentId)
    if (node) tops.add(node.id)
  }
  return tops
}
