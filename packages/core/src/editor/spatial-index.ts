import { createEngine, GraphMirror } from '@open-pencil/engine'
import type { SceneGraph } from '@open-pencil/scene-graph'

/**
 * Keeps the editor's graph mirrored in the engine, one graph at a time, so hit tests find layers
 * by where they lie. Until the engine loads, or where it cannot, hit tests walk the graph.
 */
export function createSpatialIndexKeeper() {
  let mirror: GraphMirror | null = null
  let followed: SceneGraph | null = null

  async function mirrorWhenLoaded(graph: SceneGraph): Promise<void> {
    try {
      const engine = await createEngine()
      if (followed === graph) mirror = new GraphMirror(graph, engine)
      else engine.dispose()
    } catch (error) {
      console.warn('The engine did not load; hit tests walk the graph', error)
    }
  }

  return function follow(graph: SceneGraph | null): void {
    if (followed === graph) return
    followed = graph
    mirror?.dispose()
    mirror = null
    if (graph) void mirrorWhenLoaded(graph)
  }
}
