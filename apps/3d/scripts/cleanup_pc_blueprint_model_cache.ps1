param([switch]$Apply,[switch]$ModelAndHeightQaComplete)
$ErrorActionPreference='Stop'
$cacheWorkspace=[System.IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$cacheMapsRoot=[System.IO.Path]::GetFullPath((Join-Path $cacheWorkspace 'resources\pc-1.101.37119.18\maps'))
$cacheReportPath=Join-Path $cacheWorkspace 'resources\pc-1.101.37119.18\cache-cleanup-blueprint-20261112.json'
$cacheScopes=@(
    'ascension\blueprint-supplement',
    'threshold\blueprint-supplement',
    'navalbattle-height',
    'navalbattle-height\blueprint-supplement'
)
$cacheTargets=@()
$cacheManifests=@()
if ($Apply -and -not $ModelAndHeightQaComplete) { throw 'Explicit completed model and height QA is required.' }

function Get-SafeCachePath([string]$relative) {
    $resolved=[System.IO.Path]::GetFullPath((Join-Path $cacheMapsRoot $relative))
    if (-not $resolved.StartsWith($cacheMapsRoot+'\',[System.StringComparison]::OrdinalIgnoreCase)) { throw 'Cache target escaped the named maps directory.' }
    $walk=$cacheMapsRoot
    foreach ($part in $relative.Split('\')) {
        $walk=Join-Path $walk $part
        if ((Test-Path -LiteralPath $walk) -and ((Get-Item -LiteralPath $walk -Force).Attributes -band [System.IO.FileAttributes]::ReparsePoint)) { throw 'Cache path traverses a reparse point.' }
    }
    return $resolved
}

# Validate the final delivery before considering any cache. No source geometry,
# preview-light image, validation report or previous delivery is a target.
foreach ($key in @('ascension','threshold','navalbattle-height')) {
    $registry=Get-Content -LiteralPath (Join-Path $cacheMapsRoot ($key+'\validated-models.json')) -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($entry in $registry.files) {
        $file=Join-Path $cacheWorkspace $entry.relative_path
        if ((Get-Item -LiteralPath $file).Length -ne $entry.bytes -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $entry.sha256) { throw 'A delivered model differs from its validated registry.' }
    }
}

foreach ($scope in $cacheScopes) {
    $scopeRoot=Get-SafeCachePath $scope
    $manifestPath=Join-Path $scopeRoot 'extraction-manifest.json'
    $manifest=Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $rawKnown=@{}
    foreach ($property in $manifest.PSObject.Properties) {
        $entry=$property.Value
        if ($entry.file.StartsWith('raw/')) { $rawKnown[$entry.file.Replace('/','\')]=$entry }
    }
    $cacheManifests += [pscustomobject]@{ path=$manifestPath; manifest=$manifest }
    foreach ($kind in @('raw','material-data\textures','material-data\portable')) {
        $relative=$scope+'\'+$kind
        $target=Get-SafeCachePath $relative
        if (-not (Test-Path -LiteralPath $target)) { continue }
        if ((Resolve-Path -LiteralPath $target).Path -ne $target) { throw 'Unexpected cache resolution.' }
        $items=@(Get-ChildItem -LiteralPath $target -Force -Recurse)
        if (@($items | Where-Object { $_.Attributes -band [System.IO.FileAttributes]::ReparsePoint }).Count) { throw 'A cache contains a reparse point.' }
        $files=@($items | Where-Object { -not $_.PSIsContainer })
        $known=@{}
        if ($kind -eq 'material-data\textures') {
            $decoded=Get-Content -LiteralPath (Join-Path $scopeRoot 'material-data\decoded-textures.json') -Raw -Encoding UTF8 | ConvertFrom-Json
            foreach ($property in $decoded.textures.PSObject.Properties) {
                foreach ($file in $property.Value.png_files) { $known[$file.Replace('/','\')]=$true }
            }
        } elseif ($kind -eq 'material-data\portable') {
            $portable=Get-Content -LiteralPath (Join-Path $scopeRoot 'material-data\portable-materials.json') -Raw -Encoding UTF8 | ConvertFrom-Json
            foreach ($property in $portable.materials.PSObject.Properties) {
                foreach ($field in @('color_png','normal_png')) {
                    $file=$property.Value.$field
                    if ($file) { $known[$file.Replace('/','\')]=$true }
                }
            }
        }
        foreach ($file in $files) {
            if ($kind -eq 'raw') {
                $relativeFile=$file.FullName.Substring($scopeRoot.Length+1)
                if (-not $rawKnown.ContainsKey($relativeFile)) { throw ('Unknown raw file was not approved for cleanup: '+$file.FullName) }
                $entry=$rawKnown[$relativeFile]
                if ($file.Length -ne $entry.bytes -or (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne $entry.sha256) { throw ('Raw file changed after extraction: '+$file.FullName) }
            } else {
                $relativeFile=$file.FullName.Substring((Join-Path $scopeRoot 'material-data').Length+1)
                if (-not $known.ContainsKey($relativeFile)) { throw ('Unknown intermediate image was not approved for cleanup: '+$file.FullName) }
            }
        }
        $cacheTargets += [pscustomobject]@{ relative_path=$relative; path=$target; files=$files.Count; bytes=[long](($files | Measure-Object -Property Length -Sum).Sum) }
    }
}

$cacheTotal=[long](($cacheTargets | Measure-Object -Property bytes -Sum).Sum)
if (-not $Apply) {
    [pscustomobject]@{ status='verified-dry-run'; bytes=$cacheTotal; targets=$cacheTargets | Select-Object relative_path,files,bytes } | ConvertTo-Json -Depth 7
    exit 0
}

# Mark all raw entries before any deletion. This is deliberately separate from
# the frozen source-data manifests used by model and surface-height QA.
foreach ($record in $cacheManifests) {
    foreach ($property in $record.manifest.PSObject.Properties) {
        if ($property.Value.file.StartsWith('raw/')) {
            $property.Value | Add-Member -NotePropertyName reextractable_after_validated_cache_cleanup -NotePropertyValue $true -Force
        }
    }
    [System.IO.File]::WriteAllText($record.path,($record.manifest | ConvertTo-Json -Depth 12),[System.Text.UTF8Encoding]::new($false))
}

$removed=@();$blocked=@();$remaining=@();$stop=$false
foreach ($target in $cacheTargets) {
    if ($stop) { $remaining += $target.relative_path; continue }
    try {
        Remove-Item -LiteralPath $target.path -Recurse -Force
        if (Test-Path -LiteralPath $target.path) { throw 'Cache directory still exists after removal.' }
        $removed += $target | Select-Object relative_path,files,bytes
    } catch {
        $left=@(Get-ChildItem -LiteralPath $target.path -Force -Recurse -File -ErrorAction SilentlyContinue)
        $leftBytes=[long](($left | Measure-Object -Property Length -Sum).Sum)
        $removed += [pscustomobject]@{ relative_path=$target.relative_path; files=$target.files-$left.Count; bytes=$target.bytes-$leftBytes; partial=$true }
        $blocked += [pscustomobject]@{ relative_path=$target.relative_path; error=$_.Exception.Message; remaining_bytes=$leftBytes }
        $remaining += $target.relative_path;$stop=$true
    }
}
$report=[pscustomobject]@{
    status=$(if ($blocked.Count) { 'partial-blocked' } else { 'completed' })
    model_and_height_qa_complete=$true
    bytes=[long](($removed | Measure-Object -Property bytes -Sum).Sum)
    removed=$removed; blocked=$blocked; remaining_paths=$remaining
    raw_entries_marked_reextractable=$true
    retained='Final models; selected supplementary highest geometry; base light geometry; 1m terrain; preview-light images; audits; validation; previous-valid-delivery backups'
    excluded='No map-basemaps/raw or tmp/b1 diagnostic cache; no previous map/vehicle artifacts'
}
$json=$report | ConvertTo-Json -Depth 8
[System.IO.File]::WriteAllText($cacheReportPath,$json,[System.Text.UTF8Encoding]::new($false))
$json
