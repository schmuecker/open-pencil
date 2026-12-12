import type { Page } from '@playwright/test'

export type LargeDocumentProfile = {
  nodeCount: number
  leafIds: string[]
  worldWidth: number
  worldHeight: number
}

/** Build a deterministic mixed document without timing browser-side setup. */
export async function seedLargeDocument(
  page: Page,
  nodeCount: number,
  { effects = false, pageId: target }: { effects?: boolean; pageId?: string } = {}
): Promise<LargeDocumentProfile> {
  return page.evaluate(
    ({ count, effects, target }) => {
      const store = window.openPencil?.getStore?.()
      if (!store) throw new Error('OpenPencil store not initialized')
      const graph = store.graph
      // Another page than the one shown is filled without being visited.
      const pageId = target ?? store.state.currentPageId
      const leafIds: string[] = []
      const cards = Math.ceil(count / 10)
      const columns = Math.ceil(Math.sqrt(cards))
      const cardWidth = 240
      const cardHeight = 236
      const gap = 32
      const effect = (
        type: 'DROP_SHADOW' | 'INNER_SHADOW' | 'LAYER_BLUR' | 'BACKGROUND_BLUR',
        alpha: number,
        radius: number,
        y = 0,
        white = false
      ) => ({
        type,
        color: { r: Number(white), g: Number(white), b: Number(white), a: alpha },
        offset: { x: 0, y },
        radius,
        spread: 0,
        visible: true
      })
      // With effects every card casts a shadow and has an inner highlight, and glass cards blur
      // what lies under them; without, a quarter of the cards cast a light shadow.
      const cardEffects = (cardIndex: number) => {
        if (!effects) return cardIndex % 4 === 0 ? [effect('DROP_SHADOW', 0.12, 8, 3)] : []
        const shadows = [
          effect('DROP_SHADOW', 0.18, 16, 6),
          effect('INNER_SHADOW', 0.5, 2, 1, true)
        ]
        return cardIndex % 3 === 0 ? [...shadows, effect('BACKGROUND_BLUR', 0, 12)] : shadows
      }

      for (let cardIndex = 0; cardIndex < cards && leafIds.length < count; cardIndex++) {
        const column = cardIndex % columns
        const row = Math.floor(cardIndex / columns)
        const frame = graph.createNode('FRAME', pageId, {
          name: `Card ${cardIndex}`,
          x: column * (cardWidth + gap),
          y: row * (cardHeight + gap),
          width: cardWidth,
          height: cardHeight,
          layoutMode: 'VERTICAL',
          itemSpacing: 8,
          paddingTop: 12,
          paddingRight: 12,
          paddingBottom: 12,
          paddingLeft: 12,
          fills: [
            {
              type: 'SOLID',
              // Glass cards show what lies under them through a background blur.
              color: { r: 0.96, g: 0.97, b: 0.99, a: effects && cardIndex % 3 === 0 ? 0.6 : 1 },
              opacity: 1,
              visible: true
            }
          ],
          effects: cardEffects(cardIndex)
        })

        for (let childIndex = 0; childIndex < 10 && leafIds.length < count; childIndex++) {
          const isText = childIndex % 3 === 0
          const node = graph.createNode(isText ? 'TEXT' : 'RECTANGLE', frame.id, {
            name: `${isText ? 'Label' : 'Row'} ${cardIndex}-${childIndex}`,
            text: isText ? `Item ${cardIndex}-${childIndex}` : undefined,
            width: 200,
            height: 14,
            cornerRadius: isText ? 0 : 4,
            effects: effects && !isText && childIndex % 5 === 1 ? [effect('LAYER_BLUR', 0, 2)] : [],
            fills: [
              {
                type: 'SOLID',
                color: isText
                  ? { r: 0.12, g: 0.14, b: 0.18, a: 1 }
                  : { r: 0.25, g: 0.48, b: 0.92, a: 1 },
                opacity: 1,
                visible: true
              }
            ]
          })
          leafIds.push(node.id)
        }
      }

      store.requestRender()
      const rows = Math.ceil(cards / columns)
      return {
        nodeCount: leafIds.length,
        leafIds,
        worldWidth: columns * (cardWidth + gap),
        worldHeight: rows * (cardHeight + gap)
      }
    },
    { count: nodeCount, effects, target }
  )
}
