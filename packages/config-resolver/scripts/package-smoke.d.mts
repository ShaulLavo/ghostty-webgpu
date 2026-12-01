export interface PackedPackageInspection {
  readonly entries: readonly string[]
  readonly extractedRoot: string
  readonly tarball: string
}

export function expectedNoBundleReason(
  platform?: string,
  arch?: string,
): 'resolver-failed' | 'unsupported-platform'

export function packAndInspectPackage(
  packageDir: string,
  workDir: string,
): Promise<PackedPackageInspection>
