#import "/src/boxes.typ": note as remark

/// Draws a circle, see #link("https://example.org")[the manual].
/// <img src=x onerror=alert(1)>
///
/// - ..points (coordinate, style): Center of the circle.
///   Two points also set the radius.
/// - name (none, str): Name for later use
///
/// === Styling
/// - radius (number) = 1: Size of the circle
#let circle(..points, name: none) = {
  let hidden(a) = a
  points
}
#let rect = (a, b, radius: 0pt) => a

/// Documented here, defined below.
#let line(from, to, /// -> color
  stroke: black) = {}
#let line = [a].func().with("line")
