param([switch]$Execute)

# Retire only the PC white preview after the requested textured replacement
# has passed reopen and self-contained GLB validation. Never delete sources.
$ErrorActionPreference = 'Stop'
$trenchRoot = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot)).TrimEnd('\')
$trenchMapRoot = Join-Path $trenchRoot 'resources\pc-1.101.37119.18\maps\trench'
$trenchExportRoot = Join-Path $trenchMapRoot 'exports'
$trenchReceiptPath = Join-Path $trenchMapRoot 'white-retirement.json'
$trenchUtf8 = [Text.UTF8Encoding]::new($false)
function Read-TrenchJson([string]$path) {
    [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8) | ConvertFrom-Json
}
if (Test-Path -LiteralPath $trenchReceiptPath) {
    $trenchPrevious = Read-TrenchJson $trenchReceiptPath
    if ($trenchPrevious.status -eq 'completed') { $trenchPrevious | ConvertTo-Json -Depth 7; return }
    throw 'Incomplete retirement receipt; inspect before resuming.'
}
$trenchValidation = Read-TrenchJson (Join-Path $trenchExportRoot 'textured-validation-report.json')
if (-not ($trenchValidation.blend_reopened -and $trenchValidation.glb_reimported -and
          $trenchValidation.textures_restored -and $trenchValidation.no_external_file_dependencies -and
          $trenchValidation.original_material_slots_verified -and $trenchValidation.source_component_material_overrides_verified)) {
    throw 'Textured replacement has not passed required validation.'
}
$trenchNew = Read-TrenchJson (Join-Path $trenchExportRoot 'textured-build-report.json')
foreach ($trenchFile in $trenchNew.files) {
    $trenchFull = [IO.Path]::GetFullPath((Join-Path $trenchRoot $trenchFile.relative_path))
    if ((Split-Path -Parent $trenchFull) -cne $trenchExportRoot) { throw 'Unexpected replacement path.' }
    if ((Get-FileHash -LiteralPath $trenchFull -Algorithm SHA256).Hash.ToLowerInvariant() -ne $trenchFile.sha256 -or
         $trenchValidation.sha256.($trenchFile.relative_path) -ne $trenchFile.sha256) { throw 'Replacement hash changed.' }
}
$trenchOld = Read-TrenchJson (Join-Path $trenchExportRoot 'build-report.json')
$trenchNames = @('trench-pc-white.blend','trench-pc-white.glb','overview.png','top.png','architecture-detail.png')
$trenchTargets = @()
foreach ($trenchName in $trenchNames) {
    $trenchPath = [IO.Path]::GetFullPath((Join-Path $trenchExportRoot $trenchName))
    if (-not $trenchPath.StartsWith($trenchRoot+'\',[StringComparison]::OrdinalIgnoreCase) -or
        (Split-Path -Parent $trenchPath) -cne $trenchExportRoot) { throw 'Retirement target escapes exact export directory.' }
    if (-not (Test-Path -LiteralPath $trenchPath -PathType Leaf)) { throw ('Missing retirement target: '+$trenchName) }
    $trenchItem = Get-Item -LiteralPath $trenchPath -Force
    if ($trenchItem.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Reparse target refused.' }
    $trenchCursor = $trenchItem.Directory
    while ($trenchCursor.FullName -cne $trenchRoot) {
        if ($trenchCursor.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Reparse parent refused.' }
        $trenchCursor = $trenchCursor.Parent
        if ($null -eq $trenchCursor) { throw 'Parent validation failed.' }
    }
    $trenchHash = (Get-FileHash -LiteralPath $trenchPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($trenchName -in @('trench-pc-white.blend','trench-pc-white.glb')) {
        $trenchBaseline = @($trenchOld.files | Where-Object { [IO.Path]::GetFileName($_.relative_path) -ceq $trenchName })
        if ($trenchBaseline.Count -ne 1 -or $trenchBaseline[0].sha256 -ne $trenchHash) { throw 'White model changed since baseline; preserve manual edits.' }
    }
    $trenchTargets += [pscustomobject]@{relative_path=$trenchPath.Substring($trenchRoot.Length+1);bytes=$trenchItem.Length;sha256=$trenchHash}
}
if (-not $Execute) { [ordered]@{status='dry-run';targets=$trenchTargets;replacement_files=$trenchNew.files} | ConvertTo-Json -Depth 7; return }
$trenchReceipt = [ordered]@{status='in-progress';method='Windows recycle bin';targets=$trenchTargets;recycled=@();replacement_files=$trenchNew.files;sources_untouched=$true}
function Save-TrenchReceipt { [IO.File]::WriteAllText($trenchReceiptPath,($trenchReceipt | ConvertTo-Json -Depth 7),$trenchUtf8) }
Save-TrenchReceipt
Add-Type -AssemblyName Microsoft.VisualBasic
foreach ($trenchTarget in $trenchTargets) {
    $trenchPath = Join-Path $trenchRoot $trenchTarget.relative_path
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($trenchPath,[Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,[Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin,[Microsoft.VisualBasic.FileIO.UICancelOption]::ThrowException)
    if (Test-Path -LiteralPath $trenchPath) { throw 'White preview was not recycled.' }
    $trenchReceipt.recycled += $trenchTarget
    Save-TrenchReceipt
}
$trenchReceipt.status='completed'
Save-TrenchReceipt
$trenchReceipt | ConvertTo-Json -Depth 7
