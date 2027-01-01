$ErrorActionPreference = "Stop"

$outputDirectory = Join-Path $PSScriptRoot "dist"
$nodeCommand = Get-Command node.exe -ErrorAction Stop
$nodePath = $nodeCommand.Source
$platformToolsPath = $env:ANDROID_PLATFORM_TOOLS

if (-not $platformToolsPath -and $env:ANDROID_SDK_ROOT) {
    $platformToolsPath = Join-Path $env:ANDROID_SDK_ROOT "platform-tools"
}
if (-not $platformToolsPath -and $env:ANDROID_HOME) {
    $platformToolsPath = Join-Path $env:ANDROID_HOME "platform-tools"
}
if (-not $platformToolsPath) {
    $platformToolsPath = Join-Path $env:LOCALAPPDATA "Android\Sdk\platform-tools"
}

$adbPath = Join-Path $platformToolsPath "adb.exe"
$compilerPath = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path -LiteralPath $compilerPath)) {
    $compilerPath = Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe"
}

foreach ($requiredFile in @(
    $nodePath,
    $adbPath,
    (Join-Path $platformToolsPath "AdbWinApi.dll"),
    (Join-Path $platformToolsPath "AdbWinUsbApi.dll"),
    (Join-Path $PSScriptRoot "companion.js"),
    (Join-Path $PSScriptRoot "spotify-client-id.txt"),
    (Join-Path $PSScriptRoot "TrayApp.cs"),
    (Join-Path $PSScriptRoot "screendock-logo.ico"),
    $compilerPath
)) {
    if (-not (Test-Path -LiteralPath $requiredFile)) {
        throw "Required LinkDeck build file was not found: $requiredFile"
    }
}

New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
Copy-Item -LiteralPath $nodePath -Destination (Join-Path $outputDirectory "node.exe") -Force
Copy-Item -LiteralPath $adbPath -Destination (Join-Path $outputDirectory "adb.exe") -Force
Copy-Item -LiteralPath (Join-Path $platformToolsPath "AdbWinApi.dll") -Destination $outputDirectory -Force
Copy-Item -LiteralPath (Join-Path $platformToolsPath "AdbWinUsbApi.dll") -Destination $outputDirectory -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot "companion.js") -Destination $outputDirectory -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot "spotify-client-id.txt") -Destination $outputDirectory -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot "PC-README.txt") -Destination $outputDirectory -Force

$executablePath = Join-Path $outputDirectory "LinkDeck.exe"
$iconPath = Join-Path $PSScriptRoot "screendock-logo.ico"
& $compilerPath /nologo /target:winexe /out:$executablePath "/win32icon:$iconPath" /reference:System.Core.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll (Join-Path $PSScriptRoot "TrayApp.cs")
if ($LASTEXITCODE -ne 0) {
    throw "The LinkDeck tray application could not be compiled."
}

$archivePath = Join-Path $PSScriptRoot "LinkDeck-PC.zip"
Compress-Archive -Path (Join-Path $outputDirectory "*") -DestinationPath $archivePath -Force
Write-Output "Built $executablePath"
Write-Output "Created $archivePath"
