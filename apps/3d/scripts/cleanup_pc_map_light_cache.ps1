param(
    [Parameter(Mandatory=$true)]
    [ValidateSet('ascension','threshold','navalbattle-height')]
    [string]$MapKey,
    [switch]$HeightQaComplete
)
$ErrorActionPreference='Stop'
$mapWorkspace=Split-Path -Parent $PSScriptRoot
$mapRoot=[System.IO.Path]::GetFullPath((Join-Path $mapWorkspace ('resources\pc-1.101.37119.18\maps\'+$MapKey)))
if ((Get-Item -LiteralPath $mapRoot -Force).Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'Map root is a reparse point.' }
if (-not $HeightQaComplete) { throw 'Highest-LOD cache is still reserved for height baking; explicit completed QA is required.' }
$mapRegistry=Join-Path $mapRoot 'validated-models.json'
if ($MapKey -ne 'navalbattle-height') {
    $mapFiles=(Get-Content -LiteralPath $mapRegistry -Raw -Encoding UTF8 | ConvertFrom-Json).files
    foreach ($mapFile in $mapFiles) {
        $mapOutput=Join-Path $mapWorkspace $mapFile.relative_path
        if ((Get-FileHash -LiteralPath $mapOutput -Algorithm SHA256).Hash -ne $mapFile.sha256) { throw 'Delivered model differs from validated registry.' }
    }
} else {
    $mapTerrain=Get-Content -LiteralPath (Join-Path $mapRoot 'source-data\terrain-recovery-report.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not $mapTerrain.complete_sample_coverage -or $mapTerrain.max_shared_edge_height_difference_m -ne 0) { throw 'Height source did not pass source terrain checks.' }
}
$mapManifestPath=Join-Path $mapRoot 'extraction-manifest.json'
$mapManifest=Get-Content -LiteralPath $mapManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($mapProperty in $mapManifest.PSObject.Properties) {
    $mapEntry=$mapProperty.Value
    if ($mapEntry.file.StartsWith('raw/')) {
        $mapEntry | Add-Member -NotePropertyName reextractable_after_validated_cache_cleanup -NotePropertyValue $true -Force
    }
}
[System.IO.File]::WriteAllText($mapManifestPath,($mapManifest | ConvertTo-Json -Depth 10),[System.Text.UTF8Encoding]::new($false))
$mapTargets=@('raw','source-data\meshes','material-data\textures','material-data\portable')
$mapRemoved=@()
foreach ($mapRelative in $mapTargets) {
    $mapTarget=[System.IO.Path]::GetFullPath((Join-Path $mapRoot $mapRelative))
    if (-not $mapTarget.StartsWith($mapRoot+[System.IO.Path]::DirectorySeparatorChar,[System.StringComparison]::OrdinalIgnoreCase)) { throw 'Cache target escaped the named map.' }
    if (-not (Test-Path -LiteralPath $mapTarget)) { continue }
    $mapWalk=$mapRoot
    foreach ($mapPart in $mapRelative.Split('\')) {
        $mapWalk=Join-Path $mapWalk $mapPart
        if ((Get-Item -LiteralPath $mapWalk -Force).Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'Cache path traverses a reparse point.' }
    }
    if ((Resolve-Path -LiteralPath $mapTarget).Path -ne $mapTarget) { throw 'Unexpected cache resolution.' }
    $mapItems=@(Get-ChildItem -LiteralPath $mapTarget -Force -Recurse)
    if (@($mapItems | Where-Object { $_.Attributes -band [System.IO.FileAttributes]::ReparsePoint }).Count) { throw 'Cache contains a reparse point.' }
    $mapLeaves=@($mapItems | Where-Object { -not $_.PSIsContainer })
    $mapBytes=($mapLeaves | Measure-Object -Property Length -Sum).Sum
    Remove-Item -LiteralPath $mapTarget -Recurse -Force
    $mapRemoved += [pscustomobject]@{ relative_path=$mapRelative; files=$mapLeaves.Count; bytes=$mapBytes }
}
$mapReport=[pscustomobject]@{
    status='completed'; map=$MapKey; height_qa_completed=$true
    method='Permanent removal of this task generated raw/highest-LOD/intermediate-texture caches; original game and previous models untouched'
    kept='Final packed models, light geometry, full 1m source terrain, source hashes/manifests and audit reports'
    removed=$mapRemoved; bytes=($mapRemoved | Measure-Object -Property bytes -Sum).Sum
}
$mapJson=$mapReport | ConvertTo-Json -Depth 7
[System.IO.File]::WriteAllText((Join-Path $mapRoot 'cache-cleanup.json'),$mapJson,[System.Text.UTF8Encoding]::new($false))
$mapJson
