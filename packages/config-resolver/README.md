# @ghostty-webgpu/config-resolver

Read the current user's Ghostty dark and light terminal appearance from Node or Bun without touching browser bundles.

## Usage

```ts
import { resolveGhosttyConfigAppearance } from '@ghostty-webgpu/config-resolver'

const result = await resolveGhosttyConfigAppearance()
if (result.status === 'ready') {
  const profile = result.appearance.profiles.dark
  console.log(profile.theme.background, profile.surface.backgroundOpacity)
}
```

## Local native build

The package is private and ships no prebuilt binaries in Git. Build and verify the current host bundle into `.native/<target>/` with Zig `0.16.0`:

```bash
bun run --cwd packages/config-resolver verify
bun run --cwd packages/config-resolver build:native --zig /path/to/zig-0.16.0
bun run --cwd packages/config-resolver verify:native
```

## Target status

- `linux-x64` (`x86_64-linux-musl`, static ELF): built and verified natively on Linux x86_64 with Node and Bun.
- `darwin-arm64` (`aarch64-macos.13.0`, deployment target `minos 13.0`): built and verified natively on macOS 26.4 ARM64 with Node and Bun (Ventura 13.0 runtime not exercised).
- `darwin-x64`, `linux-arm64`: build definitions are present, not yet verified on matching hosts.
- Other OS/architecture pairs return `{ status: 'unavailable', reason: 'unsupported-platform' }`.
