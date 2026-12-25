#import "src/draw.typ"
#import "src/boxes.typ": *
#import "@preview/base:0.1.0": frame
#import "@preview/base:0.1.0" as base

/// Draws every shape of the body.
///
/// ```example
/// #canvas({ circle((0, 0)) })
/// ```
#let canvas(
  /// The code to run.
  /// -> array | none
  body,
  /// Length of one unit.
  /// -> length
  length: 1cm, // plain remark
) = body

#let half-canvas = canvas.with(length: 0.5cm)
#let paint = draw.circle
#let (north, south: south-pole) = (north: 1, south: 2)
#let version = "1.2.0"
#let _internal(x) = x
