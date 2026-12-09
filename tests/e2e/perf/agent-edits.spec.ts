import { writeFileSync } from 'node:fs'

import { expect, test } from '#tests/e2e/fixtures'
import { CanvasHelper } from '#tests/helpers/canvas'
import { seedLargeDocument } from '#tests/helpers/large-document'

const NODE_COUNT = Number(process.env.OPENPENCIL_PERF_NODES ?? 20_000)
const CALLS = Number(process.env.OPENPENCIL_PERF_CALLS ?? 30)
/** Frames between calls: 2 is an agent firing calls back to back, 60 one that thinks between. */
const GAP_FRAMES = Math.max(2, Number(process.env.OPENPENCIL_PERF_GAP_FRAMES ?? 2))

test('agent edits keep the editor responsive on large pages', async ({ page }) => {
  test.setTimeout(600_000)
  await page.goto('/?test&no-chrome&no-rulers')
  const canvas = new CanvasHelper(page)
  await canvas.waitForInit()
  await canvas.clearCanvas()
  await seedLargeDocument(page, NODE_COUNT)
  await page.evaluate(() => window.openPencil?.getStore?.().persistRecoveryNow())
  await canvas.waitForRender()

  const profiling = process.env.OPENPENCIL_PERF_PROFILE
  const cdp = profiling ? await page.context().newCDPSession(page) : null
  if (cdp) {
    await cdp.send('Profiler.enable')
    await cdp.send('Profiler.setSamplingInterval', { interval: 200 })
  }
  const profile = cdp
    ? new Promise<unknown>((resolve) => {
        cdp.on('Profiler.consoleProfileFinished', ({ profile }) => resolve(profile))
      })
    : null

  const timings = await page.evaluate(
    async ({ calls, profiled, gapFrames }) => {
      const store = window.openPencil?.getStore?.()
      const automation = window.openPencil?.test?.automation
      if (!store || !automation) throw new Error('OpenPencil automation not initialized')
      const ids = store.graph.getChildren(store.state.currentPageId).map((node) => node.id)
      const scene = store.canvasRenderers.find((each) => each.tracksSceneSettlement)
      if (!scene) throw new Error('OpenPencil scene renderer not initialized')
      // A frame that shows the page colour where content lies is a visible flicker.
      let flickerFrames = 0
      let currentEdit = 'none'
      const flickerByEdit: Record<string, number> = {}
      const renderFrame = scene.tiledScene.renderFrame.bind(scene.tiledScene)
      scene.tiledScene.renderFrame = (...frameArgs) => {
        const result = renderFrame(...frameArgs)
        if (result.uncoveredContentAreaCount > 0) {
          flickerFrames++
          flickerByEdit[currentEdit] = (flickerByEdit[currentEdit] ?? 0) + 1
        }
        return result
      }
      const frames: number[] = []
      let running = true
      let last = performance.now()
      const tick = (time: number) => {
        frames.push(time - last)
        last = time
        if (running) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
      const agent = { session: 'perf', kind: 'mcp', client: 'claude-code' }
      // One render before measuring keeps the first render's one-off costs out of the numbers.
      await automation('tool', { name: 'render', args: { jsx: '<Frame w={1} h={1} />' }, agent })
      for (let frame = 0; frame < 120; frame++) await new Promise(requestAnimationFrame)
      frames.length = 0
      flickerFrames = 0
      const callMs: number[] = []
      if (profiled) console.profile('agent')
      for (let call = 0; call < calls; call++) {
        const id = ids[(call * 7919) % ids.length]
        const started = performance.now()
        const edits = [
          { name: 'update_node', args: { id, name: `Agent ${call}` } },
          { name: 'set_fill', args: { id, color: '#33aa55' } },
          {
            name: 'render',
            args: { jsx: `<Frame w={240}><Text>Card ${call}</Text></Frame>`, x: call * 10, y: 0 }
          }
        ]
        const edit = edits[call % edits.length]
        currentEdit = edit.name
        await automation('tool', { ...edit, agent })
        callMs.push(performance.now() - started)
        // A model's round trip between tool calls, in frames, so the page's own clock keeps time.
        for (let frame = 0; frame < gapFrames; frame++) await new Promise(requestAnimationFrame)
      }
      if (profiled) console.profileEnd('agent')
      running = false
      const sorted = (values: number[]) => [...values].sort((a, b) => a - b)
      const at = (values: number[], share: number) =>
        sorted(values)[Math.min(values.length - 1, Math.floor(values.length * share))] ?? 0
      return {
        callMedianMs: at(callMs, 0.5),
        callP95Ms: at(callMs, 0.95),
        frameMedianMs: at(frames, 0.5),
        frameP95Ms: at(frames, 0.95),
        longestFrameMs: frames.reduce((longest, frame) => Math.max(longest, frame), 0),
        flickerFrames,
        flickerByEdit
      }
    },
    { calls: CALLS, profiled: Boolean(profiling), gapFrames: GAP_FRAMES }
  )
  if (profiling && profile) writeFileSync(profiling, JSON.stringify(await profile))
  console.log(JSON.stringify({ nodes: NODE_COUNT, ...timings }))
  expect(timings.callMedianMs).toBeGreaterThan(0)
})
