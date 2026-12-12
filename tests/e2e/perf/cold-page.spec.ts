import { test } from '#tests/e2e/fixtures'
import { CanvasHelper } from '#tests/helpers/canvas'
import { seedLargeDocument } from '#tests/helpers/large-document'

const NODE_COUNT = Number(process.env.OPENPENCIL_PERF_NODES ?? 20_000)

test('a page never shown before draws its first frame fast', async ({ page }, testInfo) => {
  test.setTimeout(600_000)
  await page.goto('/?test&no-chrome&no-rulers')
  const canvas = new CanvasHelper(page)
  await canvas.waitForInit()
  await canvas.clearCanvas()
  const coldId = await page.evaluate(() => {
    const store = window.openPencil?.getStore?.()
    if (!store) throw new Error('OpenPencil store not initialized')
    return store.graph.addPage('Cold').id
  })
  await seedLargeDocument(page, NODE_COUNT, { pageId: coldId })
  // The recovery copy of the seeded edits writes the whole document; it is not a page visit.
  await page.evaluate(() => window.openPencil?.getStore?.().persistRecoveryNow())
  await canvas.waitForRender()

  const timings = await page.evaluate(async (pageId) => {
    const store = window.openPencil?.getStore?.()
    if (!store) throw new Error('OpenPencil store not initialized')
    const renderer = store.canvasRenderers.find((each) => each.tracksSceneSettlement)
    if (!renderer) throw new Error('OpenPencil scene renderer not initialized')
    const frame = () => new Promise<number>(requestAnimationFrame)
    const settled = () =>
      !renderer.tiledScenePending &&
      !renderer.tiledSceneBackgroundPending &&
      !renderer.tiledScene.hasPendingWork()
    const start = performance.now()
    await store.switchPage(pageId)
    let firstFrameMs = 0
    let longestFrameMs = 0
    let last = start
    for (let frames = 0; frames < 5000 && !(firstFrameMs && settled()); frames++) {
      const now = await frame()
      longestFrameMs = Math.max(longestFrameMs, now - last)
      last = now
      firstFrameMs ||= now - start
    }
    return {
      firstFrameMs: Math.round(firstFrameMs),
      settledMs: Math.round(performance.now() - start),
      longestFrameMs: Math.round(longestFrameMs)
    }
  }, coldId)
  console.log(`cold page, ${NODE_COUNT} layers: ${JSON.stringify(timings)}`)
  await testInfo.attach(`cold-page-${NODE_COUNT}.json`, {
    body: JSON.stringify({ nodes: NODE_COUNT, ...timings }, null, 2),
    contentType: 'application/json'
  })
})
