# Refresh the Relay screenshots

The [README](../../README.md) and the published guides share [the same captures](../../packages/site/public/images). Use the [first-test walkthrough](../../docs/FIRST_TEST.md) with a clean workspace and the local train example. Keep personal apps, test data, and browser profiles out of public screenshots.

Capture the rendered app at 2× device scale. Use a 1010 × 625 viewport for the recorder and a 1130 × 726 viewport with the sidebar closed for reports. Leave the pointer outside the content. Save lossless WebP at the original pixel dimensions.

| Filename                | Moment                                                              |
| ----------------------- | ------------------------------------------------------------------- |
| `rail-record.webp`      | After adding the confirmation check, before stopping                |
| `rail-review.webp`      | First step selected, Before visible, test named Reserve train seats |
| `rail-passed.webp`      | Passing report, Overview tab                                        |
| `rail-screenshots.webp` | Passing report, Screenshots tab                                     |
| `rail-failed.webp`      | Sold-out run, Screenshots tab, first step selected                  |

Repeat the review and failed captures in dark mode with the suffix `-dark.webp`. Preview the README in both themes and open the images at full resolution. Run `pnpm check:docs` and the [site checks](../../packages/site/README.md) after updating the guides.
