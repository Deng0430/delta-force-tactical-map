param([switch]$Execute)
$ErrorActionPreference='Stop'
$taskRoot=(Resolve-Path -LiteralPath (Split-Path -Parent $PSScriptRoot)).ProviderPath.TrimEnd('\')
$utf8=[Text.UTF8Encoding]::new($false)
$registry=[IO.File]::ReadAllText((Join-Path $taskRoot 'resources\additional-models-20261110.json'),[Text.Encoding]::UTF8) | ConvertFrom-Json
$receiptPath=Join-Path $taskRoot 'resources\additional-preview-cleanup-20261110.json'
if (Test-Path -LiteralPath $receiptPath) { throw 'A cleanup receipt already exists; inspect it instead of replacing it.' }
$relatives=@($registry.superseded_launchers)+@($registry.temporary_directories)+@('scripts/__pycache__')
$protected=@($registry.files | ForEach-Object { [IO.Path]::GetFullPath((Join-Path $taskRoot $_.relative_path)) })
function Checked-Target([string]$Relative) {
    $full=[IO.Path]::GetFullPath((Join-Path $taskRoot $Relative))
    if (-not $full.StartsWith($taskRoot+'\',[StringComparison]::OrdinalIgnoreCase)) { throw "Outside workspace: $full" }
    foreach ($path in $protected) {
        if ($path -eq $full -or $path.StartsWith($full+'\',[StringComparison]::OrdinalIgnoreCase)) { throw "Protected model: $path" }
    }
    $cursor=$full
    while ($cursor -ne $taskRoot) {
        if (Test-Path -LiteralPath $cursor) {
            if ((Get-Item -LiteralPath $cursor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Reparse point: $cursor" }
        }
        $cursor=Split-Path -Parent $cursor
    }
    if (Test-Path -LiteralPath $full) {
        if ((Resolve-Path -LiteralPath $full).ProviderPath -ne $full) { throw 'Resolved target mismatch' }
        if ((Get-Item -LiteralPath $full).PSIsContainer -and @(Get-ChildItem -LiteralPath $full -Recurse -Force |
              Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }).Count) { throw 'Nested reparse point' }
    }
    return $full
}
# A source PNG referenced by a saved model must never be treated as a contact sheet.
$temporaryRoots=@($registry.temporary_directories | ForEach-Object { Checked-Target $_ })
foreach ($key in 'fault','colosseum') {
    $mappingPath=Join-Path $taskRoot "resources\maps\$key\exports-detailed\inferred-packed-image-sources.json"
    $mapping=[IO.File]::ReadAllText($mappingPath,[Text.Encoding]::UTF8) | ConvertFrom-Json
    foreach ($image in $mapping.images) {
        $source=[IO.Path]::GetFullPath($image.source)
        foreach ($temporary in $temporaryRoots) {
            if ($source.StartsWith($temporary+'\',[StringComparison]::OrdinalIgnoreCase)) { throw "Model still uses inspection data: $source" }
        }
    }
}
$targets=@(foreach ($relative in $relatives) {
    $full=Checked-Target $relative
    if (-not (Test-Path -LiteralPath $full)) { continue }
    $item=Get-Item -LiteralPath $full -Force
    $files=if ($item.PSIsContainer) { @(Get-ChildItem -LiteralPath $full -File -Recurse -Force) } else { @($item) }
    [pscustomobject]@{relative_path=$relative;directory=$item.PSIsContainer;files=$files.Count;bytes=($files | Measure-Object Length -Sum).Sum}
})
if (-not $Execute) { $targets | ConvertTo-Json -Depth 4; return }
foreach ($entry in $registry.files) {
    if ((Get-FileHash -LiteralPath (Join-Path $taskRoot $entry.relative_path) -Algorithm SHA256).Hash.ToLowerInvariant() -ne $entry.sha256) { throw 'Model hash differs from registry' }
}
Add-Type -AssemblyName Microsoft.VisualBasic
$receipt=[ordered]@{date='2026-11-10';method='Windows recycle bin';status='in-progress';recycled=@()}
function Save-Receipt { [IO.File]::WriteAllText($receiptPath,($receipt | ConvertTo-Json -Depth 5),$utf8) }
Save-Receipt
foreach ($target in $targets) {
    $full=Checked-Target $target.relative_path
    if ($target.directory) {
        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($full,[Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,[Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin,[Microsoft.VisualBasic.FileIO.UICancelOption]::ThrowException)
    } else {
        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($full,[Microsoft.VisualBasic.FileIO.UIOption]::OnlyErrorDialogs,[Microsoft.VisualBasic.FileIO.RecycleOption]::SendToRecycleBin,[Microsoft.VisualBasic.FileIO.UICancelOption]::ThrowException)
    }
    if (Test-Path -LiteralPath $full) { throw "Not recycled: $full" }
    $receipt.recycled+=$target;Save-Receipt
}
$receipt.status='completed';Save-Receipt
[pscustomobject]$receipt | ConvertTo-Json -Depth 5
