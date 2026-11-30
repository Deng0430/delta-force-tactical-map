param([switch]$Execute)

# Explicit, recoverable cleanup for the user's 2026-11-10 request.
# No source textures, geometry, plaintext packages or original backup are targets.
$ErrorActionPreference = 'Stop'
$taskRoot = (Resolve-Path -LiteralPath (Split-Path -Parent $PSScriptRoot)).ProviderPath.TrimEnd('\')
$receiptPath = Join-Path $taskRoot 'resources\cleanup-20261110.json'
$utf8 = [Text.UTF8Encoding]::new($false)
function Read-Json([string]$Path) {
    return ([IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8) | ConvertFrom-Json)
}
if (Test-Path -LiteralPath $receiptPath) {
    $existing = Read-Json $receiptPath
    if ($existing.status -eq 'completed') {
        $existing | Select-Object status,recycled_files,recycled_images,recycled_bytes | ConvertTo-Json
        return
    }
    throw 'An incomplete cleanup receipt exists. Inspect it before resuming.'
}

$retainedModels = @(
    'resources\exports-cracked-source-materials\cracked-rock-texture-preview.blend',
    'resources\exports-cracked-source-materials\cracked-rock-texture-preview.glb',
    'resources\maps\derail\exports-detailed\derail-detailed-inferred-preview.blend',
    'resources\maps\derail\exports-detailed\derail-detailed-inferred-preview.glb',
    'resources\maps\fault\exports\fault-resource-white.blend',
    'resources\maps\fault\exports\fault-resource-white.glb',
    'resources\maps\colosseum\exports\colosseum-resource-white.blend',
    'resources\maps\colosseum\exports\colosseum-resource-white.glb'
)
$protectedRoots = @(
    '.venv','resources\backup-20261109111225','resources\cracked-source-data',
    'resources\exports-cracked-detailed-v2\geometry',
    'resources\exports-cracked-source-materials\textures',
    'resources\exports-cracked-source-materials\ground',
    'resources\exports-cracked-source-materials\rocks',
    'resources\cracked-material-work\textures','resources\cracked-rock-material-work\textures',
    'resources\cracked-ground-work\textures','resources\maps\derail\plain-main',
    'resources\maps\derail\plain-optional','resources\maps\derail\source-data',
    'resources\maps\derail\detail-data','resources\maps\derail\ground-data',
    'resources\maps\derail\material-data\textures','resources\maps\derail\material-data\textures-hd',
    'resources\maps\derail\material-data\atlas-tiles','resources\maps\derail\material-data\packed-data',
    'resources\maps\fault\plain-main','resources\maps\fault\source-data',
    'resources\maps\colosseum\plain-main','resources\maps\colosseum\source-data'
)
$protected = @(@($protectedRoots + $retainedModels) | ForEach-Object { Join-Path $taskRoot $_ })
function Resolve-CheckedTarget([string]$Path) {
    $full = [IO.Path]::GetFullPath($Path)
    if (-not $full.StartsWith($taskRoot+'\', [StringComparison]::OrdinalIgnoreCase)) {
        throw "Target is not strictly inside workspace: $full"
    }
    foreach ($p in $protected) {
        if ($full -eq $p -or $full.StartsWith($p+'\', [StringComparison]::OrdinalIgnoreCase) -or
            $p.StartsWith($full+'\', [StringComparison]::OrdinalIgnoreCase)) {
            throw "Protected resource overlap: $full"
        }
    }
    # Check each parent as well as the target, rejecting junction escapes.
    $cursor = $full
    while ($cursor -ne $taskRoot) {
        if (Test-Path -LiteralPath $cursor) {
            $item = Get-Item -LiteralPath $cursor -Force
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Reparse point: $cursor" }
        }
        $cursor = Split-Path -Parent $cursor
    }
    if (Test-Path -LiteralPath $full) {
        if ((Resolve-Path -LiteralPath $full).ProviderPath -ne $full) { throw "Resolved target mismatch: $full" }
        $item = Get-Item -LiteralPath $full -Force
        if ($item.PSIsContainer -and @(Get-ChildItem -LiteralPath $full -Recurse -Force |
                Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }).Count) {
            throw "Nested reparse point: $full"
        }
    }
    return $full
}

$candidates = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::OrdinalIgnoreCase)
function Add-Candidate([string]$Relative, [string]$Category) {
    $full = Resolve-CheckedTarget (Join-Path $taskRoot $Relative)
    if (Test-Path -LiteralPath $full) { $candidates[$full] = $Category }
}
foreach ($relative in @(
    'resources\exports-cracked-detailed-v2\cracked-complete-buildings-v2.blend',
    'resources\exports-cracked-detailed-v2\cracked-complete-buildings-v2.glb',
    'resources\exports-cracked-source-materials\cracked-source-body-materials.blend',
    'resources\exports-cracked-source-materials\cracked-source-body-materials.glb',
    'resources\exports-cracked-source-materials\cracked-source-ground-materials.blend',
    'resources\exports-cracked-source-materials\cracked-source-ground-materials.glb',
    'resources\exports-cracked-source-materials\cracked-source-fine-rocks.blend',
    'resources\exports-cracked-source-materials\cracked-source-fine-rocks.glb',
    'resources\maps\derail\exports\derail-resource-white.blend',
    'resources\maps\derail\exports\derail-resource-white.glb',
    'resources\maps\derail\exports-detailed\derail-detailed-white.blend',
    'resources\maps\derail\exports-detailed\derail-detailed-white.glb',
    'resources\maps\derail\exports-detailed\derail-detailed-textured.blend',
    'resources\maps\derail\exports-detailed\derail-detailed-textured.glb'
)) { Add-Candidate $relative 'retired-model' }
foreach ($directory in @(
    'resources\exports-cracked-detailed-v2','resources\exports-cracked-source-materials',
    'resources\maps\derail\exports','resources\maps\derail\exports-detailed',
    'resources\maps\fault\exports','resources\maps\colosseum\exports'
)) {
    # Only direct render outputs. Never recurse into texture/ground subfolders.
    foreach ($file in Get-ChildItem -LiteralPath (Join-Path $taskRoot $directory) -File) {
        $relative = $file.FullName.Substring($taskRoot.Length+1)
        if ($file.Extension -in '.png','.jpg','.jpeg','.webp') { Add-Candidate $relative 'render-preview' }
        if ($file.Extension -match '^\.blend\d+$') { Add-Candidate $relative 'automatic-model-backup' }
    }
}
foreach ($relative in @(
    'resources\cracked-rock-material-work\rock-texture-candidates.png',
    'resources\cracked-ground-work\ground-layer-contact-sheet.png',
    'resources\cracked-ground-work\source-far-material-ids.png',
    'resources\maps\derail\material-data\optional-probe-001.png',
    'resources\maps\derail\material-data\rock-preview\colour-candidates-01.png',
    'resources\maps\derail\material-data\rock-preview\colour-candidates-02.png',
    'resources\maps\derail\material-data\rock-preview\colour-candidates-03.png'
)) { Add-Candidate $relative 'diagnostic-contact-sheet' }
foreach ($file in Get-ChildItem -LiteralPath (Join-Path $taskRoot 'resources\maps') -Recurse -File -Filter '*.log') {
    Add-Candidate $file.FullName.Substring($taskRoot.Length+1) 'build-log'
}
Add-Candidate 'resources\workspace-migration\cracked-reopened-validation.log' 'build-log'
Add-Candidate 'scripts\__pycache__' 'python-cache'
Add-Candidate 'resources\cleanup-unused-support-20261109.ps1' 'superseded-cleanup-script'

# Discover obsolete entries by their model target, not by localized CMD names.
$catalog = Read-Json (Join-Path $taskRoot 'launchers\models.json')
$keepFull = @($retainedModels | ForEach-Object { [IO.Path]::GetFullPath((Join-Path $taskRoot $_)) })
$retiredIds = @($catalog.models | Where-Object {
    [IO.Path]::GetFullPath((Join-Path $taskRoot $_.file)) -notin $keepFull
} | ForEach-Object { $_.id })
foreach ($file in Get-ChildItem -LiteralPath (Join-Path $taskRoot 'launchers') -File -Filter '*.cmd') {
    $text = [IO.File]::ReadAllText($file.FullName)
    if ($text -match '--open\s+(\d+)') {
        if ($Matches[1] -in $retiredIds) { Add-Candidate $file.FullName.Substring($taskRoot.Length+1) 'retired-launcher' }
    }
}
$targets = @($candidates.Keys | Sort-Object | ForEach-Object {
    $item = Get-Item -LiteralPath $_ -Force
    $files = if ($item.PSIsContainer) { @(Get-ChildItem -LiteralPath $_ -File -Recurse -Force) } else { @($item) }
    [pscustomobject]@{
        relative_path=$_.Substring($taskRoot.Length+1);category=$candidates[$_];directory=$item.PSIsContainer
        files=$files.Count;bytes=[long]($files | Measure-Object Length -Sum).Sum
        images=@($files | Where-Object { $_.Extension -in '.png','.jpg','.jpeg','.webp' }).Count
    }
})
$retained = @($retainedModels | ForEach-Object {
    $full = Join-Path $taskRoot $_
    [pscustomobject]@{relative_path=$_;bytes=(Get-Item -LiteralPath $full).Length;sha256=(Get-FileHash -LiteralPath $full -Algorithm SHA256).Hash.ToLowerInvariant()}
})
$summary = [ordered]@{
    targets=$targets.Count;files=($targets | Measure-Object files -Sum).Sum
    images=($targets | Measure-Object images -Sum).Sum
    bytes=($targets | Measure-Object bytes -Sum).Sum
    categories=@($targets | Group-Object category | Select-Object Name,Count)
}
if (-not $Execute) {
    [ordered]@{status='dry-run';summary=$summary;targets=$targets;retained_files=$retained} | ConvertTo-Json -Depth 7
    return
}
foreach ($key in 'ember','derail') {
    $validation = Read-Json (Join-Path $taskRoot "resources\retained-validation\$key.json")
    if (-not ($validation.blend_reopened -and $validation.glb_reimported -and $validation.no_external_file_dependencies)) {
        throw "Retained model portability check incomplete: $key"
    }
    foreach ($property in $validation.sha256.PSObject.Properties) {
        if ((Get-FileHash -LiteralPath (Join-Path $taskRoot $property.Name) -Algorithm SHA256).Hash.ToLowerInvariant() -ne $property.Value) {
            throw "Model changed since validation: $($property.Name)"
        }
    }
}
$receipt = [ordered]@{
    status='in-progress';date='2026-11-10';method='Windows recycle bin; no permanent deletion'
    summary=$summary;retained_files=$retained;planned_targets=$targets;recycled_targets=@()
    source_data_and_original_backup_untouched=$true
}
function Save-Receipt { [IO.File]::WriteAllText($receiptPath, ($receipt | ConvertTo-Json -Depth 8), $utf8) }
Save-Receipt
Add-Type -AssemblyName Microsoft.VisualBasic
foreach ($target in $targets) {
    $full = Resolve-CheckedTarget (Join-Path $taskRoot $target.relative_path)
    if ($target.directory) {
        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($full,[Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,[Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin,[Microsoft.VisualBasic.FileIO.UICancelOption]::ThrowException)
    } else {
        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($full,[Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,[Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin,[Microsoft.VisualBasic.FileIO.UICancelOption]::ThrowException)
    }
    if (Test-Path -LiteralPath $full) { throw "Not recycled: $full" }
    $receipt.recycled_targets += $target
    Save-Receipt
}
foreach ($item in $retained) {
    if ((Get-FileHash -LiteralPath (Join-Path $taskRoot $item.relative_path) -Algorithm SHA256).Hash.ToLowerInvariant() -ne $item.sha256) {
        throw "Retained file changed: $($item.relative_path)"
    }
}
$receipt.status='completed'
$receipt.recycled_files=($receipt.recycled_targets | Measure-Object files -Sum).Sum
$receipt.recycled_images=($receipt.recycled_targets | Measure-Object images -Sum).Sum
$receipt.recycled_bytes=($receipt.recycled_targets | Measure-Object bytes -Sum).Sum
$receipt.retained_model_hashes_unchanged=$true
Save-Receipt
[pscustomobject]$receipt | Select-Object status,recycled_files,recycled_images,recycled_bytes,retained_model_hashes_unchanged | ConvertTo-Json
