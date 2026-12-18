# Large catalog grid checks

The Discover and Library views use `VirtualPosterGrid`. Poster requests use the
browser's lazy-loading behavior, and the poster cover keeps a 2:3 aspect ratio
while the image loads. The Home shelves show only the cards that fit in one row.

Run the synthetic grid and artwork checks from an installed web workspace:

```sh
cd apps/web
./node_modules/.bin/vitest run src/components/virtual-poster-grid.test.tsx src/components/poster-artwork.test.tsx --silent=false
```

The grid fixture contains 1,200 titles at a 320px viewport width, with a
simulated 640px scroll viewport and 270px rows. It checks that the first title
is immediately rendered, that the mounted card count stays bounded after
scrolling, and that missing artwork does not remove the poster's reserved
space. The artwork fixture checks lazy loading, dimensions, a failed image, an
absent image, and recovery when a different poster URL is supplied.

Before and after the artwork fallback, the virtual grid mounted 10 cards and 8
posters on first render and 10 cards after a 3,000px scroll. The current test
also records first-commit time (52.6ms in one run); the earlier baseline timed
the commit together with its 20ms settle wait, so those wall-clock figures are
not comparable. The mounted-card count stayed constant, as expected: the grid
was already virtualized. The added resilience is that a
present-but-unavailable poster now shows the same neutral placeholder as an
item with no poster.

These are jsdom checks, not phone-browser benchmarks. The viewport and row
heights are simulated because jsdom does not lay out CSS; the timer does not
measure image downloads, browser paint, scroll frame rate, or device CPU. Search
results remain an ordinary CSS grid so every result remains in the keyboard
tab order; this check does not measure large cross-add-on search result sets.
