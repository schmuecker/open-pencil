import type { Canvas } from '@open-pencil/canvaskit'
import type { SceneNode } from '@open-pencil/scene-graph'

import { noteSamplingDetail } from '#core/canvas/images/sampling'
import type { SkiaRenderer } from '#core/canvas/renderer/skia'

/**
 * Text set smaller than this many device pixels draws as a faint bar over its box, as Figma
 * greeks it: its glyphs would be a smudge, and setting every text of a page fitted to the
 * screen holds its first frame for seconds.
 */
const GREEK_BELOW_PX = 3
/** How much of a line's box a smudge of glyphs covers. */
const GREEK_COVERAGE = 0.4

function largestFontSize(node: SceneNode): number {
  let size = node.fontSize
  for (const run of node.styleRuns) size = Math.max(size, run.style.fontSize ?? 0)
  return size
}

/**
 * Whether a chunk picture in recording draws `node` greeked, at the detail it records for; the
 * picture then holds only below the detail at which the text grows readable, or only above it.
 * Text with a stroke, an effect, a path, or a caret in it is always set.
 */
export function greeksText(r: SkiaRenderer, node: SceneNode): boolean {
  if (!r.recordingChunk || node.type !== 'TEXT' || node.textPathData) return false
  if (r.editingTextId === node.id) return false
  if (node.strokes.some((stroke) => stroke.visible) || node.effects.some((e) => e.visible)) {
    return false
  }
  const readable = GREEK_BELOW_PX / largestFontSize(node)
  const greeked = r.images.detailScale < readable
  noteSamplingDetail(r, greeked ? { min: 0, max: readable } : { min: readable, max: Infinity })
  if (greeked) r.textGreeked = true
  return greeked
}

/** Fills the text's box faintly with the paint its fill set, in place of its glyphs. */
export function drawGreekedText(r: SkiaRenderer, canvas: Canvas, node: SceneNode): void {
  const color = r.fillPaint.getColor()
  r.fillPaint.setAlphaf(color[3] * GREEK_COVERAGE)
  canvas.drawRect(r.ck.LTRBRect(0, 0, node.width, node.height), r.fillPaint)
  r.fillPaint.setColor(color)
}

/**
 * Runs `record` as a chunk picture records: small text greeked and nothing culled. Says whether
 * it greeked a text, whose ink is then still unmeasured.
 */
export function recordingChunk<T>(
  r: SkiaRenderer,
  record: () => T
): { value: T; greeked: boolean } {
  r.textGreeked = false
  r.recordingChunk = true
  try {
    const value = record()
    return { value, greeked: r.textGreeked }
  } finally {
    r.recordingChunk = false
  }
}
