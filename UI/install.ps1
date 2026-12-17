# 2026-10-15 Dmitrii Fediuk https://github.com/dmitrii-fediuk
# "Implement sidebar project folder hierarchy (Folders), context menus, compact panel styling (CSS), and background CDP injection daemon (UI)":
# https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/6
$ErrorActionPreference = 'Stop'
# 2026-10-30 Dmitrii Fediuk https://github.com/dmitrii-fediuk
# "Split project into code and meta (_) repositories, relocate tool KBs to _/KB/tools, and flatten code/<tool> hierarchy":
# https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/15
$toolsRoot = Split-Path $PSScriptRoot -Parent
$accountCode = Join-Path $toolsRoot 'Multi-Account'
$backupRoot = Join-Path $PSScriptRoot 'state\installation'
$manifestPath = Join-Path $backupRoot 'manifest.json'
$desktopPath = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktopPath 'C2.lnk'
$nodePath = (Get-Command node.exe -ErrorAction Stop).Source
$version = & $nodePath --version
if ([version]'22.16.0' -gt [version]$version.TrimStart('v')) {
	throw 'Node.js 22.16 or newer is required.'
}
New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null
$targets = @('launch_chatgpt.vbs', 'launch_chatgpt2.vbs', 'launch_chatgpt2.ps1')
if (-not (Test-Path -LiteralPath $manifestPath)) {
	$files = @()
	foreach ($name in $targets) {
		$file = Join-Path $accountCode $name
		Copy-Item -LiteralPath $file -Destination (Join-Path $backupRoot $name)
		$files += @{path = $file; backup = (Join-Path $backupRoot $name)}
	}
	Copy-Item -LiteralPath $shortcutPath -Destination (Join-Path $backupRoot 'C2.lnk')
	$files += @{path = $shortcutPath; backup = (Join-Path $backupRoot 'C2.lnk')}
	@{schemaVersion = 1; files = $files} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $manifestPath -Encoding UTF8
}
$previousManifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
foreach ($file in $previousManifest.files) {
	if ($file.installedHash) {
		$currentHash = (Get-FileHash -LiteralPath $file.path -Algorithm SHA256).Hash
		$backupHash = (Get-FileHash -LiteralPath $file.backup -Algorithm SHA256).Hash
		if ($currentHash -ne $file.installedHash -and $currentHash -ne $backupHash) {
			throw "File was modified after the previous installation; hook installation stopped: $($file.path)"
		}
	}
}
$vbsHook = @'
Set CodexUIFSO = CreateObject("Scripting.FileSystemObject")
CodexUIToolsDir = CodexUIFSO.GetParentFolderName(CodexUIFSO.GetParentFolderName(WScript.ScriptFullName))
WshShell.Run """wscript.exe"" """ & CodexUIToolsDir & "\UI\ensure-ui.vbs""", 0, False
'@
foreach ($name in @('launch_chatgpt.vbs', 'launch_chatgpt2.vbs')) {
	$file = Join-Path $accountCode $name
	$text = [IO.File]::ReadAllText($file)
	if (-not $text.Contains('ensure-ui.vbs')) {
		$match = [regex]::Match($text, '(?m)^Set WshShell = CreateObject\("WScript.Shell"\)\r?$')
		if (-not $match.Success) {
			throw "Hook insertion point not found in $name"
		}
		$text = $text.Insert($match.Index + $match.Length, "`r`n" + $vbsHook)
		if ('launch_chatgpt.vbs' -eq $name) {
			# 2026-12-17 "Replace hardcoded legacy powershell.exe calls with PowerShell 7": https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/31
			$c1Launch = "CodexPowerShell = WshShell.ExpandEnvironmentStrings(""%ProgramFiles%"") & ""\PowerShell\7\pwsh.exe""`r`nIf Not CodexUIFSO.FileExists(CodexPowerShell) Then CodexPowerShell = WshShell.ExpandEnvironmentStrings(""%LOCALAPPDATA%"") & ""\Microsoft\WindowsApps\pwsh.exe""`r`nIf Not CodexUIFSO.FileExists(CodexPowerShell) Then CodexPowerShell = ""pwsh.exe""`r`nWshShell.Run """""""" & CodexPowerShell & """""" -NoLogo -NoProfile -NonInteractive -File """""" & CodexUIToolsDir & ""\UI\c1-runtime.ps1"""" -Launch"", 0, False"
			$text = [regex]::Replace($text, '(?m)^WshShell\.Run "cmd\.exe /c start .*$', $c1Launch)
		}
		[IO.File]::WriteAllText($file, $text, [Text.UTF8Encoding]::new($false))
	}
}
$psFile = Join-Path $accountCode 'launch_chatgpt2.ps1'
$psText = [IO.File]::ReadAllText($psFile)
if (-not $psText.Contains('ensure-ui.vbs')) {
	$psHook = @'
$uiEntry = Join-Path (Split-Path $PSScriptRoot -Parent) 'UI\ensure-ui.vbs'
Start-Process -FilePath 'wscript.exe' -ArgumentList ('"' + $uiEntry + '"') -WindowStyle Hidden
'@
	[IO.File]::WriteAllText($psFile, $psHook + "`r`n" + $psText, [Text.UTF8Encoding]::new($false))
}
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'node-path.txt'), $nodePath + "`r`n", [Text.Encoding]::ASCII)
$shell = New-Object -ComObject WScript.Shell
$originalShortcut = $shell.CreateShortcut((Join-Path $backupRoot 'C2.lnk'))
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
$shortcut.Arguments = '"' + (Join-Path $accountCode 'launch_chatgpt2.vbs') + '"'
$shortcut.WorkingDirectory = $originalShortcut.WorkingDirectory
$shortcut.Save()
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
foreach ($file in $manifest.files) {
	$hash = (Get-FileHash -LiteralPath $file.path -Algorithm SHA256).Hash
	$file | Add-Member -NotePropertyName installedHash -NotePropertyValue $hash -Force
}
$manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $manifestPath -Encoding UTF8
Start-Process -FilePath 'wscript.exe' -ArgumentList ('"' + (Join-Path $PSScriptRoot 'ensure-ui.vbs') + '"') -WindowStyle Hidden
for ($attempt = 0; 10 -gt $attempt; $attempt++) {
	Start-Sleep -Milliseconds 250
	$uiStatus = & $nodePath (Join-Path $PSScriptRoot 'manage.mjs') status 2>$null
	if (0 -eq $LASTEXITCODE) {
		break
	}
}
if (0 -ne $LASTEXITCODE) {
	throw 'UI companion failed to start. Check UI/ui.log.'
}
Write-Output 'Folders/CSS companion started. C1, if it lost its UI port after an update, will be gracefully restarted after active responses finish.'
