<#
.SYNOPSIS
  Install a released atomic-agent CLI (Node SEA) from GitHub Releases on Windows.

.DESCRIPTION
  Windows counterpart of scripts/install.sh. Downloads the release zip, verifies
  its SHA256 checksum, extracts the CLI plus support assets (grammars/, vendor/,
  node_modules/, starter-skills/, assets/) into an install directory, and adds
  that directory to the user PATH.

.EXAMPLE
  irm https://atomicagent.io/install.ps1 | iex

.NOTES
  Environment overrides (mirrors install.sh):
    ATOMIC_AGENT_REPO         owner/atomic-agent   (default: AtomicBot-ai/atomic-agent)
    ATOMIC_AGENT_VERSION      v0.1.0               (optional: pin a tag; default: latest)
    ATOMIC_AGENT_INSTALL_DIR  path                 (default: %LOCALAPPDATA%\atomic-agent)
    ATOMIC_AGENT_NO_PATH      1                    (optional: skip user PATH update)
    ATOMIC_AGENT_EXPECTED_SHA256  hex              (set by `atomic-agent update` from the
                                                   release's signed SHA256SUMS)
    ATOMIC_AGENT_INSTALL_FROM reddit               (optional: where the install link
                                                   was found, for anonymous analytics)
#>

$ErrorActionPreference = "Stop"

# Invoke-WebRequest renders a progress bar per chunk. On a 40+ MB release zip
# that costs more wall time than the transfer itself, and when the in-app
# updater captures stdout it can stall outright.
$ProgressPreference = "SilentlyContinue"

# PowerShell 5.1 defaults to TLS 1.0/1.1; GitHub requires TLS 1.2+.
try {
  [Net.ServicePointManager]::SecurityProtocol =
    [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
  # Older frameworks may not expose Tls12 by name — best effort.
}

$RepoDefault = "AtomicBot-ai/atomic-agent"
$Repo = if ($env:ATOMIC_AGENT_REPO) { $env:ATOMIC_AGENT_REPO } else { $RepoDefault }
$Version = $env:ATOMIC_AGENT_VERSION

# Where the install link was found, for anonymous analytics
# (`install_source`). `irm ... | iex` cannot see its own URL, so
# atomicagent.io/install.ps1?from=<tag> fills in the empty value on the next
# line before serving this script. Keep that line exactly as it is.
$InstallFromTag = ""
$InstallFrom = if ($env:ATOMIC_AGENT_INSTALL_FROM) { $env:ATOMIC_AGENT_INSTALL_FROM } else { $InstallFromTag }
$InstallDir = if ($env:ATOMIC_AGENT_INSTALL_DIR) {
  $env:ATOMIC_AGENT_INSTALL_DIR
} else {
  Join-Path $env:LOCALAPPDATA "atomic-agent"
}

function Write-Info($msg) { Write-Host $msg }

# Throws rather than exiting: the install transaction below has to observe the
# failure so it can roll back before the process dies. The top-level catch
# turns the exception into a single readable line and exits 1.
function Fail($msg) { throw $msg }

# SHA256 of a file, as a lowercase hex string.
#
# Get-FileHash is NOT assumed: it ships in the Microsoft.PowerShell.Utility
# module from PowerShell 4.0 on, so it is missing under a 2.0 engine
# (`-Version 2`) and absent whenever a trimmed image or an overridden
# PSModulePath keeps that module from loading. Users hit exactly that during
# in-app self-update and the install aborted with "'Get-FileHash' is not
# recognized" (issue #174).
#
# So hash through .NET, which needs no module and exists wherever PowerShell
# runs at all, and keep Get-FileHash / certutil only as fallbacks. Verifying
# the download is not optional — a checksum that cannot be computed is a
# failure, never a skip.
function Get-Sha256($path) {
  $full = (Resolve-Path -LiteralPath $path).ProviderPath

  try {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
      $stream = [System.IO.File]::OpenRead($full)
      try {
        return ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace("-", "").ToLower()
      } finally {
        $stream.Dispose()
      }
    } finally {
      $sha.Dispose()
    }
  } catch {
    # Fall through to the external implementations below.
  }

  if (Get-Command Get-FileHash -ErrorAction SilentlyContinue) {
    # Guard the result: Get-FileHash can return nothing (a directory, an
    # unreadable path) and a bare .Hash on $null throws an error that says
    # nothing about hashing. Fall through instead.
    $result = Get-FileHash -LiteralPath $full -Algorithm SHA256 -ErrorAction SilentlyContinue
    if ($result -and $result.Hash) { return $result.Hash.ToLower() }
  }

  # certutil is present on every supported Windows version. Its output is a
  # banner, the hex digest (spaced on older builds), then a status line.
  try {
    $out = & certutil.exe -hashfile $full SHA256 2>$null
    if ($LASTEXITCODE -eq 0 -and $out) {
      $digest = ($out | Where-Object { $_ -match '^[0-9a-fA-F ]+$' } |
        ForEach-Object { $_ -replace '\s', '' } |
        Where-Object { $_.Length -eq 64 } | Select-Object -First 1)
      if ($digest) { return $digest.ToLower() }
    }
  } catch {
    # Not on PATH, or refused the file — report it as a hashing failure below
    # rather than leaking "certutil.exe is not recognized" to the user.
  }

  Fail "cannot compute SHA256: no usable hash implementation (.NET, Get-FileHash and certutil all failed)"
}

# Extract a zip into an existing directory.
#
# Expand-Archive has the same availability problem as Get-FileHash — it lives
# in Microsoft.PowerShell.Archive and only from PowerShell 5.0 — so an install
# that got past the checksum would still fail here on the same machines. Use
# .NET first for the same reason.
function Expand-Zip($zipPath, $destination) {
  $zipFull = (Resolve-Path -LiteralPath $zipPath).ProviderPath
  $destFull = (Resolve-Path -LiteralPath $destination).ProviderPath

  try {
    Add-Type -AssemblyName System.IO.Compression.FileSystem -ErrorAction Stop

    # Walk the entries instead of calling ExtractToDirectory: on .NET
    # Framework (Windows PowerShell 5.1) that helper throws when the
    # destination already exists, and install.ps1 always creates the staging
    # dir first. Entry-by-entry also lets a re-run overwrite cleanly.
    $zip = [System.IO.Compression.ZipFile]::OpenRead($zipFull)
    try {
      foreach ($entry in $zip.Entries) {
        $target = Join-Path $destFull $entry.FullName
        # Directory entries have an empty Name; create and move on.
        if (-not $entry.Name) {
          New-Item -ItemType Directory -Path $target -Force | Out-Null
          continue
        }
        $parent = Split-Path -Parent $target
        if ($parent) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)
      }
    } finally {
      $zip.Dispose()
    }
    return
  } catch {
    # Fall through to Expand-Archive below.
  }

  if (Get-Command Expand-Archive -ErrorAction SilentlyContinue) {
    Expand-Archive -LiteralPath $zipFull -DestinationPath $destFull -Force
    return
  }

  Fail "cannot extract $(Split-Path -Leaf $zipFull): no usable zip implementation (.NET and Expand-Archive both failed)"
}

