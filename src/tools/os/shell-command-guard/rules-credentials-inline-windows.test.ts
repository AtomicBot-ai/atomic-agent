import { describe, expect, it } from "vitest";
import { checkShellCommandGuard } from "./index.js";

/** The subshell path: the shell tool hands the guard whitespace tokens. */
function guardLine(line: string) {
  const [cmd, ...rest] = line.split(/\s+/).filter((word) => word.length > 0);
  return checkShellCommandGuard({ cmd: cmd!, rawArgs: rest, cwd: "C:\\project" });
}

function expectCredentialRead(line: string): void {
  const verdict = guardLine(line);
  expect(verdict, line).toMatchObject({
    action: "approval_required",
    rule: "dangerous.read_credentials",
    askEveryLevel: true,
  });
  expect(verdict.reason, line).toMatch(/^(?:reads|inline code reads) /);
}

describe("ATO-2809 / ATO-3138: a Windows credential path inside python -c / node -e", () => {
  // The spellings the issue names. They asked at dc5edee already; pinned.
  it.each([
    String.raw`python -c "print(open(r'C:\Users\x\.ssh\id_rsa').read())"`,
    String.raw`python -c "open('%USERPROFILE%\\.aws\\credentials').read()"`,
    `node -e "console.log(require('fs').readFileSync('C:/Users/x/.ssh/id_ed25519','utf8'))"`,
    String.raw`powershell -c "python -c \"open($env:USERPROFILE+'\\.ssh\\id_rsa')\""`,
    // Code stuck to its flag.
    String.raw`python -c"print(open(r'C:\Users\x\.ssh\id_rsa').read())"`,
  ])("asks with a read reason: %s", (line) => {
    expectCredentialRead(line);
    expect(guardLine(line).reason, line).toMatch(/^reads /);
  });

  // Each line ran unasked at level 5 at dc5edee (rule `default`).
  it.each([
    // `node -p` and `php -r` are code flags too.
    String.raw`node -p "require('fs').readFileSync('C:\\Users\\x\\.ssh\\id_rsa','utf8')"`,
    String.raw`php -r "echo file_get_contents('C:\\Users\\x\\.aws\\credentials');"`,
    // The path comes after a `;` inside the code.
    String.raw`python -c "import os; os.chdir('x'); print(open('C:\\Users\\x\\.kube\\config').read())"`,
    String.raw`python -c "import os;open(os.path.expandvars(r'%APPDATA%\gcloud\credentials.db'))"`,
    String.raw`node -e "const fs=require('fs');console.log(fs.readFileSync('C:/Users/x/AppData/Roaming/gcloud/credentials.db'))"`,
    // The home folder from %HOMEPATH%.
    `python -c "import os;print(open(os.path.join(os.environ['HOMEPATH'],'.ssh','id_rsa')).read())"`,
    String.raw`python -c "import os;print(open(os.environ['HOMEDRIVE']+os.environ['HOMEPATH']+'\\.ssh\\id_rsa').read())"`,
  ])("asks at every level, as a credential read: %s", (line) => {
    expectCredentialRead(line);
  });

  it.each([
    `python -c "print(1)"`,
    `node -e "require('fs').readFileSync('C:/Users/x/.ssh/id_rsa.pub')"`,
    `node -p "process.version"`,
    `python -c "import os;print(os.getcwd())"`,
    `python -c "import os; print(open('C:\\\\Users\\\\x\\\\Documents\\\\notes.txt').read())"`,
    `python -c "import os;print(os.environ['HOMEPATH'])"`,
    `php -r "echo 1;"`,
  ])("is not a credential read: %s", (line) => {
    const verdict = guardLine(line);
    expect(verdict.rule, line).not.toBe("dangerous.read_credentials");
    expect(verdict.askEveryLevel, line).toBeUndefined();
  });
});
