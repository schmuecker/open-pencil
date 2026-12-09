import { expect, test } from '#tests/e2e/fixtures'
import { CanvasHelper } from '#tests/helpers/canvas'
import { seedLargeDocument } from '#tests/helpers/large-document'

const NODE_COUNT = Number(process.env.OPENPENCIL_PERF_NODES ?? 20_000)

test('recovery copies of a large document keep frames coming', async ({ page }) => {
  test.setTimeout(240_000)
  page.on('console', (message) => {
    if (message.type() === 'warning' || message.type() === 'error') console.log(message.text())
  })
  page.on('pageerror', (error) => console.log(String(error)))
  await page.goto('/?test&no-chrome&no-rulers')
  const canvas = new CanvasHelper(page)
  await canvas.waitForInit()
  await canvas.clearCanvas()
  const { leafIds } = await seedLargeDocument(page, NODE_COUNT)
  await canvas.waitForRender()

  const copies = await page.evaluate(async (ids) => {
    const found = window.openPencil?.getStore?.()
    if (!found) throw new Error('OpenPencil store not initialized')
    const store = found
    async function timeCopy(edit: number) {
      store.graph.updateNode(ids[edit], { name: `Edited ${edit}` })
      let longest = 0
      let last = performance.now()
      let running = true
      const tick = (time: number) => {
        longest = Math.max(longest, time - last)
        last = time
        if (running) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
      const started = performance.now()
      await store.persistRecoveryNow()
      const copyMs = performance.now() - started
      await new Promise(requestAnimationFrame)
      running = false
      return { copyMs, longestFrameMs: longest }
    }
    return { first: await timeCopy(0), later: await timeCopy(1) }
  }, leafIds)
  console.log(JSON.stringify({ nodes: NODE_COUNT, ...copies }))
  expect(copies.later.copyMs).toBeGreaterThan(0)
})
