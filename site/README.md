# ghostty-webgpu site

The landing page and Starlight docs build together. Every visit draws one of ascii.rest's colour scenes in a ghostty-webgpu terminal, and the whole site takes that scene's colours (`src/scene/`). The landing page's sections are ascii.rest pieces in those colours (`src/scene/art.ts`); the docs keep the tab's scene through `SceneTheme.astro` and `src/styles/docs-theme.css`. Add `?scene=<name>` to any page to pin a scene.

## Build from the repository root

```sh
bun install --frozen-lockfile
bun run site:worker:build
```

The build checks examples, generates the API reference from `dist/**/*.d.ts`, validates internal links, and builds the Pagefind search index.

The docs workspace pins TypeScript 6.0.3 for TypeDoc's JavaScript compiler API. Example checks use the package compiler and the built declarations. Package builds stay on the root TypeScript version.

`scripts/package-aliases.ts` resolves browser examples to the built package entry points.

## Write a page

Pages live in `src/content/docs/docs/`. Put executable TypeScript examples in `src/examples/`, import their source with `?raw`, and display it with Starlight's `Code` component. The example checker rejects handwritten JavaScript and TypeScript fences so displayed code always comes from a checked module. It also extracts and compiles the package README's executable fences. The API currently has no TSDoc `@example` blocks.

Use absolute published docs URLs in authored Markdown. `scripts/docs-links.ts` rewrites those URLs to the active build base before link validation. Generated reference links follow the base chosen by Starlight TypeDoc.

CI checks the docs and echo terminal at desktop and phone widths, then exercises Pagefind search. `docs:check` runs the PTY example on a free port and checks binary output, resize, and the tutorial's input guards. The Cloudflare Worker serves the site at <https://ghostty.shaulavo.dev/>.

## Preview locally

```sh
bun run --cwd site preview --ignore-lock --host 127.0.0.1 --port 4327
```

Choose a free port and stop the server when done. The echo component uses the same checked module shown on the quick-start page. Its fallback text remains readable when JavaScript is disabled.
