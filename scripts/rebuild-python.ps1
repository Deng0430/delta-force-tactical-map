param([string]$Python = 'python', [switch]$Offline, [string]$JournalId = ('python-rebuild-' + [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss')))
$ErrorActionPreference = 'Stop'
$workspaceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$environmentPath = [IO.Path]::GetFullPath((Join-Path $workspaceRoot 'apps\3d\.venv'))
if (-not $environmentPath.StartsWith($workspaceRoot.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Environment target outside workspace' }
$sharedRoot = if ($env:DELTAFORCE_RESOURCES_DIR) { [IO.Path]::GetFullPath($env:DELTAFORCE_RESOURCES_DIR) } else { [IO.Path]::GetFullPath((Join-Path $workspaceRoot '..\delta-force-resources')) }
if ($JournalId -notmatch '^[a-zA-Z0-9_-]+$') { throw 'Invalid journal name' }
$journal = Join-Path $sharedRoot ('manifests\' + $JournalId)
$backup = Join-Path $journal 'venv-before-new-entry'
$wheels = Join-Path $sharedRoot 'tools\python-wheels\cp313-workspace'
New-Item -ItemType Directory -Path $journal -Force | Out-Null
& $Python -c "import sys; assert sys.version_info[:2] == (3, 13), 'Use CPython 3.13 for the recorded wheel set'"
if ($LASTEXITCODE -ne 0) { throw 'Base Python version check failed' }
if (Test-Path -LiteralPath $environmentPath) {
  if ((Get-Item -LiteralPath $environmentPath).LinkType) { throw 'Refusing to move a linked environment' }
  if (Test-Path -LiteralPath $backup) { throw 'Previous environment backup exists; choose a new journal before another rebuild' }
  Move-Item -LiteralPath $environmentPath -Destination $backup
}
$env:PYTHONUTF8 = '1'
$env:PYTHONNOUSERSITE = '1'
$env:PYTHONPATH = ''
& $Python -m venv $environmentPath
if ($LASTEXITCODE -ne 0) { throw 'Environment creation failed; original remains in the journal backup' }
$newPython = Join-Path $environmentPath 'Scripts\python.exe'
$requirements = Join-Path $workspaceRoot 'tools\python\requirements-extraction.lock.txt'
if ($Offline) {
  & $newPython -m pip install --no-index --find-links $wheels -r $requirements
} else {
  & $newPython -m pip install --index-url https://pypi.org/simple --only-binary=:all: -r $requirements
}
if ($LASTEXITCODE -ne 0) { throw 'Dependency installation incomplete; backup and requirements retained' }
& $newPython -m pip check
if ($LASTEXITCODE -ne 0) { throw 'Python dependency check failed' }
& $newPython -c "import json,sys,site; from pathlib import Path; print(json.dumps({'prefix':sys.prefix,'base':sys.base_prefix,'userSite':site.ENABLE_USER_SITE})); assert sys.prefix != sys.base_prefix; assert 'include-system-site-packages = false' in (Path(sys.prefix)/'pyvenv.cfg').read_text()"
if ($LASTEXITCODE -ne 0) { throw 'Python isolation check failed' }
Write-Output "New isolated tooling environment: $environmentPath"
