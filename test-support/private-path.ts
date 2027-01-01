import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";

// POSIX modes do not represent NTFS permissions. Check actual ACLs on the
// disposable Windows files, including inherited allow rules. A permissive
// parent must fail this check, even if the program requested mode 0600.
export function assertPrivatePath(path:string, mode:0o600|0o700) {
  const stat=statSync(path);
  assert(mode===0o700 ? stat.isDirectory() : stat.isFile());
  if(process.platform!=="win32") {
    assert.equal(stat.mode & 0o777,mode);
    return;
  }
  const command=String.raw`
    $ErrorActionPreference = 'Stop'
    $target = $env:ATOMIC_FIXTURE_PATH
    $acl = if ([System.IO.Directory]::Exists($target)) {
      [System.IO.Directory]::GetAccessControl($target)
    } else {
      [System.IO.File]::GetAccessControl($target)
    }
    $me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $system = 'S-1-5-18'
    $admins = 'S-1-5-32-544'
    $owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value
    if ($owner -notin @($me, $admins)) { throw 'Unexpected owner' }
    $mine = $false
    foreach ($rule in $acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])) {
      if ($rule.AccessControlType -ne 'Allow') { continue }
      if ($rule.PropagationFlags -band [System.Security.AccessControl.PropagationFlags]::InheritOnly) { continue }
      $id = $rule.IdentityReference.Value
      if ($id -notin @($me,$system,$admins)) { throw 'Unexpected allow rule' }
      if ($id -eq $me -and ($rule.FileSystemRights -band [System.Security.AccessControl.FileSystemRights]::ReadData)) { $mine = $true }
    }
    if (!$mine) { throw 'Missing grant for the current user' }
    'private'
  `;
  const powershell=join(process.env.SystemRoot!,"System32","WindowsPowerShell","v1.0","powershell.exe");
  const reply=execFileSync(powershell,["-NoLogo","-NoProfile","-NonInteractive","-Command",command],{
    windowsHide:true,timeout:20000,encoding:"utf8",env:{...process.env,ATOMIC_FIXTURE_PATH:path},
  });
  assert.equal(reply.trim(),"private");
}
