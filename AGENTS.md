# Working in ThreeRT Systems

Run commands from the workspace root. Install the locked dependencies with `npm ci`. All three packages are private npm workspaces.

## Where changes belong

- Effect definitions, playback, simulation and planning live in `packages/vfx/src`. Keep the core entry point usable without Three.js, browser globals or GPU types. Put renderer-specific code in `src/webgpu`.
- Implement material behavior and shader nodes in `packages/materials/src`. Keep catalog inspection and CPU evaluation usable without a renderer.
- Define shared inputs and validation in `packages/authoring/src`. Edit templates in `packages/authoring/tools`. Generated files carry a header. Format the sources with `npm run format`, then run `npm run generate` and include the regenerated files with the change.
- Import other packages through the entry points listed in their `package.json`. Keep Zod and document linking out of the runtime dependency graphs. The workspace uses explicit file extensions for local imports.
- Put unit tests beside their package. Put public cross-package workflows in `tests/integration`. Examples should run from the repository root with the installed dependencies.

## VFX performance

For effect creation, optimization or profiling, read [the VFX performance guide](packages/vfx/PERFORMANCE.md). Capture a repeatable baseline, change one variable at a time and report both frame cost and visual impact. Keep quality choices local to the effect.

## Verification

Start with the affected package's test script, then run `npm run check`. For rendering, material binding or device simulation changes, also run `npm run test:webgpu` on a supported machine and record the adapter used. Report any checks you could not run.

Use small deterministic test inputs. Keep captures, recordings and machine-specific reports outside version control. Avoid absolute paths and dependencies on sibling checkouts.
