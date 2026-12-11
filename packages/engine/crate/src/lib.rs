//! OpenPencil's document engine: layers as columns in WebAssembly memory rather than objects,
//! their world transforms and bounds, and an index of which layers a view of a page shows. The
//! TypeScript scene graph in `packages/scene-graph` stays the document; `packages/engine` mirrors
//! it here from the graph's events.

pub mod affine;
pub mod store;
#[cfg(target_arch = "wasm32")]
mod wasm;

pub use affine::{Affine, Placement};
pub use store::{Store, kind};
