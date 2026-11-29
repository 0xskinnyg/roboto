export interface AuthNeed {
  service: string;
  /** The exact command the owner can run, or the export line with a placeholder. Never a real secret. */
  command: string;
  envVar?: string;
}

/** Masks token-looking strings and values after `KEY=` / `Bearer`. Use before text reaches a reason or the ledger. */
export function redactSecrets(text: string): string {
  return text
    .replace(/\b(sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{20,})/g, "[redacted]")
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "[redacted]")
    .replace(/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, "[redacted]")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]")
    .replace(
      /\b([A-Z][A-Z0-9_]*(?:TOKEN|SECRET|KEY|PASSWORD|PASSWD)[A-Z0-9_]*)\s*[=:]\s*["']?[^\s"']{4,}/g,
      "$1=[redacted]",
    );
}

const AUTH_WORDS =
  "(?:not (?:logged|signed) in|unauthori[sz]ed|unauthenticated|authentication (?:failed|required|error)|invalid (?:api[ _-]?key|token|credentials)|bad credentials|credentials? (?:not found|expired|required)|no credentials|expired token|token (?:is )?(?:expired|invalid)|permission denied|access denied|forbidden|\\b40[13]\\b)";

interface Rule {
  test: RegExp;
  need: AuthNeed;
}

const RULES: Rule[] = [
  {
    test: /vercel[\s\S]{0,200}?(?:no existing credentials|not logged in|please log ?in|invalid token|token is not valid|unauthori[sz]ed|forbidden|(?:HTTP\s+40[13]\b|\b40[13]\s+(?:Unauthorized|Forbidden)|status(?: code)?:?\s*40[13]\b))|(?:no existing credentials|invalid token)[\s\S]{0,200}?vercel/i,
    need: { service: "Vercel", command: "vercel login", envVar: "VERCEL_TOKEN" },
  },
  {
    test: /ExpiredToken|InvalidClientTokenId|UnrecognizedClientException|SignatureDoesNotMatch|Unable to locate credentials|NoCredentialProviders|could not load credentials|aws[\s\S]{0,200}?(?:not authorized|AccessDenied|token (?:has )?expired|sso session)/i,
    need: { service: "AWS", command: "aws sso login", envVar: "AWS_ACCESS_KEY_ID" },
  },
  {
    test: /Bad credentials|gh auth login|You are not logged into any GitHub hosts|HTTP 40[13][\s\S]{0,100}?github|github[\s\S]{0,200}?(?:authentication failed|bad credentials|requires authentication|(?:HTTP\s+40[13]\b|\b40[13]\s+(?:Unauthorized|Forbidden)|status(?: code)?:?\s*40[13]\b))|could not read Username for 'https:\/\/github\.com'/i,
    need: { service: "GitHub", command: "gh auth login", envVar: "GH_TOKEN" },
  },
  {
    test: /ANTHROPIC_API_KEY[^\n]{0,80}?(?:not set|missing|invalid|required)|anthropic[\s\S]{0,200}?(?:authentication_error|invalid x-api-key|invalid api key|unauthori[sz]ed|HTTP\s+401\b|\b401\s+Unauthorized|status(?: code)?:?\s*401\b|not logged in|please run \/login)|invalid x-api-key|authentication_error|please run \/login/i,
    need: { service: "Anthropic", command: "claude login", envVar: "ANTHROPIC_API_KEY" },
  },
  {
    test: new RegExp(
      `(?:http[^\\n]{0,20}|status(?: code)?:?\\s*|error:?\\s*|\\b)(?:401\\s+unauthori[sz]ed|403\\s+forbidden|unauthori[sz]ed\\s*\\(?401|forbidden\\s*\\(?403)|not (?:logged|signed) in|authentication (?:failed|required)|invalid (?:api[ _-]?key|credentials)|http(?:\\s+status)?\\s*:?\\s*40[13]\\b|status(?: code)?\\s*:?\\s*40[13]\\b`,
      "i",
    ),
    need: { service: "the command's service", command: "log in with the service's CLI (for example `<tool> login`)" },
  },
];

/**
 * Looks for authentication failures in command output. Returns what the owner must provide, or null.
 * The result only holds fixed names and commands, never text from the output, so no secret can leak.
 */
export function detectAuthError(text: string): AuthNeed | null {
  // Rules run on the raw text, so a redacted value cannot hide failure wording. The result holds fixed strings only.
  for (const rule of RULES) {
    if (rule.test.test(text)) {
      const { service, command, envVar } = rule.need;
      return envVar ? { service, command, envVar } : { service, command };
    }
  }
  return null;
}

/** Message for the owner. Names the command or variable and never asks for the secret itself. */
export function authRequestMessage(need: AuthNeed): string {
  const alt = need.envVar ? ` or set it in the environment: export ${need.envVar}=...` : "";
  return `${need.service} needs a sign-in. Run \`${need.command}\`${alt}. Do not paste the secret here.`;
}
