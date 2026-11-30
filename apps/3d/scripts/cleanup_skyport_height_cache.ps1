param([switch]$Apply,[switch]$QaComplete)
$ErrorActionPreference='Stop'
$workspace=[System.IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$root=[System.IO.Path]::GetFullPath((Join-Path $workspace 'resources\pc-1.101.37119.18\maps\skyline'))
if ($Apply -and -not $QaComplete) { throw 'Independent height and source QA must be complete.' }
function Hash([string]$path) { return (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash }
function Json([string]$path) { return Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json }
$protected=@{}
foreach ($name in @('height-source-data\mesh-manifest.json','height-source-data\assembly-manifest.json','height-source-data\terrain-heightfield.npz',
    'blueprint-supplement\source-data\mesh-manifest.json','blueprint-supplement\source-data\assembly-manifest.json',
    'blueprint-supplement\source-data\mesh-manifest-highest-source.json','blueprint-supplement\source-data\assembly-manifest-highest-source.json',
    'exports\skyline-pc-textured.blend','exports\skyline-pc-textured.glb')) {
    $protected[$name]=Hash (Join-Path $root $name)
}
$targets=@();$manifests=@()
foreach ($scope in @('height-source-data','blueprint-supplement')) {
    $scopeRoot=Join-Path $root $scope
    $manifestPath=Join-Path $scopeRoot 'extraction-manifest.json'
    $manifest=Json $manifestPath;$known=@{}
    foreach ($property in $manifest.PSObject.Properties) {
        if ($property.Value.file.StartsWith('raw/')) { $known[$property.Value.file.Replace('/','\')]=$property.Value }
    }
    $manifests += [pscustomobject]@{ path=$manifestPath; value=$manifest; before_sha256=Hash $manifestPath }
    $targets += [pscustomobject]@{ relative_path=$scope+'\raw'; scopeRoot=$scopeRoot; known=$known }
}
$knownMeshes=@{}
foreach ($entry in (Json (Join-Path $root 'height-source-data\highest-source-recovery-report.json')).geometry_files) {
    $knownMeshes[$entry.geometry.Replace('/','\')]=$entry
}
$targets += [pscustomobject]@{ relative_path='height-source-data\meshes'; scopeRoot=(Join-Path $root 'height-source-data'); known=$knownMeshes }

# Preflight every exact target and every file before changing a manifest or
# deleting anything. No metric-audit/raw, light geometry or evidence is targeted.
foreach ($target in $targets) {
    $path=[System.IO.Path]::GetFullPath((Join-Path $root $target.relative_path))
    if (-not $path.StartsWith($root+'\',[System.StringComparison]::OrdinalIgnoreCase)) { throw 'Target escaped Skyline root.' }
    $walk=$root
    foreach ($part in @('')+$target.relative_path.Split('\')) {
        if ($part) { $walk=Join-Path $walk $part }
        if ((Get-Item -LiteralPath $walk -Force).Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'Reparse point in cache path.' }
    }
    if ((Resolve-Path -LiteralPath $path).Path -ne $path) { throw 'Unexpected cache resolution.' }
    $items=@(Get-ChildItem -LiteralPath $path -Recurse -Force)
    if (@($items | Where-Object { $_.Attributes -band [System.IO.FileAttributes]::ReparsePoint }).Count) { throw 'Reparse point inside cache.' }
    $files=@($items | Where-Object { -not $_.PSIsContainer })
    foreach ($file in $files) {
        $relative=$file.FullName.Substring($target.scopeRoot.Length+1)
        if (-not $target.known.ContainsKey($relative)) { throw ('Unknown file: '+$file.FullName) }
        $entry=$target.known[$relative]
        if ($file.Length -ne $entry.bytes -or (Hash $file.FullName) -ne $entry.sha256) { throw ('Cache hash/size changed: '+$file.FullName) }
    }
    $target | Add-Member -NotePropertyName path -NotePropertyValue $path
    $target | Add-Member -NotePropertyName files -NotePropertyValue $files.Count
    $target | Add-Member -NotePropertyName bytes -NotePropertyValue ([long](($files | Measure-Object Length -Sum).Sum))
}
$total=[long](($targets | Measure-Object bytes -Sum).Sum)
Write-Host ('SKYPORT_CACHE_PREFLIGHT_PASS '+$total+' bytes, three exact targets')
if (-not $Apply) { $targets | Select-Object relative_path,files,bytes | ConvertTo-Json;exit 0 }
foreach ($record in $manifests) {
    foreach ($property in $record.value.PSObject.Properties) {
        if ($property.Value.file.StartsWith('raw/')) { $property.Value | Add-Member -NotePropertyName reextractable_after_validated_cache_cleanup -NotePropertyValue $true -Force }
    }
    [System.IO.File]::WriteAllText($record.path,($record.value | ConvertTo-Json -Depth 12),[System.Text.UTF8Encoding]::new($false))
}
$removed=@();$remaining=@();$blocked=@();$stop=$false
foreach ($target in $targets) {
    if ($stop) { $remaining += $target.relative_path;continue }
    try {
        Remove-Item -LiteralPath $target.path -Recurse -Force
        if (Test-Path -LiteralPath $target.path) { throw 'Target remains after removal.' }
        $removed += $target | Select-Object relative_path,files,bytes
    } catch {
        $left=@(Get-ChildItem -LiteralPath $target.path -Recurse -Force -File -ErrorAction SilentlyContinue)
        $leftBytes=[long](($left | Measure-Object Length -Sum).Sum)
        $removed += [pscustomobject]@{ relative_path=$target.relative_path;files=$target.files-$left.Count;bytes=$target.bytes-$leftBytes;partial=$true }
        $blocked += [pscustomobject]@{ relative_path=$target.relative_path;error=$_.Exception.Message;remaining_bytes=$leftBytes }
        $remaining += $target.relative_path;$stop=$true
    }
}
foreach ($name in $protected.Keys) { if ((Hash (Join-Path $root $name)) -ne $protected[$name]) { throw ('Protected file changed: '+$name) } }
$report=[pscustomobject]@{ status=$(if ($blocked.Count) { 'partial-blocked' } else { 'completed' });bytes=[long](($removed | Measure-Object bytes -Sum).Sum)
    removed=$removed;blocked=$blocked;remaining_paths=$remaining;protected_sha256=$protected
    extraction_manifests=@($manifests | ForEach-Object { [pscustomobject]@{ path=$_.path;before_sha256=$_.before_sha256;after_sha256=Hash $_.path;raw_reextractable=$true } })
    intentionally_retained='metric-audit/raw; all source manifests/metadata/audits/recovery hashes/1m terrain; supplementary highest NPZ; old light geometry/textures/models; final skyport height pack'
    reextract='python -B -X utf8 scripts/restore_skyline_highest_height_source.py; python -B -X utf8 scripts/recover_pc_blueprint_structures.py --map skyport --stage all --max-new-raw-mb 768'
}
$json=$report | ConvertTo-Json -Depth 8
[System.IO.File]::WriteAllText((Join-Path $root 'height-cache-cleanup-20261112.json'),$json,[System.Text.UTF8Encoding]::new($false))
$json
