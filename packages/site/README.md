# Relay website

The public landing page and documentation live together in this package. It uses Next.js,
Fumadocs MDX/Core/UI, Tailwind CSS 4, shared Relay shadcn components, and shadcn's component patterns, cool neutral surfaces, and Relay’s native loop artwork.

Production: [relay-lime-pi.vercel.app](https://relay-lime-pi.vercel.app), with
[documentation](https://relay-lime-pi.vercel.app/docs).

## Develop

From the repository root:

```bash
pnpm install
pnpm dev:site
```

Open `http://localhost:3002`. The product app uses its own process and port.

## Build and host

The Vercel project `relay` builds from the repository root using `vercel.json` and
publishes only `packages/site/out`. Its production and preview environments set
`NEXT_PUBLIC_SITE_URL=https://relay-lime-pi.vercel.app`. Local device data, runs,
credentials, and agent worktrees are excluded from CLI uploads by `.vercelignore`.
From the linked repository root, deploy with `vercel deploy --prod`.

Set `NEXT_PUBLIC_SITE_URL` to the public HTTPS origin in this package's `.env.local`, or in
the build environment. Then:

```bash
pnpm build:site
```

Deploy `packages/site/out/` to a static host. The build prerenders the landing page, all docs,
the search index, sitemap, and robots file. Markdown exports, `llms.txt`, and `llms-full.txt`
are generated from the same MDX content; no search service or API credentials are required.

Use a host that serves exported `.html` routes without the extension (or rewrites `/docs/foo`
to `/docs/foo.html`). No Relay runtime, account data, or device access is part of the site.

## Edit content

Guides are tracked MDX under `content/docs/`. Keep title and description frontmatter fields on
one line, and update the containing `meta.json` when adding or reordering a page. Use absolute
`/docs/...` links. Code blocks use Fumadocs' copy controls and syntax highlighting.

```bash
pnpm --filter @relay/site check:content
pnpm --filter @relay/site typecheck
```

The dev/build command prepares Markdown first. If checking fresh content without either command,
run `node packages/site/scripts/prepare-content.mjs` first.

Keep release claims grounded in the current repository. Relay is currently installed from
source, and upstream e2e projects use their installed runner and the Relay reporter. The landing
page previews and guide screenshots are real captures from an owned local demo; they never
control a browser or device on the documentation site.

## Brand and product imagery

`prepare-brand-assets.mjs` resizes the exact loop artwork from
`packages/desktop/resources/Relay.icon/Assets/relay-loop.png`. It supplies the header,
favicon, and Apple touch icon; do not replace it with a hand-drawn approximation.

Regenerate the social preview after changing the brand artwork.

```bash
node packages/site/scripts/prepare-brand-assets.mjs
node packages/site/scripts/prepare-social-image.mjs
```

## Refresh the Relay screenshots

The [README](../../README.md) and the published guides share [the same captures](./public/images). Use the [first-test walkthrough](../../docs/FIRST_TEST.md) with a clean workspace and the local train example. Keep personal apps, test data, and browser profiles out of public screenshots.

Capture the rendered app at 2× device scale. Use a 1010 × 625 viewport for the recorder and a 1130 × 726 viewport with the sidebar closed for reports. Leave the pointer outside the content. Save lossless WebP at the original pixel dimensions.

| Filename                | Moment                                                              |
| ----------------------- | ------------------------------------------------------------------- |
| `rail-record.webp`      | After adding the confirmation check, before stopping                |
| `rail-review.webp`      | First step selected, Before visible, test named Reserve train seats |
| `rail-passed.webp`      | Passing report, Overview tab                                        |
| `rail-screenshots.webp` | Passing report, Screenshots tab                                     |
| `rail-failed.webp`      | Sold-out run, Screenshots tab, first step selected                  |

Capture `rail-review`, `rail-failed`, and `rail-screenshots` again in dark mode with the suffix `-dark.webp`. Preview the README in both themes and open the images at full resolution. Run `pnpm check:docs` and the [site checks](#edit-content) after updating the guides.
