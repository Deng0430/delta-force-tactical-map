param([string]$CondaExe = 'conda', [string]$Name = 'map-tool', [string]$Prefix)
$ErrorActionPreference = 'Stop'
$workspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$info = & $CondaExe info --json | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'Unable to read Conda installation metadata' }
$reportedConda = Join-Path $info.root_prefix $(if ($IsWindows) { 'Scripts\conda.exe' } else { 'bin/conda' })
if (-not (Test-Path -LiteralPath $reportedConda)) { throw 'Cannot locate the Conda executable reported by this installation' }
$resolvedConda = (Resolve-Path -LiteralPath $reportedConda).Path
if (-not $Prefix) {
  $candidatePrefixes = @($info.envs | Where-Object { [IO.Path]::GetFileName($_.TrimEnd([char[]]@('\','/'))) -eq $Name })
  if ($candidatePrefixes.Count -ne 1) { throw 'Expected one matching environment; specify -Prefix explicitly' }
  $Prefix = $candidatePrefixes[0]
}
$Prefix = [IO.Path]::GetFullPath($Prefix)
$base = [IO.Path]::GetFullPath($info.root_prefix)
if ($Prefix -eq $base) { throw 'Do not use base as the project environment' }
if (-not (Test-Path -LiteralPath (Join-Path $Prefix 'conda-meta\history'))) { throw 'Selected prefix is not a Conda environment' }
$runtimeFile = Join-Path $workspace 'tools\python\runtime.local.json'
if (Test-Path -LiteralPath $runtimeFile) {
  $old = Get-Content -LiteralPath $runtimeFile -Raw | ConvertFrom-Json
  if ([IO.Path]::GetFullPath($old.prefix) -ne $Prefix) { throw 'A different Python runtime is already selected; preserve it and change selection deliberately' }
}
$keys = @('DELTAFORCE_PYTHON_ENV','DELTAFORCE_CONDA_EXE','DELTAFORCE_CONDA_BASE_PREFIX')
$previous = @{}
foreach ($key in $keys) { $previous[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }
try {
  $env:DELTAFORCE_PYTHON_ENV = $Prefix
  $env:DELTAFORCE_CONDA_EXE = $resolvedConda
  $env:DELTAFORCE_CONDA_BASE_PREFIX = $base
  & node (Join-Path $workspace 'scripts\run-workspace-python.cjs') 'scripts/python/doctor_new_entry.py'
  if ($LASTEXITCODE -ne 0) { throw 'Selected Conda environment failed health checks; runtime configuration has not changed' }
  & node (Join-Path $workspace 'scripts\run-workspace-python.cjs') 'scripts/python/smoke_numeric_stack.py'
  if ($LASTEXITCODE -ne 0) { throw 'Selected Conda environment failed numeric/image checks; runtime configuration has not changed' }
  $config = @{kind='conda'; name=$Name; prefix=$Prefix; condaExe=$resolvedConda; basePrefix=$base}
  [IO.File]::WriteAllText($runtimeFile, ($config | ConvertTo-Json -Depth 3))
  Write-Output "Project tools now select Conda $Name at $Prefix. Other environments and the previous .venv were not modified."
} finally {
  foreach ($key in $keys) { [Environment]::SetEnvironmentVariable($key, $previous[$key], 'Process') }
}
