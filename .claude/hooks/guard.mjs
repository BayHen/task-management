// PreToolUse guard for Bash and PowerShell commands.
// Pattern matching over the whole command string (nested shells included): a second layer, not a sandbox.
import { readFileSync } from "node:fs";

// Commands are matched after quotes become spaces, so `END` marks the end of an argument.
const END = String.raw`(?=[\s;|&)<>]|$)`;
const SECRET = new RegExp(
  String.raw`(^|[^\w.])\.env(?!\.example${END})[\w.*?-]*|[\w*-](?<!\benv)\.(pem|key)(?![\w.])|\.credentials\.json|\.codex\/auth\.json|\.npmrc|storage-state[^;|&]*\.json|storage-state[\w.*?-]*\*|(^|[^\w])\.(ssh|aws|taskflow)(?![\w-])|session-private|recovery-private-|taskflow-settings-backups`,
);
const PROTECTED = new RegExp(
  String.raw`\.claude\/(settings[\w.*?-]*|hooks)(?![\w-])|(^|[^\w.])\.claude\/?${END}|managed-settings|scripts\/codex-qa\.ps1|\.github\/workflows(?![\w-])|(^|[^\w.])\.github\/?${END}|(^|[^\w.])\.codex(?![\w-])|(^|[^\w.-])(claude|agents)\.md`,
);
// Redirections that cannot write a file (2>&1, >/dev/null, >$null, >nul) are removed before WRITE runs.
const HARMLESS_REDIRECT = /\d?>\s*(&\d|\/dev\/null|\$null|nul)(?![\w/])/g;
const WRITE = new RegExp(
  String.raw`>|\b(set-content|add-content|out-file|clear-content|new-item|remove-item|move-item|copy-item|rename-item|sc|ac|ni|ri|del|erase|rm|rmdir|rd|mv|cp|copy|xcopy|robocopy|move|ren|tee|truncate|ln|unlink|rimraf)\b|sed\b[^|;&]*\s(-[a-z]*i|--in-place)|\bfind\b[^|;&]*\s(-delete|-exec\s+(rm|del))|write_text|write_bytes|os\.remove|shutil\.|rmtree|open\([^)]*,\s*[wax]|perl\s+-[a-z]*i|--write\b|--fix\b|writefile|appendfile|rmsync|unlinksync|renamesync|copyfile|writealltext|\bgit\b[^|;&]*\s(checkout|restore|reset|stash|clean|apply|am|mv|rm)${END}`,
);
const DENY = [
  [
    /\bdocker(\.exe)?(-|\s+)compose\b[^|;&]*\bdown\b[^|;&]*(\s-v\b|--volumes)/,
    "Never remove Docker volumes (AGENTS.md).",
  ],
  [
    /\bmigrate\s+reset\b|--force-reset\b|\bdrop\s+(database|schema)\b/,
    "Never reset or drop a database (AGENTS.md).",
  ],
  [
    /\b(powershell|pwsh)(\.exe)?\b[^|;]*\s-(e|ec|enc|encodedcommand)\s/,
    "Encoded PowerShell commands hide what runs.",
  ],
  [
    /--dangerously-skip-permissions|bypasspermissions|--permission-mode\s+bypass/,
    "Bypass permissions mode is disabled.",
  ],
];
const ASK = [
  [
    new RegExp(
      String.raw`\bgit\b[^|;&]*\s(checkout|restore|switch|stash|clean)${END}|\bgit\b[^|;&]*\sreset\b[^|;&]*--hard`,
    ),
    "Can discard the owner's uncommitted changes.",
  ],
  [
    new RegExp(
      String.raw`\brm\b[^|;&]*\s(-[a-z]*r[a-z]*|--recursive)${END}|\b(remove-item|ri|rm|del|erase|rmdir|rd)\b[^|;&]*\s(-r(ecurse)?\b|\/s\b)|\bfind\b[^|;&]*\s(-delete|-exec\s+(rm|del))|\brimraf\b|rmtree|recursive\s*:\s*true`,
    ),
    "Recursive delete.",
  ],
];

function decide(input) {
  const raw = input?.tool_input?.command;
  const tool = input?.tool_name;
  if (typeof tool !== "string")
    return ["deny", "Hook input has no tool name (fail closed)."];
  if (typeof raw !== "string")
    return /^(bash|powershell)$/i.test(tool)
      ? ["deny", "Shell command is missing or not a string (fail closed)."]
      : null;
  if (!raw.trim()) return ["deny", "Empty shell command (fail closed)."];
  const path = raw
    .replace(/\\+/g, "/")
    .replace(/\/(\.\/)+/g, "/")
    .replace(/\/{2,}/g, "/")
    .toLowerCase();
  // Separators inside quotes may be literal (`-C "R&D"`) or real (`bash -c "a; b"`): check both readings, strictest wins.
  const readings = [
    path.replace(/['"`]/g, " "),
    path.replace(
      /(["'`])(.*?)\1/g,
      (_, q, inner) => ` ${inner.replace(/[;|&<>]/g, "_")} `,
    ),
  ].map(classify);
  return (
    readings.find((r) => r?.[0] === "deny") ?? readings.find(Boolean) ?? null
  );
}

function classify(cmd) {
  if (SECRET.test(cmd))
    return ["deny", "Command references a secret or credential file."];
  if (PROTECTED.test(cmd) && WRITE.test(cmd.replace(HARMLESS_REDIRECT, " ")))
    return [
      "deny",
      "Shell writes to security config, hooks, QA script, workflows or agent instructions are blocked; use Edit so the owner is asked.",
    ];
  for (const [re, why] of DENY) if (re.test(cmd)) return ["deny", why];
  for (const [re, why] of ASK) if (re.test(cmd)) return ["ask", why];
  return null;
}

function emit([decision, reason]) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: decision,
        permissionDecisionReason: `guard: ${reason}`,
      },
    }),
  );
}

let result;
try {
  result = decide(JSON.parse(readFileSync(0, "utf8")));
} catch {
  result = ["deny", "Guard could not parse the tool input (fail closed)."];
}
if (result) emit(result);
