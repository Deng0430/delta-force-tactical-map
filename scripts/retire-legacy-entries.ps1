# Archive compatibility links themselves. Do not recurse into or delete any target.
$ErrorActionPreference = 'Stop'
$workspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$shared = if ($env:DELTAFORCE_RESOURCES_DIR) { [IO.Path]::GetFullPath($env:DELTAFORCE_RESOURCES_DIR) } else { [IO.Path]::GetFullPath((Join-Path $workspace '..\delta-force-resources')) }
$journal = Join-Path $shared 'manifests\new-entry-rebuild-2026-11-16'
$archive = Join-Path $journal 'retired-compatibility-links'
$legacyRoots = @(
  @{ old='D:\Programming\map-tools'; app=(Join-Path $workspace 'apps\2d'); name='2d' },
  @{ old='D:\Programming\map-tool-3D'; app=(Join-Path $workspace 'apps\3d'); name='3d' }
)
if (Test-Path -LiteralPath $archive) { throw 'Retirement archive already exists; refusing to merge or overwrite' }
$plan = @()
foreach ($mapping in $legacyRoots) {
  if ((Get-Item -LiteralPath $mapping.old).LinkType) { throw 'Expected a physical compatibility shell, not a linked project root' }
  foreach ($entry in Get-ChildItem -LiteralPath $mapping.old -Force) {
    if ($entry.Name -eq '.git') { continue } # Keep current Codex/Git discovery functional until the old session is closed.
    if ($entry.PSIsContainer) {
      if ($entry.LinkType -ne 'Junction') { throw "Unexpected real directory in legacy shell: $($entry.FullName)" }
      $target = [IO.Path]::GetFullPath([string]$entry.Target)
      if (-not $target.StartsWith($workspace.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { throw "Unexpected link target: $target" }
    } else {
      if ($entry.LinkType -ne 'HardLink') { throw "Unrecognized file in legacy shell; preserving everything: $($entry.FullName)" }
      $canonicalFile = Join-Path $mapping.app $entry.Name
      if (-not (Test-Path -LiteralPath $canonicalFile) -or (Get-FileHash -LiteralPath $entry.FullName).Hash -ne (Get-FileHash -LiteralPath $canonicalFile).Hash) { throw "Legacy file differs from canonical: $($entry.FullName)" }
    }
    $plan += @{ old=$entry.FullName; destination=(Join-Path (Join-Path $archive $mapping.name) $entry.Name); kind=$entry.LinkType; target=$entry.Target }
  }
}
# All targets are validated before performing a single move.
foreach ($mapping in $legacyRoots) { New-Item -ItemType Directory -Path (Join-Path $archive $mapping.name) -Force | Out-Null }
foreach ($item in $plan) {
  Move-Item -LiteralPath $item.old -Destination $item.destination -Force
  if ((Get-Item -LiteralPath $item.destination).LinkType -ne $item.kind) { throw "Link type changed while retiring $($item.old)" }
}
[IO.File]::WriteAllText((Join-Path $journal 'retired-entries.json'), ($plan | ConvertTo-Json -Depth 5))
Write-Output "Archived $($plan.Count) compatibility links without touching targets. Old application entry points are now disabled."
