# 2026-12-31 Dmitrii Fediuk https://github.com/dmitrii-fediuk
# "Make UI/install.ps1 atomic with fsync writes and backup rollback":
# https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/35
# @uses :mod:`UI.install.ps1`
$ErrorActionPreference = 'Stop'
# 2026-12-31
# "Make UI/install.ps1 atomic with fsync writes and backup rollback":
# https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/35
function Assert-Equal {
	param($Expected, $Actual, [string]$Message)
	if ($Expected -ne $Actual) {
		throw "$Message (expected '$Expected', actual '$Actual')"
	}
}
# 2026-12-31
# "Make UI/install.ps1 atomic with fsync writes and backup rollback":
# https://github.com/dmitry-ai/chatgpt-desktop-addons/issues/35
function Assert-True {
	param([bool]$Condition, [string]$Message)
	if (-not $Condition) {
		throw $Message
	}
}
. (Join-Path $PSScriptRoot 'install.ps1')
$tempRoot = Join-Path ([IO.Path]::GetTempPath()) ('chatgpt-install-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null
try {
	$t1File = Join-Path $tempRoot 'atomic.txt'
	Write-FileAtomic -Path $t1File -Content "hello`r`n" -Encoding ([Text.UTF8Encoding]::new($false))
	Assert-Equal "hello`r`n" ([IO.File]::ReadAllText($t1File)) 't01: Write-FileAtomic initial content mismatch'
	Write-FileAtomic -Path $t1File -Content "updated`r`n" -Encoding ([Text.UTF8Encoding]::new($false))
	Assert-Equal "updated`r`n" ([IO.File]::ReadAllText($t1File)) 't01: Write-FileAtomic overwrite content mismatch'
	Assert-Equal 0 (@(Get-ChildItem -LiteralPath $tempRoot -Filter '*.tmp').Count) 't01: leftover temp files'
	$fakeTools = Join-Path $tempRoot 'tools'
	$fakeAcct = Join-Path $fakeTools 'Multi-Account'
	$fakeUi = Join-Path $fakeTools 'UI'
	$fakeDesk = Join-Path $tempRoot 'desktop'
	New-Item -ItemType Directory -Path $fakeAcct, $fakeUi, $fakeDesk -Force | Out-Null
	$origVbs1 = "Set WshShell = CreateObject(""WScript.Shell"")`r`nWshShell.Run ""cmd.exe /c start chatgpt"", 0, False`r`n"
	$origVbs2 = "Set WshShell = CreateObject(""WScript.Shell"")`r`nWshShell.Run ""pwsh"", 0, False`r`n"
	$origPs1 = "Write-Output 'c2'`r`n"
	$fVbs1 = Join-Path $fakeAcct 'launch_chatgpt.vbs'
	$fVbs2 = Join-Path $fakeAcct 'launch_chatgpt2.vbs'
	$fPs1 = Join-Path $fakeAcct 'launch_chatgpt2.ps1'
	[IO.File]::WriteAllText($fVbs1, $origVbs1, [Text.UTF8Encoding]::new($false))
	[IO.File]::WriteAllText($fVbs2, $origVbs2, [Text.UTF8Encoding]::new($false))
	[IO.File]::WriteAllText($fPs1, $origPs1, [Text.UTF8Encoding]::new($false))
	$shell = New-Object -ComObject WScript.Shell
	$lnkPath = Join-Path $fakeDesk 'C2.lnk'
	$sc = $shell.CreateShortcut($lnkPath)
	$sc.TargetPath = 'C:\Windows\System32\cmd.exe'
	$sc.WorkingDirectory = $fakeAcct
	$sc.Save()
	$origLnkBytes = [IO.File]::ReadAllBytes($lnkPath)
	$threw = $false
	try {
		Invoke-UiInstallation -ToolsRoot $fakeTools -UiRoot $fakeUi -DesktopPath $fakeDesk -SkipDaemonStart -PostStageAction {throw 'Injected mid-install failure'}
	}
	catch {
		$threw = $true
	}
	Assert-True $threw 't02: expected Invoke-UiInstallation to rethrow mid-install error'
	Assert-Equal $origVbs1 ([IO.File]::ReadAllText($fVbs1)) 't02: vbs1 rollback'
	Assert-Equal $origVbs2 ([IO.File]::ReadAllText($fVbs2)) 't02: vbs2 rollback'
	Assert-Equal $origPs1 ([IO.File]::ReadAllText($fPs1)) 't02: ps1 rollback'
	Assert-Equal ([Convert]::ToBase64String($origLnkBytes)) ([Convert]::ToBase64String([IO.File]::ReadAllBytes($lnkPath))) 't02: C2.lnk rollback'
	Assert-True (-not (Test-Path -LiteralPath (Join-Path $fakeUi 'node-path.txt'))) 't02: node-path.txt rollback removal'
	Invoke-UiInstallation -ToolsRoot $fakeTools -UiRoot $fakeUi -DesktopPath $fakeDesk -SkipDaemonStart
	Assert-True (([IO.File]::ReadAllText($fVbs1)).Contains('ensure-ui.vbs')) 't03: vbs1 hook applied'
	Assert-True (Test-Path -LiteralPath (Join-Path $fakeUi 'state\installation\manifest.json')) 't03: manifest.json created'
	$manifestFile = Join-Path $fakeUi 'state\installation\manifest.json'
	$v1Vbs1 = [IO.File]::ReadAllText($fVbs1)
	$v1LnkB64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($lnkPath))
	$v1Manifest = [IO.File]::ReadAllText($manifestFile)
	$reinstallThrew = $false
	try {
		Invoke-UiInstallation -ToolsRoot $fakeTools -UiRoot $fakeUi -DesktopPath $fakeDesk -SkipDaemonStart -PostStageAction {throw 'Injected reinstall failure'}
	}
	catch {
		$reinstallThrew = $true
	}
	Assert-True $reinstallThrew 't04: reinstall failure must rethrow'
	Assert-Equal $v1Vbs1 ([IO.File]::ReadAllText($fVbs1)) 't04: reinstall rollback preserves v1 hooked vbs1'
	Assert-Equal $v1LnkB64 ([Convert]::ToBase64String([IO.File]::ReadAllBytes($lnkPath))) 't04: reinstall rollback preserves v1 C2.lnk'
	Assert-Equal $v1Manifest ([IO.File]::ReadAllText($manifestFile)) 't04: reinstall rollback preserves v1 manifest.json'
	$isoDir = Join-Path $tempRoot 'iso-rollback'
	New-Item -ItemType Directory -Path $isoDir -Force | Out-Null
	$badTarget = Join-Path $isoDir 'dir-not-file'
	New-Item -ItemType Directory -Path $badTarget -Force | Out-Null
	$goodTarget = Join-Path $isoDir 'good.txt'
	[IO.File]::WriteAllText($goodTarget, 'mutated')
	Restore-InstallationTargets -Snapshots @(@{path = $badTarget; bytes = [byte[]]@(65)}, @{path = $goodTarget; bytes = [Text.Encoding]::UTF8.GetBytes('restored')}) -NodePathFile (Join-Path $isoDir 'np.txt') -PrevNodePathBytes $null -ManifestPath (Join-Path $isoDir 'm.json') -PrevManifestBytes $null 3>$null
	Assert-Equal 'restored' ([IO.File]::ReadAllText($goodTarget)) 't05: single rollback error must not abort remaining restores'
	Write-Output 'UI/install.test.ps1 PASSED (5/5)'
}
finally {
	if (Test-Path -LiteralPath $tempRoot) {
		Remove-Item -LiteralPath $tempRoot -Recurse -Force
	}
}