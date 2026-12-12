import { EXPORTS } from './exports'

/** What a slot is, as `crate/src/store.rs` numbers it. */
export const SlotKind = { root: 0, page: 1, layer: 2 } as const
export type SlotKind = (typeof SlotKind)[keyof typeof SlotKind]

/** A slot no layer holds: the parent of a slot outside the tree. */
export const NO_SLOT = 0xffff_ffff

type Call = (...args: number[]) => number

/** One store in the module: layers by slot, their world bounds, and which a rectangle meets. */
export class Engine {
  readonly #call: Record<(typeof EXPORTS)[number], Call>
  readonly #memory: WebAssembly.Memory
  readonly #handle: number

  private constructor(exports: WebAssembly.Exports) {
    const { memory } = exports
    if (!(memory instanceof WebAssembly.Memory)) throw new Error('The engine has no memory')
    const call: Partial<Record<(typeof EXPORTS)[number], Call>> = {}
    for (const name of EXPORTS) {
      const exported = exports[name]
      if (typeof exported !== 'function') throw new Error(`The engine lacks ${name}`)
      call[name] = exported as Call
    }
    this.#call = call as Record<(typeof EXPORTS)[number], Call>
    this.#memory = memory
    this.#handle = this.#call.create()
  }

  static async instantiate(source: BufferSource | WebAssembly.Module): Promise<Engine> {
    const module = source instanceof WebAssembly.Module ? source : await WebAssembly.compile(source)
    return new Engine((await WebAssembly.instantiate(module, {})).exports)
  }

  /** Makes room for `count` more slots at once, as a document loads. */
  reserve(count: number): void {
    this.#call.reserve(this.#handle, count)
  }

  add(kind: SlotKind): number {
    return this.#call.add(this.#handle, kind)
  }

  /** Moves `slot` under `parent`; `NO_SLOT` takes it out of the tree. */
  setParent(slot: number, parent: number): void {
    this.#call.set_parent(this.#handle, slot, parent)
  }

  place(
    slot: number,
    x: number,
    y: number,
    width: number,
    height: number,
    rotation: number,
    outset: number,
    flags: number
  ): void {
    this.#call.place(this.#handle, slot, x, y, width, height, rotation, outset, flags)
  }

  /** Removes `slot` and every slot under it, and returns the slots it freed. */
  remove(slot: number): Uint32Array {
    return this.#output(this.#call.remove(this.#handle, slot))
  }

  /** The slot's axis-aligned bounds in its page, grown by its outset, as `[x0, y0, x1, y1]`. */
  bounds(slot: number): Float64Array {
    const at = this.#call.bounds(this.#handle, slot)
    return new Float64Array(this.#memory.buffer, at, 4).slice()
  }

  /** The slots on `page` whose bounds meet the rectangle, in no order. */
  query(page: number, x0: number, y0: number, x1: number, y1: number): Uint32Array {
    return this.#output(this.#call.query(this.#handle, page, x0, y0, x1, y1))
  }

  #output(count: number): Uint32Array {
    return new Uint32Array(this.#memory.buffer, this.#call.output(this.#handle), count).slice()
  }

  /** The bytes the module's memory holds, every store in it included. */
  get memoryBytes(): number {
    return this.#memory.buffer.byteLength
  }

  dispose(): void {
    this.#call.destroy(this.#handle)
  }
}
