# Development

SIDSource was extracted from [c64bridge](https://github.com/chrisgleissner/c64bridge). The directory layout is in [repository structure](repository-structure.md).

The [architecture decision records](adr/README.md) say what SIDSource is and which rules every change follows. Larger changes start with a [spec](specs/README.md).

## Build and test

```sh
npm ci
npm run build
npm test
npm run test:bun
```

`npm test` runs the Node test runner in both packages. `npm run test:bun` runs the same tests with Bun. Tests that need an external tool or local data, such as `sidplayfp`, an assembler or HVSC, are skipped when it is not available.

The SID v5 compatibility tests build raw headers and diagnostic 6502 programs in the test suite. They cover packed metadata, song lengths and subtune selection, eight-chip stereo routing, and FM-only playback on both emulators.

## Differential tests

The tracker import and export tests compare SIDSource with the original players of GoatTracker, CheeseCutter, SID Factory II, SID-Wizard and JCH NewPlayer. The `differential` CI job downloads pinned player tools, but does not download HVSC or CGSC music. Nothing third-party is committed.

`sidsource/test/fixtures/differential.lock.json` pins tools and optional corpus fixtures by URL, version, licence and SHA-256. To run the player tests locally without fetching copyrighted music:

```sh
node sidsource/scripts/fetch-differential-tools.mjs --only goattracker,sidfactory2,cheesecutter,cheesecutter-stereo,sid-wizard --dir ~/.cache/sidsource-differential > differential.env
set -a; . ./differential.env; set +a   # player tool paths and SIDSOURCE_DIFFERENTIAL=1
export SIDSOURCE_DIFFERENTIAL_ALLOW_LOCAL_CORPUS_SKIP=1
# Optional: uncomment and use authorized local copies. HVSC_DIR should contain C64Music contents;
# CGSC_DIR should contain MUS files (and STR siblings). Pinned CGSC checks run if all pinned files are present.
# export SIDSOURCE_HVSC_DIR=/path/to/C64Music
# export SIDSOURCE_CGSC_DIR=/path/to/CGSC
cd sidsource && node --import tsx/esm --test test/interchange{GoatTracker,CheeseCutter,Sf2,Sf2Drivers,Swm,Jch,Mus}.test.mjs
```

Building `gt2reloc` needs `gcc`, `g++`, `make`, `unzip` and the SDL 1.2 development files (`sdl-config`). The script runs the downloaded build with only `PATH`, `HOME` and `CFLAGS` in its environment. With `SIDSOURCE_DIFFERENTIAL=1`, or when the variable of a tool is set, a missing player tool is an error instead of a skip. Setting `SIDSOURCE_HVSC_DIR` makes the JCH corpus check required. Setting `SIDSOURCE_CGSC_DIR` makes the 200-file smoke test required; a general CGSC directory can run that test without containing the pinned reference subset. The pinned-reference tests run when that subset is present. Set `SIDSOURCE_CGSC_PINNED_DIR` to require that all pinned reference files are present.

To re-pin an entry whose bytes changed upstream (for example GitHub re-compressing a source archive, or HVSC replacing a tune), the fetch fails with a checksum mismatch that shows both checksums. Download the URL, check that the content is still the intended release or commit (diff the extracted tree against the previous pin), then replace `sha256` and `version` in the lock file. Update the thresholds of the affected tests only if the measured agreement changed.

## Releases

Each package is released separately by pushing a tag. The tag is `<package>@<version>` and the version must equal `version` in that package's `package.json`. The tagged commit must be on `main`. `sidsource` depends on `6502-toolkit`, so tag `6502-toolkit` first and wait until that version is on npm:

```sh
git tag 6502-toolkit@0.9.0
git push origin 6502-toolkit@0.9.0
# after the release workflow has succeeded and `npm view 6502-toolkit@0.9.0 version` prints the version
git tag sidsource@0.9.0
git push origin sidsource@0.9.0
```

`.github/workflows/release.yaml` runs only for these tags. It builds, runs the Node and Bun tests and the consumer checks, and publishes the package with `npm publish --provenance --access public` through npm trusted publishing (OIDC): no npm token is stored in the repository. Each package (`sidsource`, `6502-toolkit`) needs a trusted publisher on npmjs.com for the repository `chrisgleissner/sidsource` and the workflow file `release.yaml`, with `npm publish` among its allowed actions. npm compares the repository name exactly, so a repository rename needs the publisher to be changed. Pushes to branches and pull requests do not start it. Before tagging, move the "Unreleased" changelog entries under the new version.

A `sidsource` release reads the current SIDSource language version and may retain earlier versions. The 1.9 release line reads 1.7, 1.8 and 1.9. Every score declares its version as `sidsource: <version>`. The version of the language follows semantic versioning: an addition raises the minor version, and a change that can break a valid score raises the major version ([ADR-0021](adr/0021-changes-before-version-1.md)). A test compares the compiled examples with stored hashes. Retiring a language version is a breaking release of the package, whose release notes name the last release that reads it. Release 0.13.0 retired SIDSource 1.0 to 1.6; `sidwave@0.12.1` reads them.

## Related projects

- [c64bridge](https://github.com/chrisgleissner/c64bridge) is an MCP server that connects coding agents to VICE and Ultimate hardware. It is an optional integration that writes, compiles and plays SIDSource scores on VICE or a device. SIDSource does not need it.
- [SIDFlow](https://github.com/chrisgleissner/sidflow) analyses SID collections and streams similar tunes. It is a separate project. The scripts that select the reconstruction corpus can read its published analysis data.
- [6502-toolkit](../6502-toolkit/README.md) is the assembler and disassembler in this repository. It was extracted from c64bridge.
