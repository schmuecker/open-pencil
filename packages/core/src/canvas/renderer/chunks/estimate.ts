import type { SceneNode } from '@open-pencil/scene-graph'
import { textDecorationOverflow, type VisualBounds } from '@open-pencil/scene-graph/geometry'
import { textLinesReach } from '@open-pencil/scene-graph/text'

import { withTextInkMeasurer } from '#core/text/ink'

/**
 * Where a text's ink can lie without setting its glyphs: the rows its lines run over, grown on
 * every side by its largest font size, past which overhanging glyphs, accents, and decorations
 * almost never reach. A chunk the guess falls short for is caught once it is drawn
 * (`RenderChunkPictureCache`) and its subtree built again from the ink as measured.
 */
export function estimatedTextInk(node: SceneNode): VisualBounds {
  let reach = node.fontSize
  for (const run of node.styleRuns) reach = Math.max(reach, run.style.fontSize ?? 0)
  const lines = textLinesReach(node)
  return {
    minX: -reach,
    minY: lines.minY - reach,
    maxX: node.width + reach,
    maxY: lines.maxY + textDecorationOverflow(node) + reach
  }
}

let estimates = 0

/** How many texts bounds have taken by estimate so far, to tell whether a bound used one. */
export function estimateCount(): number {
  return estimates
}

/**
 * Runs `fn` with texts taken by `estimatedTextInk`, as a page's first index is built: setting
 * every text on a large page for its ink would hold its first frame for seconds.
 */
export function withEstimatedTextInk<T>(fn: () => T): T {
  return withTextInkMeasurer((node) => {
    estimates++
    return estimatedTextInk(node)
  }, fn)
}
