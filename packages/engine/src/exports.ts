/** The functions `crate/src/wasm.rs` exports; the build removes every other export. */
export const EXPORTS = [
  'create',
  'destroy',
  'reserve',
  'add',
  'set_parent',
  'place',
  'remove',
  'bounds',
  'query',
  'output'
] as const
