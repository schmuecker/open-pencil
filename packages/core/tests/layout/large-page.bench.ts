import { computeAllLayouts } from '@open-pencil/core/layout'
import { SceneGraph } from '@open-pencil/scene-graph'

/**
 * Times the first layout of a page shaped like the cold-page browser benchmark: cards in a grid,
 * each a vertical auto layout of ten rows. `LAYERS` sets the layer count.
 */
const LAYERS = Number(process.env.LAYERS ?? 100_000)

function largePage() {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const cards = Math.ceil(LAYERS / 10)
  const columns = Math.ceil(Math.sqrt(cards))
  for (let card = 0; card < cards; card++) {
    const frame = graph.createNode('FRAME', page.id, {
      name: `Card ${card}`,
      x: (card % columns) * 260,
      y: Math.floor(card / columns) * 240,
      width: 240,
      height: 220,
      layoutMode: 'VERTICAL',
      itemSpacing: 8,
      paddingTop: 12,
      paddingRight: 12,
      paddingBottom: 12,
      paddingLeft: 12
    })
    for (let row = 0; row < 10; row++) {
      graph.createNode('RECTANGLE', frame.id, {
        name: `Row ${card}-${row}`,
        width: 200,
        height: 14
      })
    }
  }
  return { graph, page }
}

for (let run = 0; run < 3; run++) {
  const { graph, page } = largePage()
  let updates = 0
  const stop = graph.onNodeEvents({ updated: () => updates++ })
  const start = performance.now()
  graph.applyDerivedLayoutDuring(() => computeAllLayouts(graph, page.id))
  const ms = performance.now() - start
  stop()
  console.warn(`layout of ${LAYERS} layers: ${ms.toFixed(0)} ms, ${updates} updates`)
}
