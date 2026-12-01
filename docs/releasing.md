# Release built packages

1. Run `bun install --frozen-lockfile` and `bunx playwright install --with-deps chromium firefox webkit`.
2. Run `bun run verify`. This checks the terminal, line editor, shader ABI, and shader addon and packs them into `.artifacts/`. It tests the terminal tarball in Chromium and installs all four tarballs together to check declarations and runtime exports.
3. Inspect `ghostty-webgpu.tgz`, `ghostty-webgpu-line-editor.tgz`, `ghostty-webgpu-shader-abi.tgz`, and `ghostty-webgpu-shaders.tgz` in `.artifacts/`. The accompanying `release.json` records the source commit, package names, versions, and SHA-256 checksums. Keep these files unchanged after verification.
4. When cutting a version, update the affected patch versions and changelogs. Update addon peer ranges if the terminal version requires it. Commit those changes and repeat verification.
5. Tag the reviewed commit with `v<terminal-version>-<short-commit>`, using 7 to 40 lowercase commit characters, then push the tag. The CI workflow verifies the source and validates the tag version, commit prefix, tag target, and downloaded package checksums before creating a draft GitHub release containing the tested tarballs and manifest. Publish that draft after reviewing it.
6. Consumers pin each package's release asset URL. Install the shader addon and its matching `ghostty-webgpu-shader-abi.tgz` in the same command. See [installation](use-in-your-app.md#install-a-release).

The workflow uses the repository's GitHub token. Publishing to npm requires separate credentials and is optional. No package is published by a pull request.

`bun run pack:release` packs existing build output without rebuilding it. `bun run test:package:built` validates the manifest and checks the tarballs without repacking. To repeat the production npm configuration check, run `NODE_ENV=production npm_config_omit=dev bun run test:package:built`.
