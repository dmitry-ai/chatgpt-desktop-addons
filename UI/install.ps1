# 2026-10-15 Dmitrii Fediuk https://github.com/dmitrii-fediuk
# "Implement sidebar project folder hierarchy (Folders), context menus, compact panel styling (CSS), and background CDP injection daemon (UI)":
# https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/6
$ErrorActionPreference = 'Stop'
# 2026-12-31
# "Make UI/install.ps1 atomic with fsync writes and backup rollback":
# https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/35
function Copy-FileAtomic {
	param([Parameter(Mandatory)][string]$Source, [Parameter(Mandatory)][string]$Destination)
	Write-FileAtomic -Path $Destination -Bytes ([IO.File]::ReadAllBytes($Source))
}
# 2026-12-31
# "Make UI/install.ps1 atomic with fsync writes and backup rollback":
# https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/35
function Invoke-UiInstallation {
	param(
		[string]$ToolsRoot = (Split-Path $PSScriptRoot -Parent),
		[string]$UiRoot = $PSScriptRoot,
		[string]$DesktopPath = [Environment]::GetFolderPath('Desktop'),
		[switch]$SkipDaemonStart,
		[scriptblock]$PostStageAction = $null
	)
	# 2026-10-30 Dmitrii Fediuk https://github.com/dmitrii-fediuk
	# "Split project into code and meta (_) repositories, relocate tool KBs to _/KB/tools, and flatten code/<tool> hierarchy":
	# https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/15
	$accountCode = Join-Path $ToolsRoot 'Multi-Account'
	$backupRoot = Join-Path $UiRoot 'state\installation'
	$manifestPath = Join-Path $backupRoot 'manifest.json'
	$shortcutPath = Join-Path $DesktopPath 'C2.lnk'
	$nodePathFile = Join-Path $UiRoot 'node-path.txt'
	$nodePath = (Get-Command node.exe -ErrorAction Stop).Source
	$version = & $nodePath --version
	if ([version]'22.16.0' -gt [version]$version.TrimStart('v')) {
		throw 'Node.js 22.16 or newer is required.'
	}
	New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null
	$utf8NoBom = [Text.UTF8Encoding]::new($false)
	$targets = @('launch_chatgpt.vbs', 'launch_chatgpt2.vbs', 'launch_chatgpt2.ps1')
	$hadManifest = Test-Path -LiteralPath $manifestPath
	$prevManifestBytes = if ($hadManifest) {[IO.File]::ReadAllBytes($manifestPath)} else {$null}
	$prevNodePathBytes = if (Test-Path -LiteralPath $nodePathFile) {[IO.File]::ReadAllBytes($nodePathFile)} else {$null}
	if (-not $hadManifest) {
		$files = @()
		foreach ($name in $targets) {
			$file = Join-Path $accountCode $name
			$bak = Join-Path $backupRoot $name
			Copy-FileAtomic -Source $file -Destination $bak
			$files += @{path = $file; backup = $bak}
		}
		$lnkBak = Join-Path $backupRoot 'C2.lnk'
		Copy-FileAtomic -Source $shortcutPath -Destination $lnkBak
		$files += @{path = $shortcutPath; backup = $lnkBak}
		Write-FileAtomic -Path $manifestPath -Content ((@{schemaVersion = 1; files = $files} | ConvertTo-Json -Depth 5) + "`r`n") -Encoding $utf8NoBom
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
	$preRunSnapshots = @()
	foreach ($file in $previousManifest.files) {
		if ($file -and $file.path -and (Test-Path -LiteralPath $file.path)) {
			$preRunSnapshots += @{path = $file.path; bytes = [IO.File]::ReadAllBytes($file.path)}
		}
	}
	$vbsHook = @'
Set CodexUIFSO = CreateObject("Scripting.FileSystemObject")
CodexUIToolsDir = CodexUIFSO.GetParentFolderName(CodexUIFSO.GetParentFolderName(WScript.ScriptFullName))
WshShell.Run """wscript.exe"" """ & CodexUIToolsDir & "\UI\ensure-ui.vbs""", 0, False
'@
	try {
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
				Write-FileAtomic -Path $file -Content $text -Encoding $utf8NoBom
			}
		}
		$psFile = Join-Path $accountCode 'launch_chatgpt2.ps1'
		$psText = [IO.File]::ReadAllText($psFile)
		if (-not $psText.Contains('ensure-ui.vbs')) {
			$psHook = @'
$uiEntry = Join-Path (Split-Path $PSScriptRoot -Parent) 'UI\ensure-ui.vbs'
Start-Process -FilePath 'wscript.exe' -ArgumentList ('"' + $uiEntry + '"') -WindowStyle Hidden
'@
			Write-FileAtomic -Path $psFile -Content ($psHook + "`r`n" + $psText) -Encoding $utf8NoBom
		}
		Write-FileAtomic -Path $nodePathFile -Content ($nodePath + "`r`n") -Encoding ([Text.Encoding]::ASCII)
		$shell = New-Object -ComObject WScript.Shell
		$originalShortcut = $shell.CreateShortcut((Join-Path $backupRoot 'C2.lnk'))
		$tmpShortcut = Join-Path $backupRoot ('.C2.' + $PID + '.' + [guid]::NewGuid().ToString('N') + '.lnk')
		try {
			$shortcut = $shell.CreateShortcut($tmpShortcut)
			$shortcut.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
			$shortcut.Arguments = '"' + (Join-Path $accountCode 'launch_chatgpt2.vbs') + '"'
			$shortcut.WorkingDirectory = $originalShortcut.WorkingDirectory
			$shortcut.Save()
			Copy-FileAtomic -Source $tmpShortcut -Destination $shortcutPath
		}
		finally {
			if ([IO.File]::Exists($tmpShortcut)) {
				try {
					[IO.File]::Delete($tmpShortcut)
				}
				catch {}
			}
		}
		if ($null -ne $PostStageAction) {
			& $PostStageAction
		}
		$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
		foreach ($file in $manifest.files) {
			$hash = (Get-FileHash -LiteralPath $file.path -Algorithm SHA256).Hash
			$file | Add-Member -NotePropertyName installedHash -NotePropertyValue $hash -Force
		}
		Write-FileAtomic -Path $manifestPath -Content (($manifest | ConvertTo-Json -Depth 5) + "`r`n") -Encoding $utf8NoBom
		if (-not $SkipDaemonStart) {
			Start-Process -FilePath 'wscript.exe' -ArgumentList ('"' + (Join-Path $UiRoot 'ensure-ui.vbs') + '"') -WindowStyle Hidden
			for ($attempt = 0; 10 -gt $attempt; $attempt++) {
				Start-Sleep -Milliseconds 250
				$uiStatus = & $nodePath (Join-Path $UiRoot 'manage.mjs') status 2>$null
				if (0 -eq $LASTEXITCODE) {
					break
				}
			}
			if (0 -ne $LASTEXITCODE) {
				throw 'UI companion failed to start. Check UI/ui.log.'
			}
			Write-Output 'Folders/CSS companion started. C1, if it lost its UI port after an update, will be gracefully restarted after active responses finish.'
		}
	}
	catch {
		Restore-InstallationTargets -Snapshots $preRunSnapshots -NodePathFile $nodePathFile -PrevNodePathBytes $prevNodePathBytes -ManifestPath $manifestPath -PrevManifestBytes $prevManifestBytes
		throw
	}
}
# 2026-12-31
# "Make UI/install.ps1 atomic with fsync writes and backup rollback":
# https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/35
function Move-FileWithRetry {
	param([Parameter(Mandatory)][string]$Source, [Parameter(Mandatory)][string]$Destination)
	for ($attempt = 0; 5 -gt $attempt; $attempt++) {
		try {
			if (6 -le $PSVersionTable.PSVersion.Major) {
				[IO.File]::Move($Source, $Destination, $true)
			}
			elseif ([IO.File]::Exists($Destination)) {
				[IO.File]::Replace($Source, $Destination, [System.Management.Automation.Language.NullString]::Value)
			}
			else {
				[IO.File]::Move($Source, $Destination)
			}
			break
		}
		catch [IO.IOException], [UnauthorizedAccessException] {
			if (4 -eq $attempt) {
				throw
			}
			Start-Sleep -Milliseconds (15 * ($attempt + 1))
		}
	}
}
# 2026-12-31
# "Make UI/install.ps1 atomic with fsync writes and backup rollback":
# https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/35
function Restore-InstallationTargets {
	param(
		[object[]]$Snapshots,
		[string]$NodePathFile,
		[byte[]]$PrevNodePathBytes,
		[string]$ManifestPath,
		[byte[]]$PrevManifestBytes
	)
	foreach ($snap in @($Snapshots)) {
		if ($snap -and $snap.path -and $null -ne $snap.bytes) {
			try {
				Write-FileAtomic -Path $snap.path -Bytes $snap.bytes
			}
			catch {
				Write-Warning "Rollback failed for $($snap.path): $($_.Exception.Message)"
			}
		}
	}
	try {
		if ($null -ne $PrevNodePathBytes) {
			Write-FileAtomic -Path $NodePathFile -Bytes $PrevNodePathBytes
		}
		elseif (Test-Path -LiteralPath $NodePathFile) {
			Remove-Item -LiteralPath $NodePathFile -Force
		}
	}
	catch {
		Write-Warning "Rollback failed for ${NodePathFile}: $($_.Exception.Message)"
	}
	try {
		if ($null -ne $PrevManifestBytes) {
			Write-FileAtomic -Path $ManifestPath -Bytes $PrevManifestBytes
		}
		elseif (Test-Path -LiteralPath $ManifestPath) {
			Remove-Item -LiteralPath $ManifestPath -Force
		}
	}
	catch {
		Write-Warning "Rollback failed for ${ManifestPath}: $($_.Exception.Message)"
	}
}
# 2026-12-31
# "Make UI/install.ps1 atomic with fsync writes and backup rollback":
# https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/35
function Write-FileAtomic {
	param(
		[Parameter(Mandatory)][string]$Path,
		[string]$Content = $null,
		[Text.Encoding]$Encoding = ([Text.UTF8Encoding]::new($false)),
		[byte[]]$Bytes = $null
	)
	$full = [IO.Path]::GetFullPath($Path)
	$dir = [IO.Path]::GetDirectoryName($full)
	if ($dir -and -not [IO.Directory]::Exists($dir)) {
		[IO.Directory]::CreateDirectory($dir) | Out-Null
	}
	$payload = if ($null -ne $Bytes) {$Bytes} else {$Encoding.GetBytes($Content)}
	$tmp = Join-Path $dir ('.' + [IO.Path]::GetFileName($full) + '.' + $PID + '.' + [guid]::NewGuid().ToString('N') + '.tmp')
	try {
		$stream = [IO.FileStream]::new($tmp, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
		try {
			$stream.Write($payload, 0, $payload.Length)
			$stream.Flush($true)
		}
		finally {
			$stream.Dispose()
		}
		Move-FileWithRetry -Source $tmp -Destination $full
	}
	finally {
		if ([IO.File]::Exists($tmp)) {
			try {
				[IO.File]::Delete($tmp)
			}
			catch {}
		}
	}
}
if ('.' -ne $MyInvocation.InvocationName) {
	Invoke-UiInstallation
}