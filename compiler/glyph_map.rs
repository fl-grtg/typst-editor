//! Exact paper -> source map: for every glyph on every page, where its text came from.
use std::collections::HashMap;

use ::typst::foundations::{Content, StyleChain};
use ::typst::introspection::{Location, Tag};
use ::typst::layout::{Frame, FrameItem, GridCell, RepeatElem, Transform};
use ::typst::math::EquationElem;
use ::typst::model::{
    FigureCaption, FootnoteEntry, HeadingElem, OutlineEntry, ParElem, TableCell, TitleElem,
};
use ::typst::pdf::{ArtifactElem, ArtifactKind, PdfMarkerTag, PdfMarkerTagKind};
use ::typst::syntax::{FileId, LinkedNode, Source, Span, SyntaxKind};
use ::typst::text::{Glyph, RawLine, TextItem};
use ::typst::World;

type Node = (std::ops::Range<usize>, SyntaxKind);

struct File {
    id: FileId,
    src: Source,
    nodes: HashMap<Span, Node>,
}

struct Walk<'a> {
    world: &'a dyn World,
    files: Vec<File>,
    known: HashMap<FileId, Option<usize>>,
    /// Open structure elements, innermost last: (location, block id, kind).
    open: Vec<(Location, u32, u32)>,
    blocks: u32,
}

fn index(node: &LinkedNode, out: &mut HashMap<Span, Node>) {
    out.insert(node.span(), (node.range(), node.kind()));
    for child in node.children() {
        index(&child, out);
    }
}

fn same(a: &str, b: &str) -> bool {
    a == b || a.to_lowercase() == b.to_lowercase()
}

impl Walk<'_> {
    fn file(&mut self, id: FileId) -> Option<usize> {
        if let Some(hit) = self.known.get(&id) {
            return *hit;
        }
        let hit = self.world.source(id).ok().map(|src| {
            let mut nodes = HashMap::new();
            index(&LinkedNode::new(src.root()), &mut nodes);
            self.files.push(File { id, src, nodes });
            self.files.len() - 1
        });
        self.known.insert(id, hit);
        hit
    }

    /// One origin per glyph: [file << 1 | exact, from, to] in UTF-8 offsets.
    /// Glyphs of one source node are checked as a whole string: a show rule that
    /// splits a text restarts the offsets, and one letter can match by accident.
    fn origins(&mut self, t: &TextItem) -> Vec<[u32; 3]> {
        let mut out = Vec::with_capacity(t.glyphs.len());
        let mut i = 0;
        while i < t.glyphs.len() {
            let span = t.glyphs[i].span.0;
            let mut j = i + 1;
            while j < t.glyphs.len() && t.glyphs[j].span.0 == span {
                j += 1;
            }
            let part = &t.glyphs[i..j];
            i = j;
            let hit = span.id().and_then(|id| self.file(id));
            let node = hit.and_then(|fi| Some((fi, self.files[fi].nodes.get(&span)?.clone())));
            let Some((fi, (range, kind))) = node else {
                out.extend(part.iter().map(|_| NONE));
                continue;
            };
            let src = &self.files[fi].src;
            let body = &src.text()[range.clone()];
            let whole = [(fi as u32) << 1, range.start as u32, range.end as u32];
            if !matches!(kind, SyntaxKind::Text | SyntaxKind::MathText | SyntaxKind::Str) {
                out.extend(part.iter().map(|_| whole));
                continue;
            }
            // (offset, printed cluster), without glyphs the layout inserted (hyphens)
            let own = |g: &Glyph| !matches!(&t.text[g.range()], "\u{ad}" | "-");
            let fits = |shift: isize| {
                part.iter().filter(|g| own(g)).all(|g| {
                    let from = g.span.1 as isize + shift;
                    let c = &t.text[g.range()];
                    from >= 0
                        && body.get(from as usize..).is_some_and(|rest| {
                            let n: usize = rest.chars().take(c.chars().count()).map(char::len_utf8).sum();
                            same(&rest[..n], c)
                        })
                })
            };
            let mut shift = fits(0).then_some(0);
            if shift.is_none() {
                // a sliced text: unique place in its node, or the node as a whole
                let first = part.iter().map(|g| g.span.1).min().unwrap_or(0) as isize;
                let mut all = body.char_indices().map(|(b, _)| b as isize - first).filter(|s| fits(*s));
                shift = all.next();
                if all.next().is_some() {
                    shift = None;
                }
            }
            for g in part {
                let c = &t.text[g.range()];
                let exact = shift.and_then(|s| {
                    let from = (g.span.1 as isize + s) as usize;
                    let rest = body.get(from..)?;
                    let n: usize = rest.chars().take(c.chars().count()).map(char::len_utf8).sum();
                    let from = range.start + from;
                    same(&rest[..n], c).then(|| [(fi as u32) << 1 | 1, from as u32, (from + n) as u32])
                });
                out.push(exact.unwrap_or_else(|| whole));
            }
        }
        out
    }

    fn frame(&mut self, frame: &Frame, ts: Transform, page: u32, out: &mut Out) {
        for (pos, item) in frame.items() {
            let ts = ts.pre_concat(Transform::translate(pos.x, pos.y));
            match item {
                FrameItem::Group(g) => self.frame(&g.frame, ts.pre_concat(g.transform), page, out),
                FrameItem::Tag(Tag::Start(elem, _)) => {
                    let kind = kind(elem);
                    if kind != 0 {
                        self.blocks += 1;
                        self.open.push((elem.location().unwrap(), self.blocks, kind));
                    }
                }
                // Elements can end on a later page, after other ones started: close by identity.
                FrameItem::Tag(Tag::End(loc, ..)) => {
                    if let Some(i) = self.open.iter().rposition(|o| o.0 == *loc) {
                        self.open.remove(i);
                    }
                }
                FrameItem::Text(t) => {
                    let origins = self.origins(t);
                    let m = t.font.metrics();
                    out.runs.extend([page, out.glyphs.len() as u32 / 6, t.glyphs.len() as u32, out.text.len() as u32, t.text.len() as u32]);
                    let last = self.open.last().map_or((0, 0), |o| (o.1, o.2));
                    let all = self.open.iter().fold(0, |a, o| a | 1 << o.2);
                    let cell = self.open.iter().rev().find(|o| o.2 == CELL).map_or(0, |o| o.1);
                    out.runs.extend([last.0, last.1, all, cell]);
                    out.runs.extend(
                        [ts.sx.get(), ts.ky.get(), ts.kx.get(), ts.sy.get(), ts.tx.to_pt(), ts.ty.to_pt(),
                         t.size.to_pt(), m.ascender.at(t.size).to_pt(), m.descender.at(t.size).to_pt()]
                        .map(|v| (v as f32).to_bits()));
                    out.text.push_str(&t.text);
                    let mut x = 0.0;
                    for (g, [f, from, to]) in t.glyphs.iter().zip(origins) {
                        let w = g.x_advance.at(t.size).to_pt();
                        out.glyphs.extend([(x as f32).to_bits(), (w as f32).to_bits(),
                            (g.range.start as u32) << 16 | g.range.end as u32, f, from, to]);
                        x += w;
                    }
                }
                _ => {}
            }
        }
    }
}

