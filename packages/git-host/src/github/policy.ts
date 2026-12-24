import crypto from "node:crypto";

const INVISIBLE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const COMBINING_RE = /\p{M}/gu;

/**
 * Normalizes a repository path segment against Unicode NFKC, combining marks,
 * zero-width/invisible characters, trailing dots/spaces, and case folding so
 * obfuscated paths like `.GitHub/` or `.gi\u200bthub/` are rejected.
 */
export function isGithubWorkflowPath(filePath: string): boolean {
  const cleaned = filePath.replace(/^\/+/, "").replace(/\\/g, "/");
  const firstSegment = cleaned.split("/", 1)[0] ?? "";
  const normalized = firstSegment
    .normalize("NFKC")
    .replace(COMBINING_RE, "")
    .replace(INVISIBLE_RE, "")
    .replace(/[. ]+$/g, "")
    .toLowerCase();
  return normalized === ".github";
}

export interface SecretFingerprint {
  label: string;
  prefix: string;
  byteLength: number;
  sha256: string;
}

export function fingerprintSecret(label: string, value: string): SecretFingerprint {
  const buf = Buffer.from(value, "utf8");
  return {
    label,
    prefix: Array.from(value).slice(0, 6).join(""),
    byteLength: buf.byteLength,
    sha256: crypto.createHash("sha256").update(buf).digest("hex"),
  };
}

const SECRET_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "anthropic_key", regex: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { label: "openai_key", regex: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/ },
  { label: "github_pat", regex: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
  { label: "google_api_key", regex: /\bAIza[0-9A-Za-z_-]{30,}/ },
  { label: "factory_llm_token", regex: /\bfactory_llm_[A-Za-z0-9_.-]{16,}/ },
  { label: "private_key", regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

export function scanSecrets(
  text: string,
  extraLiterals: ReadonlyArray<{ label: string; value: string }> = [],
  fingerprints: readonly SecretFingerprint[] = [],
): string[] {
  const hits: string[] = [];
  for (const pat of SECRET_PATTERNS) {
    if (pat.regex.test(text)) hits.push(pat.label);
  }
  for (const lit of extraLiterals) {
    if (lit.value && lit.value.length >= 8 && text.includes(lit.value)) {
      hits.push(lit.label);
    }
  }
  for (const fp of fingerprints) {
    let idx = 0;
    while ((idx = text.indexOf(fp.prefix, idx)) !== -1) {
      const candidate = Buffer.from(text.slice(idx), "utf8").subarray(0, fp.byteLength);
      if (candidate.byteLength === fp.byteLength) {
        const digest = crypto.createHash("sha256").update(candidate).digest("hex");
        if (digest === fp.sha256) {
          hits.push(fp.label);
          break;
        }
      }
      idx += 1;
    }
  }
  return [...new Set(hits)];
}

export function sanitizePrText(rawTitle: string, rawBody: string): { title: string; body: string } {
  const title = rawTitle
    .replace(/[\r\n]+/g, " ")
    .replace(INVISIBLE_RE, "")
    .trim()
    .slice(0, 240);

  const neutralized = rawBody
    .replace(/@([A-Za-z0-9-]+)/g, "@\u200b$1")
    .replace(/\b(fix(?:e[sd])?|close[sd]?|resolve[sd]?)(\s+#\d+)/gi, "$1\u200b$2");

  const body = `> _Automated pull request authored by Software Factory agent._\n\n${neutralized.trim()}`;
  return { title, body };
}
