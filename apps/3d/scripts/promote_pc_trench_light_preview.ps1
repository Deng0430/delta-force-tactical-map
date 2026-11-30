param([switch]$Execute)

# Replace the two PC preview models only after independent staged validation.
# All paths are fixed and checked; old generated exports go to the recycle bin.
$ErrorActionPreference = 'Stop'
$lightRoot = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot)).TrimEnd('\')
$lightMap = Join-Path $lightRoot 'resources\pc-1.101.37119.18\maps\trench'
$lightExports = Join-Path $lightMap 'exports'
$lightStaging = Join-Path $lightMap 'exports-light-staging'
$lightReceiptPath = Join-Path $lightMap 'light-preview-replacement.json'
$lightUtf8 = [Text.UTF8Encoding]::new($false)
function Read-LightJson([string]$path) { [IO.File]::ReadAllText($path,[Text.Encoding]::UTF8) | ConvertFrom-Json }
function Save-LightJson([string]$path,$value) { [IO.File]::WriteAllText($path,($value | ConvertTo-Json -Depth 20),$lightUtf8) }
function Relative-LightPath([string]$path) { $path.Substring($lightRoot.Length+1).Replace('\','/') }
function Check-LightPath([string]$path,[string]$parent) {
    $full = [IO.Path]::GetFullPath($path)
    if ((Split-Path -Parent $full) -cne $parent -or -not $full.StartsWith($lightRoot+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected export path.' }
    $cursor = Get-Item -LiteralPath $parent -Force
    while ($cursor.FullName -cne $lightRoot) {
        if ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Reparse parent refused.' }
        $cursor = $cursor.Parent
        if ($null -eq $cursor) { throw 'Path validation escaped workspace.' }
    }
    if (Test-Path -LiteralPath $full) {
        $item = Get-Item -LiteralPath $full -Force
        if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Expected an ordinary export file.' }
    }
    return $full
}
if (Test-Path -LiteralPath $lightReceiptPath) {
    $previous = Read-LightJson $lightReceiptPath
    if ($previous.status -eq 'completed') { $previous | Select-Object status,profile,recycled_bytes,new_files | ConvertTo-Json -Depth 7; return }
    throw 'Incomplete replacement receipt; inspect before resuming.'
}
$lightNew = Read-LightJson (Join-Path $lightStaging 'textured-build-report.json')
$lightValidation = Read-LightJson (Join-Path $lightStaging 'textured-validation-report.json')
$lightOld = Read-LightJson (Join-Path $lightExports 'textured-build-report.json')
$lightOldValidation = Read-LightJson (Join-Path $lightExports 'textured-validation-report.json')
$lightProfile = $lightNew.texture_preview_profile
if (-not ($lightProfile.id -eq 'lightweight-128-256-v1' -and $lightProfile.albedo_max_pixels -eq 256 -and
          $lightProfile.normal_max_pixels -eq 128 -and $lightProfile.terrain_inner_pixels -eq 256 -and
          -not $lightProfile.geometry_decimation)) { throw 'Replacement does not match requested lightweight profile.' }
if (-not ($lightValidation.blend_reopened -and $lightValidation.glb_reimported -and $lightValidation.textures_restored -and
          $lightValidation.no_external_file_dependencies -and $lightValidation.original_material_slots_verified -and
          $lightValidation.source_component_material_overrides_verified -and $lightValidation.source_geometry_byte_values_verified -and
          $lightValidation.terrain_sample_coverage_verified -and $lightValidation.packed_source_image_hashes_checked -gt 100)) {
    throw 'Staged lightweight preview has not passed required validation.'
}
foreach ($field in @('recovered_unique_meshes','source_instances','visible_source_instances','visible_mesh_objects','mesh_triangles_instanced','terrain_triangles')) {
    if ($lightNew.$field -ne $lightOld.$field) { throw ('Geometry count changed: '+$field) }
}
$lightModels = @('trench-pc-textured.blend','trench-pc-textured.glb')
foreach ($report in @($lightOld,$lightNew)) {
    if ($report.files.Count -ne 2) { throw 'Unexpected model manifest scope.' }
    foreach ($file in $report.files) {
        $name = [IO.Path]::GetFileName($file.relative_path)
        if ($name -cnotin $lightModels) { throw 'Unexpected model basename.' }
        $parent = if ($report -eq $lightNew) { $lightStaging } else { $lightExports }
        $full = Check-LightPath (Join-Path $lightRoot $file.relative_path) $parent
        $digest = (Get-FileHash -LiteralPath $full -Algorithm SHA256).Hash.ToLowerInvariant()
        $validation = if ($report -eq $lightNew) { $lightValidation } else { $lightOldValidation }
        if ($digest -ne $file.sha256 -or $validation.sha256.($file.relative_path) -ne $digest -or
            (Get-Item -LiteralPath $full).Length -ne $file.bytes) { throw 'Export changed since validation; preserve manual edits.' }
    }
}
$lightBundle = @('trench-pc-textured.blend','trench-pc-textured.glb','textured-build-report.json','textured-validation-report.json',
                 'textured-export-log.txt','textured-import-validation-log.txt','textured-overview.png','textured-top.png','textured-detail.png')
$lightOldFiles = @()
foreach ($name in $lightBundle) {
    $oldPath = Check-LightPath (Join-Path $lightExports $name) $lightExports
    $newPath = Check-LightPath (Join-Path $lightStaging $name) $lightStaging
    if (-not (Test-Path -LiteralPath $oldPath -PathType Leaf) -or -not (Test-Path -LiteralPath $newPath -PathType Leaf)) { throw 'Missing export bundle member.' }
    $lightOldFiles += [pscustomobject]@{relative_path=(Relative-LightPath $oldPath);bytes=(Get-Item -LiteralPath $oldPath).Length;
        sha256=(Get-FileHash -LiteralPath $oldPath -Algorithm SHA256).Hash.ToLowerInvariant()}
}
if (-not $Execute) {
    [ordered]@{status='dry-run';profile=$lightProfile;old_files=$lightOldFiles;new_files=$lightNew.files;geometry_unchanged=$true} | ConvertTo-Json -Depth 8
    return
}
$lightReceipt = [ordered]@{status='in-progress';method='Windows recycle bin and checked file moves';profile=$lightProfile;
    previous_model_files=$lightOld.files;old_files=$lightOldFiles;recycled=@();installed=@();geometry_and_placements_unchanged=$true;source_data_untouched=$true}
Save-LightJson $lightReceiptPath $lightReceipt
Add-Type -AssemblyName Microsoft.VisualBasic
foreach ($item in $lightOldFiles) {
    $full = Check-LightPath (Join-Path $lightRoot $item.relative_path) $lightExports
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($full,[Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,[Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin,[Microsoft.VisualBasic.FileIO.UICancelOption]::ThrowException)
    if (Test-Path -LiteralPath $full) { throw 'Previous export could not be recycled.' }
    $lightReceipt.recycled += $item
    Save-LightJson $lightReceiptPath $lightReceipt
}
foreach ($name in $lightBundle) {
    $source = Check-LightPath (Join-Path $lightStaging $name) $lightStaging
    $destination = Check-LightPath (Join-Path $lightExports $name) $lightExports
    if (Test-Path -LiteralPath $destination) { throw 'Refuse overwriting an unexpected destination.' }
    Move-Item -LiteralPath $source -Destination $destination
    $lightReceipt.installed += (Relative-LightPath $destination)
    Save-LightJson $lightReceiptPath $lightReceipt
}
$lightHashes = [ordered]@{}
foreach ($file in $lightNew.files) {
    $name = [IO.Path]::GetFileName($file.relative_path)
    $full = Join-Path $lightExports $name
    if ((Get-FileHash -LiteralPath $full -Algorithm SHA256).Hash.ToLowerInvariant() -ne $file.sha256) { throw 'Moved model hash changed.' }
    $file.relative_path = Relative-LightPath $full
    $lightHashes[$file.relative_path] = $file.sha256
}
$lightValidation.sha256 = $lightHashes
Save-LightJson (Join-Path $lightExports 'textured-build-report.json') $lightNew
Save-LightJson (Join-Path $lightExports 'textured-validation-report.json') $lightValidation
$lightRegistry = [ordered]@{source_platform='PC';map=$lightNew.map;files=$lightNew.files;
    catalog_files=@((Relative-LightPath (Join-Path $lightExports 'trench-pc-textured.blend')));
    validation_report=(Relative-LightPath (Join-Path $lightExports 'textured-validation-report.json'))}
Save-LightJson (Join-Path $lightRoot 'resources\pc-models-20261111.json') $lightRegistry
$lightReceipt.new_files = $lightNew.files
$lightReceipt.recycled_bytes = [long]($lightOldFiles | Measure-Object bytes -Sum).Sum
$lightReceipt.status = 'completed'
Save-LightJson $lightReceiptPath $lightReceipt
[pscustomobject]$lightReceipt | Select-Object status,profile,recycled_bytes,new_files | ConvertTo-Json -Depth 8
