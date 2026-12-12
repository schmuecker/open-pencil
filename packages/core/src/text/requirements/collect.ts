import { uniqBy } from 'es-toolkit/array'

import type { CharacterStyleOverride, SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import { faceStyleKey } from '@open-pencil/scene-graph/font-style'
import { rangeFontStyle } from '@open-pencil/scene-graph/shared-styles'
import { textLanguageAt, textListItems } from '@open-pencil/scene-graph/text'

import { DEFAULT_FONT_FAMILY } from '#core/constants'
import { shownCharacters } from '#core/text/case'
import { ELLIPSIS } from '#core/text/ellipsis'
import { fontFallbackScriptForCharacter, type FontFallbackScript } from '#core/text/fallbacks'
import type { FontFaceRef } from '#core/text/font/faces'

/**
 * The face a text draws in, or the face a style run over it draws in, keyed as it loads: by its
 * weight, or by its own name where the weight cannot pick it.
 */
export function textFontFace(
  node: Pick<SceneNode, 'fontFamily' | 'fontWeight' | 'italic' | 'fontStyle'>,
  style: CharacterStyleOverride = {}
): FontFaceRef {
  const weight = style.fontWeight ?? (node.fontWeight || 400)
  const italic = style.italic ?? node.italic
  return {
    family: style.fontFamily ?? (node.fontFamily || DEFAULT_FONT_FAMILY),
    style: faceStyleKey({ fontWeight: weight, italic, fontStyle: rangeFontStyle(node, style) }),
    weight,
    italic
  }
}

/** The faces a text and its style runs draw in, each once, with the weight and slant they ask. */
export function collectNodeFontFaceRefs(node: SceneNode): FontFaceRef[] {
  if (node.type !== 'TEXT') return []
  const faces = [textFontFace(node), ...node.styleRuns.map((run) => textFontFace(node, run.style))]
  return uniqBy(faces, (face) => `${face.family}\0${face.style}`)
}

export function collectNodeFontFaces(node: SceneNode): Array<{ family: string; style: string }> {
  return collectNodeFontFaceRefs(node).map(({ family, style }) => ({ family, style }))
}

export function collectGraphFontKeys(
  graph: SceneGraph,
  nodeIds: readonly string[]
): Array<[string, string]> {
  const fontKeys = new Set<string>()
  const collect = (nodeId: string) => {
    const node = graph.getNode(nodeId)
    if (!node) return
    if (node.type === 'TEXT') {
      for (const { family, style } of collectNodeFontFaces(node)) {
        fontKeys.add(`${family}\0${style}`)
      }
    }
    for (const childId of node.childIds) collect(childId)
  }
  for (const nodeId of nodeIds) collect(nodeId)
  return Array.from(fontKeys, (key) => key.split('\0') as [string, string])
}

export interface GraphFontRequirements {
  characters: string
  nodes: SceneNode[]
  scripts: FontFallbackScript[]
}

/** The characters a layout adds to a text's own: its list markers and the ellipsis that truncates it. */
function addedCharacters(node: SceneNode): string {
  const markers = textListItems(node.text, node.textParagraphs).map((item) => item.marker)
  return markers.join('') + (node.textTruncation === 'ENDING' ? ELLIPSIS : '')
}

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/

/**
 * Whether a text shows its own characters, all printable ASCII: no case changes them and none
 * needs a fallback script. Most labels are such text, and a page can hold tens of thousands.
 */
function shownAsPrintableAscii(node: SceneNode): boolean {
  return (
    node.textCase === 'ORIGINAL' &&
    node.styleRuns.every((run) => run.style.textCase === undefined) &&
    PRINTABLE_ASCII.test(node.text)
  )
}

/** What the text of `nodes` needs to measure and draw: its characters and the scripts among them. */
export function collectFontRequirements(nodes: readonly SceneNode[]): GraphFontRequirements {
  const characters = new Set<string>()
  const scripts = new Set<FontFallbackScript>()
  for (const node of nodes) {
    if (node.type !== 'TEXT') continue
    if (shownAsPrintableAscii(node)) {
      for (const character of node.text) characters.add(character)
      for (const character of addedCharacters(node)) characters.add(character)
      continue
    }
    for (const { character, sourceIndex } of shownCharacters(node)) {
      characters.add(character)
      const script = fontFallbackScriptForCharacter(character, textLanguageAt(node, sourceIndex))
      if (script) scripts.add(script)
    }
    for (const character of addedCharacters(node)) characters.add(character)
  }
  return {
    characters: Array.from(characters).join(''),
    nodes: [...nodes],
    scripts: Array.from(scripts)
  }
}

/** `nodeIds` and the layers inside them, each before the layers it holds. */
export function collectGraphNodes(graph: SceneGraph, nodeIds: readonly string[]): SceneNode[] {
  const nodes: SceneNode[] = []
  const collect = (nodeId: string) => {
    const node = graph.getNode(nodeId)
    if (!node) return
    nodes.push(node)
    for (const childId of node.childIds) collect(childId)
  }
  for (const nodeId of nodeIds) collect(nodeId)
  return nodes
}

/** What the text of `nodeIds` and the layers inside them needs. */
export function collectGraphFontRequirements(
  graph: SceneGraph,
  nodeIds: readonly string[]
): GraphFontRequirements {
  return collectFontRequirements(collectGraphNodes(graph, nodeIds))
}
