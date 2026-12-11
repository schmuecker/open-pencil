import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { CDPSession, Page } from '@playwright/test'
import { toUint8Array } from 'js-base64'

import { expect, test } from '#tests/e2e/fixtures'
import { CanvasHelper } from '#tests/helpers/canvas'
import { seedLargeDocument } from '#tests/helpers/large-document'

const NODE_COUNT = Number(process.env.OPENPENCIL_PERF_NODES ?? 20_000)
/** Layers on the second page, which page switches visit; two pages of a million outgrow a tab. */
const SECOND_PAGE_NODES = Number(process.env.OPENPENCIL_PERF_SECOND_PAGE_NODES ?? NODE_COUNT)
/** Shadows, inner shadows, background blurs on glass cards, and layer blurs on some rows. */
const EFFECTS = Boolean(process.env.OPENPENCIL_PERF_EFFECTS)
/** A gap between two shown frames this long is a visible stall. */
const STALL_MS = 50

type Frame = { data: string; at: number }

/** Every frame the compositor shows, as Chromium's screencast hands it over, with its time. */
async function startRecording(cdp: CDPSession): Promise<() => Promise<Frame[]>> {
  const frames: Frame[] = []
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    frames.push({ data, at: (metadata.timestamp ?? 0) * 1000 })
    void cdp.send('Page.screencastFrameAck', { sessionId })
  })
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 })
  return async () => {
    await cdp.send('Page.stopScreencast')
    return frames
  }
}

/**
 * Writes the frames as numbered PNGs, a timeline of how long each stayed on screen, and an MP4
 * that plays them at the pace they were shown, so a stall shows as a held frame.
 */
function saveRecording(dir: string, frames: Frame[]) {
  mkdirSync(dir, { recursive: true })
  const timeline = frames.map((frame, index) => {
    const next = frames[index + 1]
    const shownMs = next ? next.at - frame.at : 0
    const file = `frame-${String(index).padStart(5, '0')}.png`
    writeFileSync(join(dir, file), toUint8Array(frame.data))
    return { file, atMs: frame.at - (frames[0]?.at ?? 0), shownMs }
  })
  const stalls = timeline.filter((frame) => frame.shownMs >= STALL_MS)
  writeFileSync(join(dir, 'timeline.json'), JSON.stringify({ frames: timeline, stalls }, null, 2))
  // The concat demuxer holds each frame for as long as it was shown.
  const list = timeline.flatMap((frame) => [
    `file '${frame.file}'`,
    `duration ${Math.max(frame.shownMs, 1000 / 60) / 1000}`
  ])
  if (timeline.length > 0) list.push(`file '${timeline.at(-1)?.file}'`)
  writeFileSync(join(dir, 'frames.txt'), list.join('\n'))
  try {
    execFileSync(
      'ffmpeg',
      ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', 'frames.txt']
        .concat(['-vf', 'fps=60,scale=trunc(iw/2)*2:trunc(ih/2)*2', '-pix_fmt', 'yuv420p'])
        .concat(['recording.mp4']),
      { cwd: dir }
    )
  } catch (error) {
    // Without ffmpeg the PNGs and the timeline remain.
    console.warn('No recording.mp4: ffmpeg failed or is missing.', error)
  }
  return {
    frames: timeline.length,
    durationMs: timeline.at(-1)?.atMs ?? 0,
    longestShownMs: timeline.reduce((longest, frame) => Math.max(longest, frame.shownMs), 0),
    stalls: stalls.length
  }
}

async function record(page: Page, dir: string, scenario: () => Promise<void>) {
  const cdp = await page.context().newCDPSession(page)
  const stop = await startRecording(cdp)
  await scenario()
  const summary = saveRecording(dir, await stop())
  await cdp.detach()
  return summary
}

/** Waits until the scene has drawn everything it means to. */
async function settle(page: Page) {
  await page.evaluate(async () => {
    const store = window.openPencil?.getStore?.()
    const scene = store?.canvasRenderers.find((each) => each.tracksSceneSettlement)
    if (!scene) throw new Error('OpenPencil scene renderer not initialized')
    for (let count = 0; count < 600; count++) {
      await new Promise(requestAnimationFrame)
      const idle =
        !scene.tiledScenePending &&
        !scene.tiledSceneBackgroundPending &&
        !scene.tiledScene.hasPendingWork()
      if (idle) return
    }
  })
}

test('records large pages frame by frame while they switch, pan, and take agent edits', async ({
  page
}, testInfo) => {
  test.setTimeout(900_000)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/?test&no-chrome&no-rulers')
  const canvas = new CanvasHelper(page)
  await canvas.waitForInit()
  await canvas.clearCanvas()
  const firstPageId = await page.evaluate(() => window.openPencil?.getStore?.().state.currentPageId)
  await seedLargeDocument(page, NODE_COUNT, { effects: EFFECTS })
  const secondPageId = await page.evaluate(async () => {
    const store = window.openPencil?.getStore?.()
    if (!store) throw new Error('OpenPencil store not initialized')
    const id = store.addPage('Second')
    await store.switchPage(id)
    return id
  })
  await seedLargeDocument(page, SECOND_PAGE_NODES, { effects: EFFECTS })
  await page.evaluate(() => window.openPencil?.getStore?.().persistRecoveryNow())
  await canvas.waitForRender()
  await settle(page)

  const root = process.env.OPENPENCIL_PERF_RECORDINGS ?? testInfo.outputPath('recordings')
  const results: Record<string, ReturnType<typeof saveRecording>> = {}

  // The first visit to the first page builds its index; the return to it is a warm switch, and
  // panning and agent edits then happen on it.
  results['page-switch'] = await record(page, join(root, 'page-switch'), async () => {
    for (const pageId of [firstPageId, secondPageId, firstPageId]) {
      await page.evaluate((id) => window.openPencil?.getStore?.().switchPage(id ?? ''), pageId)
      await settle(page)
    }
  })

  results.pan = await record(page, join(root, 'pan'), async () => {
    await page.mouse.move(640, 400)
    for (let step = 0; step < 60; step++) await page.mouse.wheel(40, 25)
    await settle(page)
  })

  results['agent-edits'] = await record(page, join(root, 'agent-edits'), async () => {
    await page.evaluate(async () => {
      const store = window.openPencil?.getStore?.()
      const automation = window.openPencil?.test?.automation
      if (!store || !automation) throw new Error('OpenPencil automation not initialized')
      const ids = store.graph.getChildren(store.state.currentPageId).map((node) => node.id)
      const agent = { session: 'visual', kind: 'mcp', client: 'claude-code' }
      for (let call = 0; call < 12; call++) {
        const id = ids[(call * 7919) % ids.length]
        const edits = [
          { name: 'update_node', args: { id, name: `Agent ${call}` } },
          { name: 'set_fill', args: { id, color: '#33aa55' } },
          {
            name: 'render',
            args: { jsx: `<Frame w={240}><Text>Card ${call}</Text></Frame>`, x: call * 10, y: 0 }
          }
        ]
        await automation('tool', { ...edits[call % edits.length], agent })
        for (let frame = 0; frame < 20; frame++) await new Promise(requestAnimationFrame)
      }
    })
    await settle(page)
  })

  console.log(
    JSON.stringify({
      nodes: NODE_COUNT,
      effects: EFFECTS,
      secondPageNodes: SECOND_PAGE_NODES,
      recordings: root,
      ...results
    })
  )
  for (const result of Object.values(results)) expect(result.frames).toBeGreaterThan(0)
})
