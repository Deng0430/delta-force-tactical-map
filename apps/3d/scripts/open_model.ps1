# ASCII-only executable code. All localized text is read as UTF-8 JSON data.
$ErrorActionPreference = 'Stop'
$launcherMode = if ($args.Count -gt 0) { [string]$args[0] } else { '' }
$launcherSelection = if ($args.Count -gt 1) { [string]$args[1] } else { '' }
$launcherCheckOnly = $launcherMode -eq '--check'
$launcherCatalog = $null

try {
    try {
        [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
        [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
    } catch {
        # A detached --check process may have redirected streams, not a console.
    }
    $launcherRoot = Split-Path -Parent $PSScriptRoot
    $launcherCatalogPath = Join-Path $launcherRoot 'launchers\models.json'
    $launcherCatalog = [System.IO.File]::ReadAllText($launcherCatalogPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json

    if ($launcherMode -notin @('', '--menu', '--check', '--open')) {
        throw 'Unsupported launcher argument.'
    }
    if ($launcherMode -eq '' -or $launcherMode -eq '--menu') {
        Write-Host ''
        foreach ($launcherEntry in $launcherCatalog.models) {
            Write-Host ('  {0}. {1}' -f $launcherEntry.id, $launcherEntry.label)
        }
        Write-Host ''
        if ($launcherMode -eq '--menu') {
            Write-Output 'MAP_MENU_CHECK_OK'
            exit 0
        }
        $launcherSelection = (Read-Host $launcherCatalog.prompt).Trim()
    }

    $launcherMatches = @($launcherCatalog.models | Where-Object { $_.id -ceq $launcherSelection })
    if ($launcherMatches.Count -ne 1) {
        throw $launcherCatalog.invalidSelection
    }
    $launcherScene = [System.IO.Path]::GetFullPath((Join-Path $launcherRoot $launcherMatches[0].file))
    $launcherBlender = [string]$launcherCatalog.blender
    if (-not (Test-Path -LiteralPath $launcherScene -PathType Leaf)) {
        throw ($launcherCatalog.missingScene + $launcherScene)
    }
    if (-not (Test-Path -LiteralPath $launcherBlender -PathType Leaf)) {
        throw ($launcherCatalog.missingBlender + $launcherBlender)
    }
    if ($launcherCheckOnly) {
        Write-Output 'MAP_LAUNCHER_CHECK_OK'
        exit 0
    }
    Start-Process -FilePath $launcherBlender -ArgumentList ('"' + $launcherScene + '"') -WorkingDirectory $launcherRoot
    exit 0
} catch {
    Write-Host ('Error: ' + $_.Exception.Message) -ForegroundColor Red
    if (-not $launcherCheckOnly -and $launcherMode -ne '--menu') {
        $launcherPauseText = if ($null -ne $launcherCatalog) { $launcherCatalog.pausePrompt } else { 'Press Enter to close' }
        [void](Read-Host $launcherPauseText)
    }
    exit 1
}
