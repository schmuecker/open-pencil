//! Layers as columns: one entry per slot in each vector, so a layer costs its fields and no
//! object around them. The host names layers by slot and reuses the slots of removed ones.

use std::collections::HashMap;

use crate::affine::{Affine, Placement};

const NONE: u32 = u32::MAX;

/// The cells a layer is listed in: its page, then the first and last cell on each axis.
type Listing = (u32, i32, i32, i32, i32);
/// World units per side of an index cell.
const CELL: f64 = 1024.0;

/// What a slot is, beside its placement.
pub mod kind {
    /// The document's root: its children are pages.
    pub const ROOT: u8 = 0;
    pub const PAGE: u8 = 1;
    pub const LAYER: u8 = 2;
}

#[derive(Default)]
pub struct Store {
    live: Vec<bool>,
    kind: Vec<u8>,
    parent: Vec<u32>,
    first_child: Vec<u32>,
    next_sibling: Vec<u32>,
    prev_sibling: Vec<u32>,
    placement: Vec<Placement>,
    world: Vec<Affine>,
    bounds: Vec<[f64; 4]>,
    /// The page a layer is on, or `NONE` for the root, pages, and layers outside a page.
    page: Vec<u32>,
    /// The cells the layer is listed in, as `(page, x0, y0, x1, y1)`, or none.
    listed: Vec<Option<Listing>>,
    dirty: Vec<bool>,
    dirty_roots: Vec<u32>,
    free: Vec<u32>,
    grid: HashMap<(u32, i32, i32), Vec<u32>>,
    stamp: Vec<u32>,
    query_id: u32,
}

fn cell_span(bounds: &[f64; 4]) -> (i32, i32, i32, i32) {
    #[expect(
        clippy::cast_possible_truncation,
        reason = "`as` saturates; a cell past i32 is off any canvas"
    )]
    let cell = |value: f64| (value / CELL).floor() as i32;
    (
        cell(bounds[0]),
        cell(bounds[1]),
        cell(bounds[2]),
        cell(bounds[3]),
    )
}

impl Store {
    /// Makes room for `additional` more slots at once, so loading a document grows each column
    /// once instead of doubling it toward twice what it needs.
    pub fn reserve(&mut self, additional: usize) {
        let additional = additional.saturating_sub(self.free.len());
        self.live.reserve_exact(additional);
        self.kind.reserve_exact(additional);
        self.parent.reserve_exact(additional);
        self.first_child.reserve_exact(additional);
        self.next_sibling.reserve_exact(additional);
        self.prev_sibling.reserve_exact(additional);
        self.placement.reserve_exact(additional);
        self.world.reserve_exact(additional);
        self.bounds.reserve_exact(additional);
        self.page.reserve_exact(additional);
        self.listed.reserve_exact(additional);
        self.dirty.reserve_exact(additional);
        self.dirty_roots.reserve_exact(additional);
        self.stamp.reserve_exact(additional);
    }

