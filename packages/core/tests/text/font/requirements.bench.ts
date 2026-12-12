import { SceneGraph } from '@open-pencil/scene-graph'

import { collectGraphFontRequirements } from '#core/text/requirements/collect'

/** Times collecting what a page's text needs before it draws, for `TEXTS` short labels. */
const TEXTS = Number(process.env.TEXTS ?? 33_000)

const graph = new SceneGraph()
const page = graph.getPages()[0]
for (let index = 0; index < TEXTS; index++) {
  graph.createNode('TEXT', page.id, { text: `Item ${Math.floor(index / 3)}-${index % 10}` })
}
for (let run = 0; run < 5; run++) {
  const start = performance.now()
  const { characters } = collectGraphFontRequirements(graph, [page.id])
  console.warn(
    `${TEXTS} texts: ${(performance.now() - start).toFixed(1)} ms, ${characters.length} characters`
  )
}
