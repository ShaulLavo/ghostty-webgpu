# Release built packages

1. Run `bun install --frozen-lockfile` and `bunx playwright install --with-deps chromium firefox webkit`.
2. Run `bun run verify`. This checks the terminal, line editor, shader ABI, and shader addon and packs them into `.artifacts/`. It tests the terminal tarball in Chromium and installs all four tarballs together to check declarations and runtime exports.
3. Inspect `ghostty-webgpu.tgz`, `ghostty-webgpu-line-editor.tgz`, `ghostty-webgpu-shader-abi.tgz`, and `ghostty-webgpu-shaders.tgz` in `.artifacts/`. The accompanying `release.json` records the source commit, package names, versions, and SHA-256 checksums. Keep these files unchanged after verification.
4. Add a patch changeset for each published package that changed. Leave package versions unchanged in the feature PR.
5. After merge, the [release workflow](../.github/workflows/release.yml) opens or updates a version PR. Review the versions and changelog. Merging that PR runs the publish script on main. Verify the [npm package](https://www.npmjs.com/package/ghostty-webgpu), provenance and tag against the release commit.

Use the [npm installation guide](use-in-your-app.md) for consumers. The CI tarballs are for verification.

`bun run pack:release` packs existing build output without rebuilding it. `bun run test:package:built` validates the manifest and checks the tarballs without repacking. To repeat the production npm configuration check, run `NODE_ENV=production npm_config_omit=dev bun run test:package:built`.
