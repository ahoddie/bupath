<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->


## Design guidelines

- **No eyebrows.** Never put a small label or kicker line above a heading. Put the category in the heading itself or drop it. Metadata like timestamps and IDs goes below or beside a title.
- **No stamps or seals.** No rubber stamps, rotated "APPROVED" badges or stamp textures. A sign-off is a plain signature block: name, role and timestamp.
- **Hover is a wash.** Anything clickable gets the same faint ink tint (ink at about 10%) on hover. The dark primary button lightens with a faint paper tint (about 14%) instead. Hover never switches to a different color, and the accent color is never used as a hover.
- **Headings are regular weight.** Size carries the hierarchy, not bold.
- **Slightly rounded corners and 1px borders everywhere.** 9px on boxes and cards, 6px on controls, 3px on marks and tags; nothing rounder. Keep a visible grid and strong rectangles.
- **One lively accent color, used as a fill only.** It never appears as text or as a line on its own. Anything filled with it gets dark text and a thin dark edge. Use it for progress bars, the current step and the logo; the primary button is ink with paper text.
- **No underlines** on links, quiet buttons or tabs.
- **Use only your own tokens.** Clear the framework's default colors, shadows, radii and type sizes so nothing outside your system can slip in, and never put raw hex values in components.
- **No helper sentences.** Don't add copy that explains the layout. If the UI needs explaining, fix the UI.
- **Positive phrasing in all copy.** Say what happens, not what something isn't (avoid "never", "without", "no X").
- **Accessibility basics.** Every text and background pair passes WCAG AA. Status is never shown by color alone, so each state also gets its own mark shape. Every input has a visible label. The focus ring stays.
- **Calm motion.** Ease-out curves only, with no bounce or spring, and everything respects reduced-motion settings.
- **One icon set, one icon per meaning.** Use lucide at 1.75 stroke.
- **Leave browser behavior alone.** Text selection keeps the browser's own highlight, and pages don't rubber-band when you scroll past the top or bottom.
