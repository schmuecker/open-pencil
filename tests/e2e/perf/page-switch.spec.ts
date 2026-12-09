import { expect, test } from '#tests/e2e/fixtures'
import { CanvasHelper } from '#tests/helpers/canvas'
import { seedLargeDocument } from '#tests/helpers/large-document'

const NODE_COUNT = Number(process.env.OPENPENCIL_PERF_NODES ?? 20_000)
const ROUNDS = 5

type SwitchTiming = {
  switchMs: number
  settledMs: number
  longestFrameMs: number
  settled: boolean
}

test('page switches and panning stay fast on large pages', async ({ page }, testInfo) => {
  test.setTimeout(600_000)
  await page.goto('/?test&no-chrome&no-rulers')
  const canvas = new CanvasHelper(page)
  await canvas.waitForInit()
  await canvas.clearCanvas()

  const firstPageId = await page.evaluate(() => window.openPencil?.getStore?.().state.currentPageId)
  await seedLargeDocument(page, NODE_COUNT)
  const secondPageId = await page.evaluate(async () => {
    const store = window.openPencil?.getStore?.()
    if (!store) throw new Error('OpenPencil store not initialized')
    const id = store.addPage('Second')
    await store.switchPage(id)
    return id
  })
  await seedLargeDocument(page, NODE_COUNT)
  // The recovery copy of the seeded edits writes the whole document; it is not a page switch.
  await page.evaluate(() => window.openPencil?.getStore?.().persistRecoveryNow())
  await canvas.waitForRender()

  const profiling = process.env.OPENPENCIL_PERF_PROFILE
  const cdp = profiling ? await page.context().newCDPSession(page) : null
  if (cdp) {
    await cdp.send('Profiler.enable')
    await cdp.send('Profiler.setSamplingInterval', { interval: 200 })
  }
  const warmProfile = cdp
    ? new Promise<unknown>((resolve) => {
        cdp.on('Profiler.consoleProfileFinished', ({ profile }) => resolve(profile))
      })
    : null
  const timings = await page.evaluate(
    async ({ ids, rounds }) => {
      const found = window.openPencil?.getStore?.()
      if (!found) throw new Error('OpenPencil store not initialized')
      const store = found
      // The scene canvas draws the tiles; the store's own renderer draws the overlays.
      const renderer = store.canvasRenderers.find((each) => each.tracksSceneSettlement)
      if (!renderer) throw new Error('OpenPencil scene renderer not initialized')
      const frame = () => new Promise<number>(requestAnimationFrame)
      const idle = () =>
        !renderer.tiledScenePending &&
        !renderer.tiledSceneBackgroundPending &&
        !renderer.tiledScene.hasPendingWork()
      async function settle(): Promise<number> {
        let longest = 0
        let last = await frame()
        for (let count = 0; count < 600; count++) {
          const now = await frame()
          longest = Math.max(longest, now - last)
          last = now
          if (idle()) break
        }
        return longest
      }
      async function timeSwitch(pageId: string) {
        const startedAt = performance.now()
        await store.switchPage(pageId)
        const switchMs = performance.now() - startedAt
        const longestFrameMs = await settle()
        return {
          switchMs,
          settledMs: performance.now() - startedAt,
          longestFrameMs,
          settled: idle()
        }
      }
      await settle()
      const result: { first: unknown; warm: unknown[]; pan: number[] } = {
        first: await timeSwitch(ids[0]),
        warm: [],
        pan: []
      }
      console.profile('warm')
      for (let round = 0; round < rounds; round++) {
        result.warm.push(await timeSwitch(ids[round % 2 === 0 ? 1 : 0]))
      }
      console.profileEnd('warm')
      let last = await frame()
      for (let step = 0; step < 120; step++) {
        store.state.panX -= 12
        store.requestRepaint()
        const now = await frame()
        result.pan.push(now - last)
        last = now
      }
      return result
    },
    { ids: [firstPageId ?? '', secondPageId], rounds: ROUNDS }
  )

  if (warmProfile && profiling) {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(profiling, JSON.stringify(await warmProfile))
  }
  const warm = timings.warm as SwitchTiming[]
  const median = (values: number[]) => values.toSorted((a, b) => a - b)[values.length >> 1]
  const summary = {
    nodes: NODE_COUNT,
    first: timings.first,
    warmSwitchMedianMs: median(warm.map((t) => t.switchMs)),
    warmSettledMedianMs: median(warm.map((t) => t.settledMs)),
    warmLongestFrameMs: warm.reduce((longest, t) => Math.max(longest, t.longestFrameMs), 0),
    panMedianFrameMs: median(timings.pan),
    panP95FrameMs: timings.pan.toSorted((a, b) => a - b)[Math.floor(timings.pan.length * 0.95)]
  }
  console.log(JSON.stringify(summary))
  await testInfo.attach(`page-switch-${NODE_COUNT}.json`, {
    body: JSON.stringify({ summary, timings }, null, 2),
    contentType: 'application/json'
  })
  expect(warm.every((timing) => timing.settled)).toBe(true)
})
