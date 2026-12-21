# Offline effect gallery

Run `node tools/gallery.mjs` from the workspace root. Open `.cache/gallery/index.html` directly or inspect `.cache/gallery/sheet.png`. An optional directory argument changes the destination. Keep generated files outside version control.

Only [reviewed effects](../../library/vfx) are included. An empty selection produces an empty viewer and contact sheet. Adding examples, benchmarks or test fixtures leaves the selection unchanged.

## Publish a reviewed effect

Import the approved effect in [capture.ts](capture.ts) and add its framing and source path to `items`. Use a finite duration and concrete preview inputs. Keep helper modules beside their entry and use explicit `./name.ts` imports. Rebuild to capture the changes.

## Inspect a capture

The viewer embeds the captures and TypeScript sources for offline use. Filter by family, name or tag. Hover or focus a card to play it. Open the card to scrub, switch views, inspect local dependencies and copy source.

The generator records 24 frames from each of two camera positions on hardware WebGPU. The second view turns about 38 degrees. Metrics come from a separate full playback at 60 updates per second on the front camera. Tiles measure 384 × 384 pixels. GPU time includes the host scene and bloom. Draws, triangles and tracked bytes are peaks relative to the warmed host. Measure again in the intended scene and at the target resolution.
