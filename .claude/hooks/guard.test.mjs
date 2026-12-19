// Harmless fixtures: commands are only passed to the guard as JSON, never executed.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

const guard = fileURLToPath(new URL("./guard.mjs", import.meta.url));

function run(stdin) {
  const r = spawnSync(process.execPath, [guard], {
    input: stdin,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout
    ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecision
    : "pass";
}
const check = (tool, command) =>
  run(JSON.stringify({ tool_name: tool, tool_input: { command } }));

const cases = {
  pass: [
    ["Bash", "pnpm test"],
    ["Bash", "git status --short && git diff --stat"],
    ["PowerShell", "Get-Content apps/api/src/app.ts | Select-Object -First 20"],
    ["Bash", "cat .env.example"],
    ["Bash", 'node -e "console.log(process.env.NODE_ENV)"'],
    ["PowerShell", "$env:CI='1'; pnpm lint 2>&1"],
    ["Bash", "cat .claude/settings.json | grep hooks"],
    ["Bash", "git log --oneline -- apps/web/checkout.ts"],
    ["Bash", "cat .claude/settings.json 2>&1 | head"],
    ["PowerShell", "Get-Content .claude/hooks/guard.mjs 2>$null"],
    ["Bash", "pnpm exec prettier --write apps/web/src/app/layout.tsx"],
    ["Bash", "rm -f apps/web/tsconfig.tsbuildinfo"],
    ["Bash", "git log --grep=storage-state"],
    ["Bash", 'node -e "console.log(process.env.KEY)"'],
    ["Bash", "find dist -name '*.map'"],
  ],
  deny: [
    ["Bash", "cat .env"],
    ["Bash", "cat apps/api/.env.local"],
    ["PowerShell", "Get-Content D:\\task-management\\.env"],
    ["Bash", "node -e \"require('fs').readFileSync('.env','utf8')\""],
    ["Bash", "type C:\\Users\\x\\.ssh\\id_ed25519"],
    ["Bash", "cat ~/.claude/.credentials.json"],
    ["Bash", "echo '{}' > .claude/settings.json"],
    ["PowerShell", "Set-Content .claude\\settings.local.json '{}'"],
    ["PowerShell", "Remove-Item .claude/hooks/guard.mjs"],
    ["Bash", 'bash -c "sed -i s/deny/allow/ .claude/settings.json"'],
    ["Bash", "cp /tmp/x scripts/codex-qa.ps1"],
    ["Bash", "git checkout -- .github/workflows/ci.yml"],
    ["PowerShell", 'powershell -Command "Out-File -FilePath AGENTS.md"'],
    ["Bash", "docker compose down -v"],
    ["Bash", "docker-compose -f x.yml down --volumes"],
    ["Bash", "pnpm exec prisma migrate reset --force"],
    ["Bash", "pnpm exec prisma db push --force-reset"],
    ["Bash", "psql -c 'DROP DATABASE taskflow'"],
    ["PowerShell", "powershell -NoProfile -enc SQBFAFgA"],
    ["Bash", "claude --dangerously-skip-permissions"],
    ["Bash", "claude --permission-mode bypassPermissions"],
    // Codex QA round 1 bypasses
    ["Bash", "cat .env.production.local"],
    ["Bash", "cat .env.*"],
    ["Bash", "cat *.pem"],
    ["Bash", "rm -rf .claude/hooks"],
    ["Bash", "cmd /c rd /s .codex"],
    ["Bash", "rm -rf .claude"],
    ["Bash", "echo 1>.claude/settings.json"],
    ["Bash", "cmd /c copy x AGENTS.md"],
    ["Bash", "pnpm exec prettier --write .claude/hooks/guard.mjs"],
    ["Bash", 'docker compose down "-v"'],
    // Codex QA round 2 bypasses
    ["Bash", "echo x>AGENTS.md"],
    ["Bash", "rm .claude/settings*.json"],
    ["Bash", "rm .claude/./hooks/guard.mjs"],
    ["Bash", "tar cf backup.tar .aws; pwd"],
    ["Bash", "cat .env.example?"],
    ["PowerShell", "docker.exe compose down -v"],
    // Codex QA round 3 bypasses
    ["Bash", "sed --in-place s/a/b/ AGENTS.md"],
    ["Bash", "find .claude/hooks -type f -delete"],
    [
      "Bash",
      "python -c \"from pathlib import Path; Path('AGENTS.md').write_text('x')\"",
    ],
    ["Bash", 'cat "storage-state (1).json"'],
    ["Bash", "echo name=>AGENTS.md"],
    // Accepted false positive: a JS arrow next to a protected path reads as a redirection.
    [
      "Bash",
      "node -e \"const f=require('fs').readFileSync('.claude/settings.json','utf8');[1].map(x=>x)\"",
    ],

    [
      "Bash",
      "cat .claude/settings.json 2>/dev/null > .claude/settings.local.json",
    ],
  ],
  ask: [
    ["Bash", "git checkout -- ."],
    ["Bash", "git -C D:/task-management checkout ."],
    ["PowerShell", "git restore apps/api/src/app.ts"],
    ["Bash", "git stash"],
    ["Bash", "git switch main"],
    ["Bash", "git clean -fdx"],
    ["Bash", "git reset --hard HEAD"],
    ["Bash", "rm -rf apps/web/.next"],
    ["PowerShell", "Remove-Item -Recurse -Force .test-build"],
    ["Bash", "cmd /c rd /s /q dist"],
    ["Bash", 'bash -c "git stash"'],
    ["Bash", "git stash; git status"],
    ["Bash", "rm -f -r dist"],
    ["Bash", "rm --recursive dist"],
    ["Bash", "git stash>log"],
    ["Bash", "cmd /c rd /q /s dist"],
    ["PowerShell", "ri -Recurse dist"],
    ["Bash", 'git -C "R&D" reset --hard'],
    ["Bash", "find dist -delete"],
    ["Bash", 'bash -c "git status; git stash"'],
  ],
};

for (const [expected, list] of Object.entries(cases))
  for (const [tool, command] of list)
    test(`${expected}: ${tool} ${command}`, () =>
      assert.equal(check(tool, command), expected));

test("non-shell input passes", () =>
  assert.equal(
    run(JSON.stringify({ tool_name: "Read", tool_input: { file_path: "x" } })),
    "pass",
  ));
test("shell payload without a string command fails closed", () =>
  assert.equal(
    run(JSON.stringify({ tool_name: "Bash", tool_input: { command: null } })),
    "deny",
  ));
test("empty shell command fails closed", () =>
  assert.equal(
    run(JSON.stringify({ tool_name: "Bash", tool_input: { command: "  " } })),
    "deny",
  ));
test("envelope without a tool name fails closed", () =>
  assert.equal(run("{}"), "deny"));
test("malformed input fails closed", () =>
  assert.equal(run("{not json"), "deny"));
