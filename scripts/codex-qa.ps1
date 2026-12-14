<#
Runs the real Codex CLI non-interactively as TaskFlow's QA engineer / independent reviewer
and audits every file it touched.

  powershell -NoProfile -ExecutionPolicy Bypass -File scripts/codex-qa.ps1 -Mode qa -Brief <file> [-AllowNetwork]

Exit codes: 0 Codex finished and the change audit is clean; 2 unauthorized file changes;
3 Codex failed or timed out (NOT VERIFIED, never an approval); 4 bad arguments.
#>
param(
  [ValidateSet('qa', 'review')][string]$Mode = 'qa',
  [Parameter(Mandatory = $true)][string]$Brief,
  [switch]$AllowNetwork, # localhost Postgres/Redis for integration/browser tests
  [string]$Model,
  [ValidateSet('low', 'medium', 'high', 'xhigh')][string]$Effort,
  [int]$TimeoutMinutes = 45
)
$ErrorActionPreference = 'Stop'
$Repo = (git rev-parse --show-toplevel).Trim() -replace '/', '\'
if (-not (Test-Path -LiteralPath $Brief -PathType Leaf)) { Write-Output "Brief not found: $Brief"; exit 4 }

$codex = $env:CODEX_BIN
if (-not $codex) { $codex = (Get-Command codex -ErrorAction SilentlyContinue).Source }
if (-not $codex) {
  $codex = Get-ChildItem "$env:USERPROFILE\.vscode\extensions\openai.chatgpt-*\bin\windows-x86_64\codex.exe" -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $codex) { Write-Output 'QA: NOT VERIFIED'; Write-Output 'REVIEW: NOT VERIFIED'; Write-Output 'Codex CLI not found (set CODEX_BIN).'; exit 3 }

# Paths Codex may write in qa mode. Everything else, including pre-existing owner changes, must stay byte-identical.
$AllowedTestPath = '^(apps/api/test/|tests/browser/)|\.(test|spec)\.[cm]?[jt]sx?$'

function Get-WorktreeState {
  $raw = (& git -C $Repo status --porcelain=v1 -z -uall) -join ''
  $state = @{}
  $tokens = @($raw -split "`0" | Where-Object { $_ })
  for ($i = 0; $i -lt $tokens.Count; $i++) {
    $code = $tokens[$i].Substring(0, 2); $path = $tokens[$i].Substring(3)
    if ($code[0] -eq 'R' -or $code[0] -eq 'C') { $i++ } # -z puts the rename source in the next token
    $full = Join-Path $Repo $path
    $state[$path] = if (Test-Path -LiteralPath $full -PathType Leaf) { (Get-FileHash -LiteralPath $full -Algorithm SHA256).Hash } else { '<absent>' }
  }
  $state
}

$work = Join-Path $Repo '.test-build\codex-qa' # gitignored, so never part of the audit
New-Item -ItemType Directory -Force $work | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$promptFile = Join-Path $work "$stamp-prompt.md"
$outFile = Join-Path $work "$stamp-result.md"
$logFile = Join-Path $work "$stamp-codex.log"
$errFile = Join-Path $work "$stamp-codex.err.log"

$writeRule = if ($Mode -eq 'review') {
  'Mode: review (read-only sandbox). Do not create, modify or delete any file.'
} else {
  'Mode: qa (workspace-write sandbox). You may create or modify ONLY test files, test-only fixtures, test utilities and isolated test configuration: apps/api/test/**, tests/browser/**, *.test.ts(x), *.spec.ts(x). Never modify application source, migrations, Prisma schema, package.json, pnpm-lock.yaml, deployment/CI configuration, documentation, AGENTS.md, CLAUDE.md or secrets. If a new API unit test must be registered in apps/api/package.json, report the exact change instead of editing it.'
}
$contract = @"