# Invoke-WebRequest's exception names the status code but not the URL, so a bare
# "404 (Not Found)" during self-update does not say whether the tag, the repo or
# the asset name was wrong. Attribute it.
function Get-RemoteFile($url, $dest) {
  try {
    Invoke-WebRequest -Uri $url -OutFile $dest -UseBasicParsing -ErrorAction Stop
  } catch {
    Fail "download failed: $url`n  $($_.Exception.Message)"
  }
}

# Suffix for files moved aside during a self-update over a running install.
$script:BackupStamp = Get-Date -Format "yyyyMMddHHmmss"

# Best-effort removal of leftover *.old-* files from a previous self-update.
# A file still mapped by a live process stays locked; skip it and let a
# later run clean it up.
function Remove-StaleBackups($dir) {
  Get-ChildItem -Path $dir -Recurse -File -Filter "*.old-*" -ErrorAction SilentlyContinue | ForEach-Object {
    try {
      Remove-Item -LiteralPath $_.FullName -Force -ErrorAction Stop
    } catch {
      Write-Info "note: could not remove stale $($_.Name) (in use); it will be cleaned on a later update"
    }
  }
}

# Undo a partially-applied transaction: drop whatever we already wrote and put
# every displaced original back where it was. Walks the journal in reverse so
# the most recently touched files are restored first.
#
# Best-effort per entry — one unrecoverable file must not stop the rest from
# being restored, so the install ends up as close to its pre-update state as
# the filesystem allows. Anything left behind keeps its .old-<stamp> name and
# is reported, never silently dropped.
function Undo-TreeTransaction($journal) {
  # Nothing was touched yet (e.g. the staged tree could not be enumerated), so
  # announcing a rollback would only be misleading.
  if ($journal.Count -eq 0) { return }
  Write-Info "rolling back partial install ..."
  $stranded = @()
  for ($i = $journal.Count - 1; $i -ge 0; $i--) {
    $entry = $journal[$i]
    try {
      # The fresh copy is never mapped by a live process (the original was
      # displaced before it was written), so this delete always has a path.
      if (Test-Path -LiteralPath $entry.Target) {
        Remove-Item -LiteralPath $entry.Target -Force -ErrorAction Stop
      }
      if ($entry.Backup) {
        Move-Item -LiteralPath $entry.Backup -Destination $entry.Target -Force -ErrorAction Stop
      }
    } catch {
      $stranded += $entry.Target
    }
  }
  if ($stranded.Count -gt 0) {
    Write-Info "warning: could not restore $($stranded.Count) file(s):"
    foreach ($path in $stranded) { Write-Info "  $path" }
    Write-Info "close atomic-agent and re-run the installer to repair the install"
  }
}

