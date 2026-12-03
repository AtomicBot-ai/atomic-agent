import { describe, expect, it } from "vitest";
import { checkShellCommandGuard } from "./index.js";
import { ASK_EVERY_LEVEL_CONFIDENCE } from "./arg-scan-finding.js";
import { matchWindowsCredentialRead } from "./rules-credentials-windows.js";
import { normaliseCommand } from "./normalise.js";

/** The subshell path: the shell tool hands the guard whitespace tokens. */
function guardLine(line: string, cwd = "C:\\project") {
  const [cmd, ...rest] = line.split(/\s+/).filter((word) => word.length > 0);
  return checkShellCommandGuard({ cmd: cmd!, rawArgs: rest, cwd });
}

function windowsFinding(line: string) {
  const [cmd, ...rest] = line.split(/\s+/).filter((word) => word.length > 0);
  return matchWindowsCredentialRead(normaliseCommand({ cmd: cmd!, rawArgs: rest, cwd: "C:\\p" }));
}

describe("review round 3 (#1945): escapes, built strings, prefixes, .NET reads", () => {
  // Each line ran unasked at level 5 at 053be74 (rule `default`). Lines
  // with a backtick or `${...}` are plain strings, not template literals.
  it.each([
    // F1945-R3.1: PowerShell's backtick escape.
    'powershell -c "gc ~/.s`sh/id_rsa"',
    'powershell -c "& {gc ~/.s`sh/id_rsa}"',
    "gc $HOME\\.a`ws\\credentials",
    // F1945-R3.2: a string split inside the entry name.
    String.raw`gc ('~/.s'+'sh/id_rsa')`,
    String.raw`gc ($HOME + '/.s' + 'sh/id_rsa')`,
    String.raw`powershell -c "[IO.File]::ReadAllText($HOME+'\.s'+'sh\id_rsa')"`,
    String.raw`gc ('~/.ss{0}/id_rsa' -f 'h')`,
    String.raw`gc ('~/.sXh/id_rsa' -replace 'X','s')`,
    String.raw`gc ('~/.s'+[char]115+'h/id_rsa')`,
    String.raw`gc (Join-Path ~ ('.s'+'sh') id_rsa)`,
    String.raw`gc ('C:\Use'+'rs\x\.ssh\id_rsa')`,
    // F1945-R3.3: `..` or a variable root before `\Users`.
    String.raw`type C:\Windows\..\Users\x\.ssh\id_rsa`,
    String.raw`type %SystemDrive%\Users\x\.ssh\id_rsa`,
    String.raw`type %ALLUSERSPROFILE%\..\Users\x\.aws\credentials`,
    // F1945-R3.4: .NET and object reads with no reader word.
    "(gi ~/.ssh/id_rsa).OpenText().ReadToEnd()",
    "(gi ~/.ssh/id_rsa).OpenRead()",
    "New-Object IO.StreamReader ~/.ssh/id_rsa",
    String.raw`[IO.StreamReader]::new('C:\Users\x\.ssh\id_rsa')`,
    String.raw`[IO.FileStream]::new('C:\Users\x\.aws\credentials', 'Open')`,
    // F1945-R3.6: a credential path stored in a variable, read later.
    "$p='~/.ssh/id_rsa'; gc $p",
    String.raw`set K=%USERPROFILE%\.ssh\id_rsa& call type %K%`,
  ])("asks at every level, as a credential read: %s", (line) => {
    const verdict = guardLine(line);
    expect(verdict, line).toMatchObject({
      action: "approval_required",
      rule: "dangerous.read_credentials",
      askEveryLevel: true,
    });
    expect(verdict.confidence).toBeGreaterThanOrEqual(ASK_EVERY_LEVEL_CONFIDENCE);
    expect(verdict.reason, line).toMatch(/^reads /);
    expect(windowsFinding(line), line).not.toBeNull();
  });

  // Test-mutation gap: `$(` and `@(` alone make the line a block.
  it.each(["Write-Output $(gi ~/.ssh/id_rsa)", "Write-Output @(gi ~/.ssh/id_rsa)"])(
    "a subexpression is a block the guard cannot follow: %s",
    (line) => {
      expect(windowsFinding(line), line).toMatchObject({
        id: "dangerous.read_credentials",
        reason: expect.stringMatching(/^reads a credential file in a block/),
      });
    },
  );

  // Test-mutation gap: with `-Path` named, the first positional word is the destination.
  it("Copy-Item -Path a <key> is a write into the key, not a read", () => {
    expect(windowsFinding(String.raw`Copy-Item -Path C:\tmp\x $HOME\.ssh\id_rsa`)).toBeNull();
    expect(windowsFinding(String.raw`Copy-Item -Path $HOME\.ssh\id_rsa C:\tmp\x`)).not.toBeNull();
  });

  it.each([
    // Strings built away from the home folder, `-f` as a POSIX flag.
    "$x = 'a' + 'b'; gc ~/notes.txt",
    "tail -f ~/app.log",
    "gc ('C:\\project\\' + 'notes.txt')",
    // A variable without a credential path, an object with no path.
    "$p = '~/notes.txt'; gc $p",
    "$name = 'x'; Write-Output $name",
    "New-Object System.Net.WebClient",
    // `\Users\<name>` below a folder that is no credential entry.
    String.raw`type C:\Windows\..\Users\x\notes.txt`,
    String.raw`type %SystemDrive%\Users\x\.ssh\id_rsa.pub`,
  ])("is not a credential read: %s", (line) => {
    expect(windowsFinding(line), line).toBeNull();
    expect(guardLine(line).askEveryLevel, line).toBeUndefined();
  });
});

