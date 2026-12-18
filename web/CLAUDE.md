# web/: style guide for the page's CSS

- **No new classes for one element.** A new class is a reusable utility (like `.mono`,
  `.muted`), never a name for one component.
- **Use the semantics that exist.** Style an element by its tag (`select`, `button`) or by
  the class it already has (`.songs`, `.choir`) before adding anything to the markup.
- **No cascading rules that reach into specific children.** Prefer a rule on the element
  itself over `.parent child` or `.parent > *`. Existing rules of that shape are not a
  pattern to copy.
- **Narrow screens wrap, they do not scroll sideways.** A flex row gets `flex-wrap: wrap`,
  and its boxes get `min-width: 0; max-width: 100%` so they can shrink to the screen. Check
  at a 320 px viewport.
