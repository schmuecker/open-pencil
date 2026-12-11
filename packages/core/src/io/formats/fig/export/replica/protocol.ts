import type { ShapedText } from '@open-pencil/fig/node-change'

import type { SerializedSceneGraph } from '#core/kiwi/fig/parse/transfer'
import type { FigGraphEdits } from '#core/kiwi/fig/population/edits'

/** What a `.fig` written from the copy records besides the document. */
export interface FigReplicaExportOptions {
  pageId?: string
  documentName?: string
}

export type FigReplicaRequest =
  /** Layers of the document the next `load` takes, sent apart so no one message holds them all. */
  | { type: 'nodes'; nodes: SerializedSceneGraph['nodes'] }
  /** The document but its layers, which came in `nodes` before it. */
  | { type: 'load'; graph: SerializedSceneGraph }
  | { type: 'edits'; edits: FigGraphEdits }
  /** Images the graph gained since the copy last heard of them, and those it dropped. */
  | { type: 'images'; added: Array<[string, Uint8Array]>; removed: string[] }
  /**
   * What the writer reads from fonts, which only the main thread holds: text shaped there, by
   * layer, null where a layer no longer needs it; each family's faces as `[weight, italic,
   * name]`; and the digests of the fonts the document uses.
   */
  | {
      type: 'fonts'
      shaped: Array<[string, ShapedText | null]>
      faces: Array<[string, Array<[number, boolean, string]>]>
      digests: Array<[string, Uint8Array]>
    }
  | { type: 'export'; requestId: number; options: FigReplicaExportOptions }

export type FigReplicaResponse =
  | { type: 'exported'; requestId: number; bytes: Uint8Array }
  | { type: 'failed'; requestId: number; error: string }
  /** The copy could not take a message, so it no longer equals the document. */
  | { type: 'broken'; error: string }