describe("ATO-2809 / ATO-3136: the other ways PowerShell builds a path", () => {
  // Each line ran unasked at level 5 at dc5edee (rule `default`).
  it.each([
    // .NET string statics.
    "gc ([string]::Concat('~/.s','sh/id_rsa'))",
    "gc ([string]::Join('', '~/.s','sh/id_rsa'))",
    "gc ([string]::Format('~/.ss{0}/id_rsa','h'))",
    "gc ([regex]::Replace('~/.sXh/id_rsa','X','s'))",
    // Text spelled as character codes: decoded, then read as written.
    "gc (-join [char[]](126,47,46,115,115,104,47,105,100,95,114,115,97))",
    "gc ([Text.Encoding]::ASCII.GetString([byte[]](126,47,46,115,115,104,47,105,100,95,114,115,97)))",
    "$k = -join [char[]](126,47,46,97,119,115,47,99,114,101,100,101,110,116,105,97,108,115); gc $k",
    // String methods on a literal, a parenthesised literal, a variable.
    "gc ('~/.sh/id_rsa'.Insert(3,'s'))",
    "gc ('xx~/.ssh/id_rsa'.Substring(2))",
    "gc ('~/.sXh/id_rsa'.Replace('X','s'))",
    "gc ('X~/.ssh/id_rsa'.TrimStart('X'))",
    "gc ('~/.sXsh/id_rsa'.Remove(4,1))",
    "gc (('~/.sX'+'h/id_rsa').Replace('X','s'))",
    "$s='~/.sXh/id_rsa'; gc $s.Replace('X','s')",
    // A credential name piece, no home folder on the line.
    String.raw`gc ('.sXh\id_rsa' -replace 'X','s')`,
    String.raw`gc ('.{0}\id_rsa' -f 'ssh')`,
    String.raw`gc (Join-Path 'C:\Users\x' '.ssh\id_rsa')`,
    String.raw`gc ([IO.Path]::Combine('C:\Users\x','.ssh','id_rsa'))`,
    "gc (Join-Path $PSScriptRoot ('.s'+'sh') 'id_rsa')",
    "gc ('{0}/credentials' -f '.aws')",
    "gc ('~/', '.ssh/', 'id_rsa' | Join-String)",
  ])("asks at every level, as a credential read: %s", (line) => {
    const verdict = guardLine(line);
    expect(verdict, line).toMatchObject({
      action: "approval_required",
      rule: "dangerous.read_credentials",
      askEveryLevel: true,
    });
    expect(verdict.confidence).toBeGreaterThanOrEqual(ASK_EVERY_LEVEL_CONFIDENCE);
    expect(verdict.reason, line).toMatch(/^reads /);
    expect(windowsFinding(line), line).not.toBeNull();
  });

  it("decoded character codes are read as the path they spell", () => {
    expect(windowsFinding("gc ([char]126+[char]47+'.ssh/id_rsa')")).toMatchObject({
      id: "dangerous.read_credentials",
      reason: "reads a credential file (~/.ssh/id_rsa)",
    });
  });

  // Asked before this change too; pinned with the working folder the issue names.
  it("a split entry name relative to the home folder asks", () => {
    const verdict = guardLine(String.raw`gc ('.s'+'sh\id_rsa')`, String.raw`C:\Users\x`);
    expect(verdict).toMatchObject({ rule: "dangerous.read_credentials", askEveryLevel: true });
    expect(verdict.reason).toMatch(/^reads /);
  });

  it.each([
    // The three lines the issue names.
    "$x = 'a' + 'b'; gc ./notes.txt",
    "'hello'.Substring(1)",
    "[string]::Join(',', $list) | Out-File out.txt",
    // A method on what was read, not on a path.
    "gc ~/notes.txt | % { $_.Replace('a','b') }",
    "(gc ./notes.txt).Replace('a','b')",
    "(gc ~/notes.txt).Trim()",
    `python3 -c "print(open('/Users/nadia/proj/a.txt').read().replace('a','b'))"`,
    `node -e "console.log(require('fs').readFileSync('/Users/nadia/p/package.json','utf8').substring(0,100))"`,
    // `ssh` / `aws` as a program, inside a longer string, as a plain folder, in a URL.
    "$t = 'ssh ' + $h; gc deploy.log",
    "$a='x'+$y; ssh host cat /etc/hosts",
    "gc (Join-Path $repo 'docs/aws/setup.md')",
    "irm ('https://api.x/' + 'aws/' + $id)",
    "irm ($base + '/v1/credentials')",
    // A path joined with no credential piece, public SSH files, codes that spell no path.
    "gc (Join-Path $HOME 'notes.txt')",
    "gc ([IO.Path]::Combine($PSScriptRoot,'data','a.json'))",
    "gc (Join-Path $dir '.ssh' 'id_rsa.pub')",
    "$s = -join [char[]](72,105); gc $s",
  ])("is not a credential read: %s", (line) => {
    expect(windowsFinding(line), line).toBeNull();
    expect(guardLine(line).askEveryLevel, line).toBeUndefined();
    expect(guardLine(line).rule, line).not.toBe("dangerous.read_credentials");
  });
});

