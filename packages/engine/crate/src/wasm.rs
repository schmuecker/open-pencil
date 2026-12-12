//! The exports the host in `packages/engine/src/engine.ts` calls. A store is a pointer the host
//! passes back; results land in the store's output buffers, which the host reads from memory.

use crate::affine::Placement;
use crate::store::Store;

pub struct Engine {
    store: Store,
    slots: Vec<u32>,
    bounds: [f64; 4],
}

fn engine<'a>(handle: *mut Engine) -> &'a mut Engine {
    // SAFETY: the host passes back the pointer `create` returned, on the one thread it runs on,
    // and never after `destroy`.
    unsafe { &mut *handle }
}

#[unsafe(no_mangle)]
pub extern "C" fn create() -> *mut Engine {
    Box::into_raw(Box::new(Engine {
        store: Store::default(),
        slots: Vec::new(),
        bounds: [0.0; 4],
    }))
}

#[unsafe(no_mangle)]
pub extern "C" fn destroy(handle: *mut Engine) {
    // SAFETY: as in `engine`; the host drops its handle with this call.
    drop(unsafe { Box::from_raw(handle) });
}

#[unsafe(no_mangle)]
pub extern "C" fn reserve(handle: *mut Engine, additional: u32) {
    engine(handle).store.reserve(additional as usize);
}

#[unsafe(no_mangle)]
pub extern "C" fn add(handle: *mut Engine, kind: u8) -> u32 {
    engine(handle).store.add(kind)
}

#[unsafe(no_mangle)]
pub extern "C" fn set_parent(handle: *mut Engine, slot: u32, parent: u32) {
    engine(handle).store.set_parent(slot, parent);
}

/// `flags`: 1 reflects across the vertical axis, 2 across the horizontal one, 4 turns about the
/// start, as a line does.
#[unsafe(no_mangle)]
pub extern "C" fn place(
    handle: *mut Engine,
    slot: u32,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    rotation: f64,
    outset: f64,
    flags: u32,
) {
    let placement = Placement {
        x,
        y,
        width,
        height,
        rotation,
        flip_x: flags & 1 != 0,
        flip_y: flags & 2 != 0,
        line: flags & 4 != 0,
        outset,
    };
    engine(handle).store.place(slot, placement);
}

/// Removes `slot` and every slot under it; the freed slots land at `output`, as many as it returns.
#[unsafe(no_mangle)]
pub extern "C" fn remove(handle: *mut Engine, slot: u32) -> u32 {
    let engine = engine(handle);
    engine.store.remove(slot, &mut engine.slots);
    #[expect(
        clippy::cast_possible_truncation,
        reason = "wasm32 memory holds fewer than u32::MAX slots"
    )]
    let count = engine.slots.len() as u32;
    count
}

/// The layer's bounds as four `f64`s at the returned address.
#[unsafe(no_mangle)]
pub extern "C" fn bounds(handle: *mut Engine, slot: u32) -> *const f64 {
    let engine = engine(handle);
    engine.bounds = engine.store.bounds(slot);
    engine.bounds.as_ptr()
}

/// The layers on `page` a rectangle meets, as many `u32` slots as it returns, at `output`.
#[unsafe(no_mangle)]
pub extern "C" fn query(handle: *mut Engine, page: u32, x0: f64, y0: f64, x1: f64, y1: f64) -> u32 {
    let engine = engine(handle);
    engine
        .store
        .query(page, [x0, y0, x1, y1], &mut engine.slots);
    #[expect(
        clippy::cast_possible_truncation,
        reason = "wasm32 memory holds fewer than u32::MAX slots"
    )]
    let count = engine.slots.len() as u32;
    count
}

#[unsafe(no_mangle)]
pub extern "C" fn output(handle: *mut Engine) -> *const u32 {
    engine(handle).slots.as_ptr()
}
