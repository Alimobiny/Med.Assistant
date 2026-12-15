# Pure-ASCII diagnostics + shortcut build (no bash quoting involved).
$ErrorActionPreference = 'Stop'
$ws = New-Object -ComObject WScript.Shell
$desktop = [Environment]::GetFolderPath('Desktop')
# The repo root is the parent of this script's own folder — never a hard-coded
# path, so the script works from any clone and carries no machine details.
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$electron = Join-Path $repo 'node_modules\electron\dist\electron.exe'

$faY = [char]0x06CC
$faK = [char]0x06A9
$name = -join @(
    [char]0x062F, [char]0x0633, [char]0x062A, $faY, [char]0x0627, [char]0x0631,
    ' ',
    [char]0x067E, [char]0x0632, [char]0x0634, $faK, $faY
)
Write-Output ('IN-MEMORY-NAME: ' + (($name.ToCharArray() | ForEach-Object { '{0:X4}' -f [int]$_ }) -join ' '))

# Remove existing shortcuts pointing at our electron (by TARGET, not name).
Get-ChildItem $desktop -Filter '*.lnk' | ForEach-Object {
    try {
        $s = $ws.CreateShortcut($_.FullName)
        if ($s.TargetPath -eq $electron) { Remove-Item $_.FullName -Force }
    } catch { }
}

# Build at an ASCII path, then move to the Persian name via .NET.
$tmpPath = Join-Path $desktop 'MedApp-build.lnk'
$lnk = $ws.CreateShortcut($tmpPath)
$lnk.TargetPath = $electron
$lnk.Arguments = '.'
$lnk.WorkingDirectory = $repo
$lnk.IconLocation = "$electron,0"
$lnk.Description = $name
$lnk.Save()

$finalPath = Join-Path $desktop ($name + '.lnk')
[IO.File]::Move($tmpPath, $finalPath)

$final = Get-Item -LiteralPath $finalPath
Write-Output ('ON-DISK-NAME: ' + (($final.Name.ToCharArray() | ForEach-Object { '{0:X4}' -f [int]$_ }) -join ' '))
Write-Output ('TARGET-EXISTS: ' + (Test-Path $electron))