    pub fn add(&mut self, kind: u8) -> u32 {
        let slot = match self.free.pop() {
            Some(slot) => slot,
            None => {
                #[expect(
                    clippy::cast_possible_truncation,
                    reason = "wasm32 memory holds fewer than u32::MAX slots"
                )]
                let slot = self.live.len() as u32;
                self.live.push(false);
                self.kind.push(0);
                self.parent.push(NONE);
                self.first_child.push(NONE);
                self.next_sibling.push(NONE);
                self.prev_sibling.push(NONE);
                self.placement.push(Placement::default());
                self.world.push(Affine::IDENTITY);
                self.bounds.push([0.0; 4]);
                self.page.push(NONE);
                self.listed.push(None);
                self.dirty.push(false);
                self.stamp.push(0);
                slot
            }
        };
        let i = slot as usize;
        self.live[i] = true;
        self.kind[i] = kind;
        self.parent[i] = NONE;
        self.first_child[i] = NONE;
        self.next_sibling[i] = NONE;
        self.prev_sibling[i] = NONE;
        self.placement[i] = Placement::default();
        self.page[i] = NONE;
        self.mark(slot);
        slot
    }

    pub fn place(&mut self, slot: u32, placement: Placement) {
        let i = slot as usize;
        if self.placement[i] != placement {
            self.placement[i] = placement;
            self.mark(slot);
        }
    }

    /// Moves `slot` under `parent`, last among its children; `NONE` takes it out of the tree.
    pub fn set_parent(&mut self, slot: u32, parent: u32) {
        self.unlink(slot);
        let i = slot as usize;
        self.parent[i] = parent;
        if parent != NONE {
            let first = self.first_child[parent as usize];
            // Order among siblings changes no bounds, so a child goes first: no walk to the last.
            self.next_sibling[i] = first;
            if first != NONE {
                self.prev_sibling[first as usize] = slot;
            }
            self.first_child[parent as usize] = slot;
        }
        self.mark(slot);
    }

    /// Removes `slot` and every layer under it, frees their slots, and lists them in `freed`.
    pub fn remove(&mut self, slot: u32, freed: &mut Vec<u32>) {
        freed.clear();
        if !self.live[slot as usize] {
            return;
        }
        self.unlink(slot);
        let mut pending = vec![slot];
        while let Some(each) = pending.pop() {
            let i = each as usize;
            let mut child = self.first_child[i];
            while child != NONE {
                pending.push(child);
                child = self.next_sibling[child as usize];
            }
            self.unlist(each);
            self.live[i] = false;
            self.dirty[i] = false;
            self.free.push(each);
            freed.push(each);
        }
    }

    fn unlink(&mut self, slot: u32) {
        let i = slot as usize;
        let parent = self.parent[i];
        let (prev, next) = (self.prev_sibling[i], self.next_sibling[i]);
        if prev != NONE {
            self.next_sibling[prev as usize] = next;
        } else if parent != NONE {
            self.first_child[parent as usize] = next;
        }
        if next != NONE {
            self.prev_sibling[next as usize] = prev;
        }
        self.parent[i] = NONE;
        self.prev_sibling[i] = NONE;
        self.next_sibling[i] = NONE;
    }

    fn mark(&mut self, slot: u32) {
        let i = slot as usize;
        if !self.dirty[i] {
            self.dirty[i] = true;
            self.dirty_roots.push(slot);
        }
    }

    /// Brings world transforms, bounds, and the index up to every change since the last call.
    pub fn flush(&mut self) {
        let roots = std::mem::take(&mut self.dirty_roots);
        let mut pending = Vec::new();
        for root in roots {
            let i = root as usize;
            // A slot freed or already brought up to date by an ancestor's pass needs nothing.
            if !self.live[i] || !self.dirty[i] {
                continue;
            }
            pending.push(root);
            while let Some(slot) = pending.pop() {
                self.update(slot);
                let mut child = self.first_child[slot as usize];
                while child != NONE {
                    pending.push(child);
                    child = self.next_sibling[child as usize];
                }
            }
        }
    }

    fn update(&mut self, slot: u32) {
        let i = slot as usize;
        self.dirty[i] = false;
        let parent = self.parent[i];
        let (above, page) = match parent {
            NONE => (Affine::IDENTITY, NONE),
            p => {
                let p = p as usize;
                let page = if self.kind[p] == kind::PAGE {
                    parent
                } else {
                    self.page[p]
                };
                (self.world[p], page)
            }
        };
        let placement = self.placement[i];
        // Pages and the root place nothing: their layers sit in the page's own coordinates.
        let world = if self.kind[i] == kind::LAYER {
            above.then(&placement.local())
        } else {
            above
        };
        self.world[i] = world;
        self.page[i] = page;
        self.bounds[i] = world.box_bounds(placement.width, placement.height, placement.outset);
        self.relist(slot);
    }

    fn relist(&mut self, slot: u32) {
        let i = slot as usize;
        let want = (self.kind[i] == kind::LAYER && self.page[i] != NONE).then(|| {
            let (x0, y0, x1, y1) = cell_span(&self.bounds[i]);
            (self.page[i], x0, y0, x1, y1)
        });
        if self.listed[i] == want {
            return;
        }
        self.unlist(slot);
        if let Some((page, x0, y0, x1, y1)) = want {
            for cy in y0..=y1 {
                for cx in x0..=x1 {
                    self.grid.entry((page, cx, cy)).or_default().push(slot);
                }
            }
        }
        self.listed[i] = want;
    }

    fn unlist(&mut self, slot: u32) {
        let Some((page, x0, y0, x1, y1)) = self.listed[slot as usize].take() else {
            return;
        };
        for cy in y0..=y1 {
            for cx in x0..=x1 {
                if let Some(slots) = self.grid.get_mut(&(page, cx, cy))
                    && let Some(at) = slots.iter().position(|&each| each == slot)
                {
                    slots.swap_remove(at);
                }
            }
        }
    }

    /// The layer's axis-aligned bounds in its page, grown by its outset, as `[x0, y0, x1, y1]`.
    pub fn bounds(&mut self, slot: u32) -> [f64; 4] {
        self.flush();
        self.bounds[slot as usize]
    }

    /// The layers on `page` whose bounds meet the rectangle, into `out`.
    pub fn query(&mut self, page: u32, rect: [f64; 4], out: &mut Vec<u32>) {
        self.flush();
        out.clear();
        self.query_id = self.query_id.wrapping_add(1);
        let (x0, y0, x1, y1) = cell_span(&rect);
        for cy in y0..=y1 {
            for cx in x0..=x1 {
                let Some(slots) = self.grid.get(&(page, cx, cy)) else {
                    continue;
                };
                for &slot in slots {
                    let i = slot as usize;
                    if self.stamp[i] == self.query_id {
                        continue;
                    }
                    self.stamp[i] = self.query_id;
                    let b = &self.bounds[i];
                    if b[0] <= rect[2] && b[1] <= rect[3] && b[2] >= rect[0] && b[3] >= rect[1] {
                        out.push(slot);
                    }
                }
            }
        }
    }

    /// Slots in use, for the host's accounting.
    pub fn len(&self) -> usize {
        self.live.len() - self.free.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layer(store: &mut Store, parent: u32, x: f64, y: f64, w: f64, h: f64) -> u32 {
        let slot = store.add(kind::LAYER);
        store.set_parent(slot, parent);
        store.place(
            slot,
            Placement {
                x,
                y,
                width: w,
                height: h,
                ..Default::default()
            },
        );
        slot
    }

    #[test]
    fn a_view_finds_the_layers_it_shows_on_its_page_only() {
        let mut store = Store::default();
        let root = store.add(kind::ROOT);
        let page = store.add(kind::PAGE);
        let other = store.add(kind::PAGE);
        store.set_parent(page, root);
        store.set_parent(other, root);
        let near = layer(&mut store, page, 10.0, 10.0, 20.0, 20.0);
        layer(&mut store, page, 5000.0, 5000.0, 20.0, 20.0);
        layer(&mut store, other, 10.0, 10.0, 20.0, 20.0);
        let mut out = Vec::new();
        store.query(page, [0.0, 0.0, 100.0, 100.0], &mut out);
        assert_eq!(out, vec![near]);
    }

    #[test]
    fn moving_a_frame_moves_what_it_holds_in_the_index() {
        let mut store = Store::default();
        let page = store.add(kind::PAGE);
        let frame = layer(&mut store, page, 0.0, 0.0, 100.0, 100.0);
        let child = layer(&mut store, frame, 10.0, 10.0, 10.0, 10.0);
        store.place(
            frame,
            Placement {
                x: 3000.0,
                y: 0.0,
                width: 100.0,
                height: 100.0,
                ..Default::default()
            },
        );
        let mut out = Vec::new();
        store.query(page, [3000.0, 0.0, 3100.0, 100.0], &mut out);
        out.sort_unstable();
        assert_eq!(out, vec![frame, child]);
        store.query(page, [0.0, 0.0, 100.0, 100.0], &mut out);
        assert!(out.is_empty());
    }

    #[test]
    fn removing_a_frame_frees_what_it_holds() {
        let mut store = Store::default();
        let page = store.add(kind::PAGE);
        let frame = layer(&mut store, page, 0.0, 0.0, 100.0, 100.0);
        layer(&mut store, frame, 10.0, 10.0, 10.0, 10.0);
        let mut out = Vec::new();
        store.remove(frame, &mut out);
        assert_eq!(out.len(), 2);
        store.query(page, [0.0, 0.0, 100.0, 100.0], &mut out);
        assert!(out.is_empty());
        assert_eq!(store.len(), 1);
    }
}
