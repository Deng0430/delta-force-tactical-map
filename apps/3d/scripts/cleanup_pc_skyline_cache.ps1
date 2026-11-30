# Remove only this task's generated cache after both outputs pass validation.
$ErrorActionPreference = 'Stop'
$skylineWorkspace = Split-Path -Parent $PSScriptRoot
$skylineRoot = [System.IO.Path]::GetFullPath((Join-Path $skylineWorkspace 'resources\pc-1.101.37119.18\maps\skyline'))
$skylineAllowed = $skylineRoot + [System.IO.Path]::DirectorySeparatorChar
$skylineRegistry = Get-Content -LiteralPath (Join-Path $skylineWorkspace 'resources\pc-skyline-models-20261112.json') -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($skylineFile in $skylineRegistry.files) {
    $skylineModel = Join-Path $skylineWorkspace $skylineFile.relative_path
    if ((Get-FileHash -LiteralPath $skylineModel -Algorithm SHA256).Hash -ne $skylineFile.sha256) {
        throw 'Delivered model differs from validated registry. Cache cleanup cancelled.'
    }
}
$skylineTargets = @('raw', 'source-data\meshes', 'material-data\textures', 'material-data\portable')
$skylineRemoved = @()
foreach ($skylineRelative in $skylineTargets) {
    $skylineTarget = [System.IO.Path]::GetFullPath((Join-Path $skylineRoot $skylineRelative))
    if (-not $skylineTarget.StartsWith($skylineAllowed, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw 'Cache target escaped the new Skyline directory.'
    }
    if (-not (Test-Path -LiteralPath $skylineTarget)) { continue }
    if ((Get-Item -LiteralPath $skylineTarget -Force).Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
        throw 'Cache target is a reparse point; cleanup cancelled.'
    }
    $skylineResolved = (Resolve-Path -LiteralPath $skylineTarget).Path
    if ($skylineResolved -ne $skylineTarget) { throw 'Unexpected resolved cache path.' }
    $skylineItems = @(Get-ChildItem -LiteralPath $skylineTarget -Force -Recurse)
    if (@($skylineItems | Where-Object { $_.Attributes -band [System.IO.FileAttributes]::ReparsePoint }).Count -gt 0) {
        throw 'Cache contains a reparse point; inspect before deleting.'
    }
    $skylineBytes = ($skylineItems | Where-Object { -not $_.PSIsContainer } | Measure-Object -Property Length -Sum).Sum
    $skylineCount = @($skylineItems | Where-Object { -not $_.PSIsContainer }).Count
    Remove-Item -LiteralPath $skylineTarget -Recurse -Force
    $skylineRemoved += [pscustomobject]@{ relative_path=$skylineRelative; files=$skylineCount; bytes=$skylineBytes }
}
$skylineReport = [pscustomobject]@{
    status='completed'; method='Permanent removal of generated Skyline-only caches; original game and previous maps untouched'
    outputs_verified=$true; removed=$skylineRemoved; bytes=($skylineRemoved | Measure-Object -Property bytes -Sum).Sum
}
$skylineJson = $skylineReport | ConvertTo-Json -Depth 6
[System.IO.File]::WriteAllText((Join-Path $skylineRoot 'cache-cleanup.json'), $skylineJson, [System.Text.UTF8Encoding]::new($false))
$skylineJson