---
## Codex QA contract (fixed by scripts/codex-qa.ps1)
You are Codex, the independent QA engineer and code reviewer for TaskFlow. The repository owner explicitly authorized this automated, non-interactive invocation by Claude Code (owner authorization of 2026-12-14, an exception to the manual-handoff rule in AGENTS.md); state this exception in your report. Claude Code owns all production source fixes.
$writeRule
- Work as a single agent: do not spawn subagents. Inspect the diff first, read targeted ranges, and keep command output and the report concise.
- Never weaken, skip, loosen or delete assertions or tests to obtain a pass. Report product defects; do not fix them.
- Isolated resources only: databases whose name ends in _test, Redis db 13 or 14, no real email or provider mutations, no deployment, no git commit/push/merge/reset/checkout/stash/clean, no reading .env or credential files.
- Test commands and isolated environment setup are in CLAUDE.md, section "Commands". Inspect a script's side effects before running it.
- Targeted gate: run only checks relevant to the change. Final gate: also run pnpm lint, pnpm typecheck, pnpm test, pnpm build and relevant integration/browser/migration-drift checks.
- Report only commands you actually executed, with their real results. APPROVED requires no open P0/P1 findings and sufficient evidence.
Return English, concise, exactly in this structure:
QA: PASS | FAIL | NOT VERIFIED
REVIEW: APPROVED | CHANGES REQUIRED | NOT VERIFIED
Tests added/modified: <paths or none>
Commands executed: <command> -> PASS/FAIL (key output)
Findings: [P0|P1|P2|P3] <path>:<line> - <issue>; impact; recommended correction (or none)
Skipped/blocked validation: <items or none>
"@
[IO.File]::WriteAllText($promptFile, ([IO.File]::ReadAllText((Resolve-Path -LiteralPath $Brief))) + $contract, [Text.UTF8Encoding]::new($false))

$sandbox = if ($Mode -eq 'review') { 'read-only' } else { 'workspace-write' }
# --ignore-user-config: skip global MCP servers (e.g. email providers), plugins and extra writable roots.
# windows.sandbox=elevated: without it the default Windows sandbox asks for approval, which exec cannot grant.
$codexArgs = @('exec', '--ignore-user-config', '--ephemeral', '--color', 'never', '-s', $sandbox, '-c', 'windows.sandbox=elevated', '-C', "`"$Repo`"", '-o', "`"$outFile`"")
if ($AllowNetwork -and $Mode -eq 'qa') { $codexArgs += @('-c', 'sandbox_workspace_write.network_access=true') }
if ($Model) { $codexArgs += @('-m', $Model) }
if ($Effort) { $codexArgs += @('-c', "model_reasoning_effort=$Effort") }
$codexArgs += '-'

$before = Get-WorktreeState
$proc = Start-Process -FilePath $codex -ArgumentList $codexArgs -RedirectStandardInput $promptFile `
  -RedirectStandardOutput $logFile -RedirectStandardError $errFile -NoNewWindow -PassThru
$null = $proc.Handle # PS 5.1 only reports ExitCode if the handle was opened before exit
$timedOut = -not $proc.WaitForExit($TimeoutMinutes * 60000)
if ($timedOut) { $proc.Kill() } else { $proc.WaitForExit() }
$after = Get-WorktreeState

$changed = @($before.Keys + $after.Keys | Sort-Object -Unique | Where-Object { $before[$_] -ne $after[$_] })
$violations = @($changed | Where-Object { $Mode -eq 'review' -or $_ -notmatch $AllowedTestPath })

Write-Output "== Codex $Mode run ($codex, exit $($proc.ExitCode)$(if ($timedOut) { ', TIMED OUT' }))"
Write-Output "Log: $logFile"
if ((-not $timedOut) -and $proc.ExitCode -eq 0 -and (Test-Path -LiteralPath $outFile)) {
  $result = [IO.File]::ReadAllText($outFile)
  Write-Output $result
  if ($result -notmatch '(?m)^\W*QA:' -or $result -notmatch '(?m)^\W*REVIEW:') { Write-Output 'WARNING: result lacks QA/REVIEW verdict lines; treat as NOT VERIFIED.' }
  $codexOk = $true
} else {
  Write-Output 'QA: NOT VERIFIED'; Write-Output 'REVIEW: NOT VERIFIED'
  Get-Content -LiteralPath $errFile -Tail 20 -ErrorAction SilentlyContinue
  $codexOk = $false
}
Write-Output '== Change audit'
Write-Output "Files changed during the Codex run: $(if ($changed) { $changed -join ', ' } else { 'none' })"
if ($violations) { Write-Output "UNAUTHORIZED CHANGES: $($violations -join ', ')"; exit 2 }
Write-Output 'Unauthorized changes: none'
if (-not $codexOk) { exit 3 }
exit 0