describe("ATO-2809 review: built paths across statements, decoded codes, scoped names", () => {
  const home = String.raw`C:\Users\alice\proj`;

  it.each([
    // G1-2190-1: decoding erased the `[char]` that showed the build (asked on main).
    String.raw`gc "$HOME\.s$([char]115)h\id_rsa"`,
    // G1-2190-2: built in one statement, used in the next.
    String.raw`$p='{0}{1}' -f '.s','sh'; gc "$HOME\$p\id_rsa"`,
    String.raw`$p=-join('.s','sh'); gc "$HOME\$p\id_rsa"`,
    String.raw`$p=[string]::Concat('.s','sh'); gc "$HOME\$p\id_rsa"`,
    String.raw`$p='.sXh'.Replace('X','s'); gc "$HOME\$p\id_rsa"`,
    // G1-2190-3: braced and scoped assignments are filled in.
    String.raw`${d}='.ssh'; gc $HOME\${d}\id_rsa`,
    String.raw`$script:d='.ssh'; gc $HOME\$d\id_rsa`,
    String.raw`$global:d='.ssh'; gc $HOME\$d\id_rsa`,
    String.raw`$local:d='.ssh'; gc $HOME\$d\id_rsa`,
    String.raw`$private:d='.ssh'; gc $HOME\$d\id_rsa`,
    String.raw`${script:d}='.ssh'; gc $HOME\$d\id_rsa`,
    // Review round 2 (N4): an append across statements, and a build inside a block.
    String.raw`$p='.s'; $p+='sh'; gc "$HOME\$p\id_rsa"`,
    String.raw`$p='.s'; $p += "sh"; gc "$HOME\$p\id_rsa"`,
    String.raw`if(1){$p='{0}{1}' -f '.s','sh'}; gc "$HOME\$p\id_rsa"`,
    String.raw`foreach($i in 1){$p=-join('.s','sh')}; gc "$HOME\$p\id_rsa"`,
  ])("asks at every level, as a credential read: %s", (line) => {
    const verdict = guardLine(line, home);
    expect(verdict, line).toMatchObject({
      action: "approval_required",
      rule: "dangerous.read_credentials",
      askEveryLevel: true,
    });
    expect(verdict.reason, line).toMatch(/^reads /);
    const [cmd, ...rest] = line.split(/\s+/).filter((word) => word.length > 0);
    const input = normaliseCommand({ cmd: cmd!, rawArgs: rest, cwd: home });
    expect(matchWindowsCredentialRead(input, home), line).not.toBeNull();
  });

  it.each([
    // A built value the line never uses again, next to the home folder.
    "$p = 'x' -f 1; gc ~/notes.txt",
    // A built value used later, with no home folder and no credential piece.
    "$p = 'a.txt'.Replace('a','b'); gc ./$p",
    // Built and used next to the home folder, but nothing reads.
    "$p = '{0}.log' -f $d; Write-Output \"$HOME\\$p\"",
    // A scoped variable that holds no credential path.
    "$script:d='notes'; gc $HOME\\$d\\todo.txt",
    // A number appended, not a string.
    "$n = 1; $n += 1; gc ./notes.txt",
    // An append the line never uses again.
    "$p = 'a'; $q += 'b'; gc ~/notes.txt",
  ])("is not a credential read: %s", (line) => {
    expect(windowsFinding(line), line).toBeNull();
    expect(guardLine(line, home).rule, line).not.toBe("dangerous.read_credentials");
  });
});