// Structure kinds, shared with web/js/features/paper.js.
const CELL: u32 = 4;
fn kind(elem: &Content) -> u32 {
    if elem.is::<ParElem>() { 1 }
    else if elem.is::<HeadingElem>() || elem.is::<TitleElem>() { 2 }
    else if let Some(t) = elem.to_packed::<PdfMarkerTag>() {
        use PdfMarkerTagKind::*;
        if matches!(t.kind, ListItemLabel | ListItemBody | TermsItemBody) { 3 } else { 0 }
    }
    else if elem.is::<TableCell>() || elem.is::<GridCell>() { CELL }
    else if elem.is::<FigureCaption>() { 5 }
    else if elem.is::<FootnoteEntry>() { 6 }
    else if elem.is::<OutlineEntry>() { 7 }
    else if elem.is::<RawLine>() { 8 }
    else if elem.to_packed::<EquationElem>().is_some_and(|e| e.block.get(StyleChain::default())) { 9 }
    else if elem.is::<RepeatElem>() { 11 }
    else if let Some(a) = elem.to_packed::<ArtifactElem>() {
        // Headers, footers, watermarks and line numbers; other artifacts are ordinary decoration.
        if a.kind.get(StyleChain::default()) == ArtifactKind::Other { 0 } else { 10 }
    }
    else { 0 }
}

const NONE: [u32; 3] = [u32::MAX, 0, 0];

#[derive(Default)]
struct Out {
    runs: Vec<u32>,
    glyphs: Vec<u32>,
    text: String,
}

pub fn glyph_map<'a>(world: &dyn World, frames: impl Iterator<Item = &'a Frame>) -> Vec<u8> {
    let mut w = Walk { world, files: vec![], known: HashMap::new(), open: vec![], blocks: 0 };
    let mut out = Out::default();
    for (i, f) in frames.enumerate() {
        w.frame(f, Transform::identity(), i as u32, &mut out);
    }
    let files: Vec<String> = w.files.iter().map(|f| format!("{:?}", f.id)).collect();
    let files = files.join("\n");
    let mut bytes = Vec::new();
    for n in [out.runs.len(), out.glyphs.len(), out.text.len(), files.len()] {
        bytes.extend((n as u32).to_le_bytes());
    }
    for v in out.runs.iter().chain(&out.glyphs) {
        bytes.extend(v.to_le_bytes());
    }
    bytes.extend(out.text.as_bytes());
    bytes.extend(files.as_bytes());
    bytes
}