# Drop the displaced originals a committed transaction no longer needs. The
# ones the live process still maps (its own atomic-agent.exe, the loaded
# better_sqlite3.node) cannot be deleted while it runs — they keep their
# .old-<stamp> name and Remove-StaleBackups collects them on a later update.
function Remove-TransactionBackups($journal) {
  foreach ($entry in $journal) {
    if (-not $entry.Backup) { continue }
    try {
      Remove-Item -LiteralPath $entry.Backup -Force -ErrorAction Stop
    } catch {
      Write-Info "note: $(Split-Path -Leaf $entry.Backup) is still in use; it will be cleaned on a later update"
    }
  }
}

# Whether two files already hold the same bytes. Length is compared first so
# the hash only runs on genuine candidates.
function Test-SameFile($left, $right) {
  if ((Get-Item -LiteralPath $left).Length -ne (Get-Item -LiteralPath $right).Length) {
    return $false
  }
  return (Get-Sha256 $left) -eq (Get-Sha256 $right)
}

# Apply a staged tree onto the install dir as a single all-or-nothing
# transaction: either every file is the new version, or the install is left as
# it was before the run.
#
# Windows forbids overwriting a file a live process holds open but allows
# RENAMING it, so every pre-existing target is displaced to <name>.old-<stamp>
# BEFORE the fresh copy is written. That ordering is the whole point — nothing
# is ever overwritten in place, so every step stays reversible and a failure
# halfway through can be undone. This is what makes in-app self-update work on
# Windows; the live process keeps executing from the displaced file until the
# user relaunches.
#
# Directory-level swap (what install.sh does via replace_dir) is deliberately
# not used here: Windows refuses to rename a directory that contains a loaded
# module, and node_modules/ holds better_sqlite3.node while the agent runs. So
# the granularity has to be per-file.
function Copy-TreeTransactional($src, $dst) {
  $journal = New-Object System.Collections.ArrayList
  $unchanged = 0
  try {
    foreach ($item in Get-ChildItem -LiteralPath $src -Recurse -File) {
      $rel = $item.FullName.Substring($src.Length).TrimStart('\', '/')
      $target = Join-Path $dst $rel
      $targetDir = Split-Path -Parent $target
      if (-not (Test-Path -LiteralPath $targetDir)) {
        New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
      }

      $exists = Test-Path -LiteralPath $target
      # On a patch release most of the tree (node_modules/, assets/) is
      # untouched. Leaving those files alone keeps the number of displacements
      # — and therefore the number of ways this can fail — proportional to what
      # actually changed.
      if ($exists -and (Test-SameFile $item.FullName $target)) {
        $unchanged++
        continue
      }

      # Displace first, and only journal the entry once the original is safely
      # out of the way — a failed displacement leaves the file untouched, so it
      # must not appear in the rollback plan.
      $backup = $null
      if ($exists) {
        $backup = "$target.old-$($script:BackupStamp)"
        try {
          Move-Item -LiteralPath $target -Destination $backup -Force -ErrorAction Stop
        } catch {
          Fail ("failed to displace $target (locked and could not be moved aside). " +
            "Close atomic-agent and re-run the installer.`n  $($_.Exception.Message)")
        }
      }
      [void]$journal.Add([pscustomobject]@{ Target = $target; Backup = $backup })
      Copy-Item -LiteralPath $item.FullName -Destination $target -Force -ErrorAction Stop
    }
  } catch {
    Undo-TreeTransaction $journal
    throw
  }
  Write-Info "replaced $($journal.Count) file(s), $unchanged unchanged"
  Remove-TransactionBackups $journal
}

# Only win32-x64 is published today. On ARM64 Windows the x64 build still runs
# under the OS x64 emulation layer, so we install it and warn.
$archRaw = $env:PROCESSOR_ARCHITECTURE
if ($archRaw -and $archRaw -ne "AMD64") {
  Write-Info "note: detected PROCESSOR_ARCHITECTURE=$archRaw; only a win32-x64 build is published."
  Write-Info "      it will run through the Windows x64 emulation layer."
}
$Slug = "win32-x64"
$ArchiveName = "atomic-agent-$Slug.zip"

$Base = "https://github.com/$Repo"
if ($Version) {
  $ZipUrl = "$Base/releases/download/$Version/$ArchiveName"
  $ShaUrl = "$Base/releases/download/$Version/$ArchiveName.sha256"
} else {
  $ZipUrl = "$Base/releases/latest/download/$ArchiveName"
  $ShaUrl = "$Base/releases/latest/download/$ArchiveName.sha256"
}

Write-Info "downloading $ArchiveName from $Repo ..."

$Work = Join-Path ([System.IO.Path]::GetTempPath()) ("atomic-agent-install-" + [System.Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $Work -Force | Out-Null

try {
  $ZipPath = Join-Path $Work $ArchiveName
  $ShaPath = "$ZipPath.sha256"

  Get-RemoteFile $ZipUrl $ZipPath
  Get-RemoteFile $ShaUrl $ShaPath

  # The .sha256 file is `shasum -a 256`-style: "<hex>  <filename>".
  $expected = ((Get-Content -Path $ShaPath -Raw).Trim() -split '\s+')[0].ToLower()
  if (-not $expected) {
    Fail "could not read expected checksum from $ArchiveName.sha256"
  }
  $actual = Get-Sha256 $ZipPath
  if ($actual -ne $expected) {
    Fail "checksum mismatch for $ArchiveName`n  expected: $expected`n  actual:   $actual"
  }
  Write-Info "checksum verified"

  # The .sha256 lives in the same release as the zip, so whoever can replace
  # one can replace both. `atomic-agent update` checks the release's signed
  # SHA256SUMS first (Node has Ed25519; Windows PowerShell 5.1 does not, so a
  # fresh install here relies on the .sha256 alone) and passes the digest down.
  $signedSha = $env:ATOMIC_AGENT_EXPECTED_SHA256
  if ($signedSha) {
    if ($actual -ne $signedSha.Trim().ToLower()) {
      Fail "checksum mismatch for $ArchiveName against the signed SHA256SUMS`n  expected: $($signedSha.Trim().ToLower())`n  actual:   $actual"
    }
    Write-Info "matches the signed SHA256SUMS"
  }

  # Extract into a fresh staging dir. The Windows zip stores files at its root
  # (no top-level <slug>/ wrapper), unlike the Unix tarball.
  $Stage = Join-Path $Work "stage"
  New-Item -ItemType Directory -Path $Stage -Force | Out-Null
  Expand-Zip $ZipPath $Stage

  $BinaryPath = Join-Path $Stage "atomic-agent.exe"
  if (-not (Test-Path $BinaryPath)) {
    Fail "binary atomic-agent.exe not found in archive $ArchiveName"
  }

  New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null

  # Self-update-safe install: drop stale backups from a previous update, then
  # apply the staged tree as an all-or-nothing transaction that displaces
  # locked files (the running .exe / loaded .node) instead of failing. This
  # lets an already-running install upgrade itself; relaunch afterwards to run
  # the new binary.
  Remove-StaleBackups $InstallDir
  Copy-TreeTransactional $Stage $InstallDir

  # Short alias: `atag` is the same CLI under a shorter name. A .cmd shim
  # rather than a copy of the (large) SEA binary, and rather than a symlink,
  # which needs an elevated shell or Developer Mode. %~dp0 resolves to the
  # directory of the shim, so it always launches the atomic-agent.exe sitting
  # next to it and asset resolution is unaffected. Rewritten on every install,
  # so it self-heals and needs no place in the transactional copy.
  Set-Content -LiteralPath (Join-Path $InstallDir "atag.cmd") -Encoding ASCII -Value @(
    "@echo off",
    "`"%~dp0atomic-agent.exe`" %*"
  )

  Write-Info ""
  Write-Info "installed atomic-agent to $InstallDir\atomic-agent.exe"
  Write-Info "(plus the short alias 'atag' next to it)"
}
catch {
  # A bare PowerShell error record is unreadable when the in-app updater
  # forwards it line by line into the TUI feed, so emit the reason as plain
  # text. Rollback (when the failure happened mid-transaction) already ran.
  Write-Info "error: $($_.Exception.Message)"
  exit 1
}
finally {
  Remove-Item -Path $Work -Recurse -Force -ErrorAction SilentlyContinue
}

$script:PathStatus = "added"

function Add-ToUserPath($dir) {
  $current = [Environment]::GetEnvironmentVariable("Path", "User")
  if (-not $current) { $current = "" }
  $entries = $current -split ';' | Where-Object { $_ -ne "" }
  foreach ($e in $entries) {
    if ($e.TrimEnd('\') -ieq $dir.TrimEnd('\')) {
      Write-Info "PATH already contains $dir"
      $script:PathStatus = "present"
      return
    }
  }
  if ($env:ATOMIC_AGENT_NO_PATH -eq "1") {
    Write-Info "add to PATH manually (PowerShell):"
    Write-Info "  [Environment]::SetEnvironmentVariable('Path', `"$dir;`$([Environment]::GetEnvironmentVariable('Path','User'))`", 'User')"
    $script:PathStatus = "manual"
    return
  }
  $sep = if ($current.Length -gt 0 -and -not $current.EndsWith(';')) { ";" } else { "" }
  $updated = "$current$sep$dir"
  [Environment]::SetEnvironmentVariable("Path", $updated, "User")
  # Reflect in the current session too so `atomic-agent` works right away.
  $env:Path = "$env:Path;$dir"
  Write-Info "added $dir to user PATH"
  $script:PathStatus = "added"
}

# Install channel marker for anonymous analytics (`install_channel`). The
# file holds one fixed word and nothing else. Only an empty marker or one
# of the two install-script words is overwritten; any other value is left
# alone. Best effort: a failure here never fails the install.
function Write-InstallChannel {
  try {
    $stateDir = if ($env:ATOMIC_AGENT_STATE_DIR) {
      $env:ATOMIC_AGENT_STATE_DIR
    } else {
      Join-Path $HOME ".atomic-agent"
    }
    $channelFile = Join-Path $stateDir "install-channel"
    if (Test-Path -LiteralPath $channelFile) {
      $existing = ([IO.File]::ReadAllText($channelFile)).Trim().TrimStart([char]0xFEFF)
      if ($existing -ne "" -and $existing -ne "curl_ps1" -and $existing -ne "curl_sh") { return }
    }
    New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
    [IO.File]::WriteAllText($channelFile, "curl_ps1`n", [Text.Encoding]::ASCII)
  } catch {
    # Analytics metadata only; ignore.
  }
}

Write-InstallChannel

# Install source marker for anonymous analytics (`install_source`). The file
# holds one word from the fixed list below and nothing else; any other value
# is never written. The first recorded source is kept, so an update or a
# reinstall from another link does not move the install to a new source.
# Best effort: a failure here never fails the install.
function Write-InstallSource {
  try {
    $sources = @("x", "reddit", "github", "email", "site", "discord", "hn", "youtube", "other")
    $from = "$InstallFrom".Trim().ToLowerInvariant()
    if ($sources -notcontains $from) { return }
    $stateDir = if ($env:ATOMIC_AGENT_STATE_DIR) {
      $env:ATOMIC_AGENT_STATE_DIR
    } else {
      Join-Path $HOME ".atomic-agent"
    }
    $sourceFile = Join-Path $stateDir "install-source"
    if (Test-Path -LiteralPath $sourceFile) {
      $existing = ([IO.File]::ReadAllText($sourceFile)).Trim().TrimStart([char]0xFEFF).ToLowerInvariant()
      if ($sources -contains $existing) { return }
    }
    New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
    [IO.File]::WriteAllText($sourceFile, "$from`n", [Text.Encoding]::ASCII)
  } catch {
    # Analytics metadata only; ignore.
  }
}

Write-InstallSource

# Install page marker for anonymous analytics (`install_page`, sent on
# `app_installed` only): which atomicagent.io article the install came from.
# The file holds one path of the form /blog/<slug>/ or /compare/<slug>/ and
# nothing else (the rule in src/analytics/resolve-install-page.ts); any other
# value is never written. The first recorded page is kept.
# Best effort: a failure here never fails the install.
function Write-InstallPage {
  try {
    $pattern = '^/(blog|compare)/[a-z0-9-]{1,80}/\z'
    $page = "$env:ATOMIC_AGENT_INSTALL_PAGE".TrimStart([char]0xFEFF).Trim().ToLowerInvariant()
    $page = ($page -split '[?#]', 2)[0]
    $origin = "https://atomicagent.io"
    if ($page.StartsWith($origin, [StringComparison]::Ordinal)) { $page = $page.Substring($origin.Length) }
    if (-not $page.EndsWith("/")) { $page += "/" }
    if ($page -cnotmatch $pattern) { return }
    $stateDir = if ($env:ATOMIC_AGENT_STATE_DIR) {
      $env:ATOMIC_AGENT_STATE_DIR
    } else {
      Join-Path $HOME ".atomic-agent"
    }
    $pageFile = Join-Path $stateDir "install-page"
    if (Test-Path -LiteralPath $pageFile) {
      $existing = (([IO.File]::ReadAllText($pageFile)).TrimStart([char]0xFEFF) -split "\r?\n", 2)[0].Trim()
      if ($existing -cmatch $pattern) { return }
    }
    New-Item -ItemType Directory -Force -Path $stateDir | Out-Null
    [IO.File]::WriteAllText($pageFile, "$page`n", [Text.Encoding]::ASCII)
  } catch {
    # Analytics metadata only; ignore.
  }
}

Write-InstallPage

Add-ToUserPath $InstallDir

Write-Info ""
switch ($script:PathStatus) {
  "present" {
    Write-Info "to run:"
    Write-Info "  atomic-agent"
    Write-Info "  atag           # same thing, shorter"
  }
  "manual" {
    Write-Info "atomic-agent is NOT on your PATH yet."
    Write-Info "add $InstallDir to your PATH, then run:"
    Write-Info "  atomic-agent"
    Write-Info "  atag           # same thing, shorter"
  }
  default {
    Write-Info "atomic-agent was added to your PATH."
    Write-Info "it works in THIS terminal now; open a NEW terminal elsewhere, then run:"
    Write-Info "  atomic-agent"
    Write-Info "  atag           # same thing, shorter"
  }
}
