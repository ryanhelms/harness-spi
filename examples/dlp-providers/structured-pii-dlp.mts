#!/usr/bin/env node
// Reference dlp-sanitizer@0.1 provider implementing structured PII + credential policy scanning and redaction.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExecProviderBase, SpiOperationError, type SpiOperationHandlers } from '../../lib/provider-base.mts';
import type {
  DlpDecision,
  DlpFinding,
  DlpRedactResult,
  DlpSanitizerV01,
  DlpSanitizerV01RedactPayloadParams,
  DlpSanitizerV01ScanPayloadParams,
  DlpScanResult,
  DlpSeverity,
  ExecTransportConfig,
} from '../../lib/types.mts';

interface PiiPolicyRule {
  readonly id: string;
  readonly category: string;
  readonly severity: DlpSeverity;
  readonly pattern: RegExp;
  readonly message: string;
}

const PII_AND_POLICY_RULES: readonly PiiPolicyRule[] = [
  {
    id: 'STRUCT-DLP-PRIVATE-KEY',
    category: 'private-key',
    severity: 'critical',
    pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g,
    message: 'PEM private key material detected in payload.',
  },
  {
    id: 'STRUCT-DLP-AWS-KEY',
    category: 'cloud-credential',
    severity: 'critical',
    pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
    message: 'AWS IAM access key identifier detected.',
  },
  {
    id: 'STRUCT-DLP-GH-TOKEN',
    category: 'api-token',
    severity: 'high',
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/g,
    message: 'GitHub personal or OAuth access token detected.',
  },
  {
    id: 'STRUCT-DLP-BEARER',
    category: 'auth-credential',
    severity: 'high',
    pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/gi,
    message: 'HTTP Bearer authorization token detected.',
  },
  {
    id: 'STRUCT-DLP-US-SSN',
    category: 'pii-government-id',
    severity: 'high',
    pattern: /\b\d{3}-\d{2}-\d{4}\b/g,
    message: 'US Social Security Number pattern detected.',
  },
  {
    id: 'STRUCT-DLP-PAYMENT-PAN',
    category: 'pii-payment',
    severity: 'high',
    pattern: /\b(?:4\d{3}|5[1-5]\d{2}|3[47]\d{2})[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{3,4}\b/g,
    message: 'Payment card primary account number pattern detected.',
  },
  {
    id: 'STRUCT-DLP-EMAIL',
    category: 'pii-contact',
    severity: 'medium',
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    message: 'Email address PII detected under structured egress policy.',
  },
  {
    id: 'STRUCT-DLP-PRIVATE-IPV4',
    category: 'network-internal',
    severity: 'low',
    pattern: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3})\b/g,
    message: 'RFC1918 internal IPv4 address exposed in outbound payload.',
  },
];

const SENSITIVE_STRUCTURED_KEYS: ReadonlySet<string> = new Set([
  'password',
  'passwd',
  'secret',
  'apiKey',
  'api_key',
  'privateKey',
  'private_key',
  'ssn',
  'taxId',
  'accessToken',
  'refreshToken',
  'credentials',
]);

const SEVERITY_ORDER: Readonly<Record<DlpSeverity, number>> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

const SCRIPT_PATH = fileURLToPath(import.meta.url);

interface RedactWalkOutcome {
  readonly value: unknown;
  readonly changed: boolean;
}

function maskTokenPreview(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 8) return '***';
  return `${trimmed.slice(0, 3)}***${trimmed.slice(-2)}`;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function isRedactedPlaceholder(val: unknown, replacement: string): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  return !trimmed || trimmed === '[REDACTED]' || trimmed === '[redacted]' || trimmed === replacement;
}

function scanTextForPiiAndPolicy(text: string, targetPath: string | null, out: DlpFinding[]): void {
  for (const rule of PII_AND_POLICY_RULES) {
    const matcher = new RegExp(rule.pattern.source, rule.pattern.flags.replace('g', ''));
    const match = matcher.exec(text);
    if (!match) continue;
    out.push({
      ruleId: rule.id,
      category: rule.category,
      severity: rule.severity,
      path: targetPath,
      matchPreview: maskTokenPreview(match[0]),
      message: rule.message,
    });
  }
}

function redactTextUsingRules(text: string, replacement: string): string {
  let current = text;
  for (const rule of PII_AND_POLICY_RULES) {
    const flags = rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`;
    current = current.replace(new RegExp(rule.pattern.source, flags), replacement);
  }
  return current;
}

function scanStructuredValue(val: unknown, curPath: string, out: DlpFinding[]): void {
  if (typeof val === 'string') {
    scanTextForPiiAndPolicy(val, curPath, out);
    return;
  }
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i += 1) {
      scanStructuredValue(val[i], `${curPath}[${i}]`, out);
    }
    return;
  }
  if (isPlainRecord(val)) {
    for (const key of Object.keys(val).sort()) {
      const childPath = curPath ? `${curPath}.${key}` : key;
      const childVal = val[key];
      if (SENSITIVE_STRUCTURED_KEYS.has(key) && childVal !== null && childVal !== undefined && !isRedactedPlaceholder(childVal, '[REDACTED]')) {
        out.push({
          ruleId: 'STRUCT-DLP-SENSITIVE-KEY',
          category: 'sensitive-field',
          severity: 'high',
          path: childPath,
          matchPreview: '***',
          message: `Structured key "${key}" carries sensitive material requiring redaction.`,
        });
        continue;
      }
      scanStructuredValue(childVal, childPath, out);
    }
  }
}

function redactStructuredValue(
  val: unknown,
  curPath: string,
  replacement: string,
  out: DlpFinding[],
): RedactWalkOutcome {
  if (typeof val === 'string') {
    scanTextForPiiAndPolicy(val, curPath, out);
    const next = redactTextUsingRules(val, replacement);
    return { value: next, changed: next !== val };
  }
  if (Array.isArray(val)) {
    let changed = false;
    const items: unknown[] = [];
    for (let i = 0; i < val.length; i += 1) {
      const child = redactStructuredValue(val[i], `${curPath}[${i}]`, replacement, out);
      if (child.changed) changed = true;
      items.push(child.value);
    }
    return { value: items, changed };
  }
  if (isPlainRecord(val)) {
    let changed = false;
    const nextObj: Record<string, unknown> = {};
    for (const key of Object.keys(val).sort()) {
      const childPath = curPath ? `${curPath}.${key}` : key;
      const childVal = val[key];
      if (
        SENSITIVE_STRUCTURED_KEYS.has(key) &&
        childVal !== null &&
        childVal !== undefined &&
        !isRedactedPlaceholder(childVal, replacement)
      ) {
        out.push({
          ruleId: 'STRUCT-DLP-SENSITIVE-KEY',
          category: 'sensitive-field',
          severity: 'high',
          path: childPath,
          matchPreview: '***',
          message: `Redacted sensitive key "${key}".`,
        });
        nextObj[key] = replacement;
        changed = true;
        continue;
      }
      const child = redactStructuredValue(childVal, childPath, replacement, out);
      if (child.changed) changed = true;
      nextObj[key] = child.value;
    }
    return { value: nextObj, changed };
  }
  return { value: val, changed: false };
}

function validateTextOrPayload(
  textInput: string | null | undefined,
  payloadInput: Record<string, unknown> | null | undefined,
): void {
  const hasText = typeof textInput === 'string';
  const hasPayload = payloadInput !== undefined && payloadInput !== null;
  if (textInput !== undefined && textInput !== null && typeof textInput !== 'string') {
    throw new SpiOperationError('INVALID_PARAMS', 'Param "text" must be a string or null.');
  }
  if (hasPayload && !isPlainRecord(payloadInput)) {
    throw new SpiOperationError('INVALID_PARAMS', 'Param "payload" must be a plain object or null.');
  }
  if (!hasText && !hasPayload) {
    throw new SpiOperationError('INVALID_PARAMS', 'At least one of params "text" or "payload" is required.');
  }
}

export class StructuredPiiDlpProvider extends ExecProviderBase<DlpSanitizerV01> {
  readonly contract = 'dlp-sanitizer@0.1' as const;
  readonly contractVersion = '0.1.0';
  readonly id = 'structured-pii-dlp';
  override readonly name = 'Structured PII & Secret Policy DLP';
  override readonly version = '0.1.0';
  override readonly priority = 95;
  override readonly stage = 'dlp';
  override readonly features = ['scan-payload', 'redact-payload'] as const;

  readonly execConfig: ExecTransportConfig = {
    command: process.execPath,
    args: [SCRIPT_PATH],
    timeoutMs: 5000,
  };

  public scanPayload(params: DlpSanitizerV01ScanPayloadParams): DlpScanResult {
    validateTextOrPayload(params.text, params.payload);
    const findings: DlpFinding[] = [];
    if (typeof params.text === 'string') {
      scanTextForPiiAndPolicy(params.text, 'text', findings);
    }
    if (isPlainRecord(params.payload)) {
      scanStructuredValue(params.payload, 'payload', findings);
    }

    const threshold = SEVERITY_ORDER[params.failOnSeverity ?? 'high'];
    const maxFound = findings.reduce((acc, f) => Math.max(acc, SEVERITY_ORDER[f.severity]), 0);
    let decision: DlpDecision = 'allow';
    let reason: string | null = null;
    if (findings.length > 0) {
      decision = maxFound >= threshold ? 'deny' : 'ask';
      reason = `Structured DLP policy flagged ${findings.length} finding(s) (${findings[0]?.ruleId ?? 'policy'}).`;
    }

    return {
      decision,
      clean: findings.length === 0,
      findings,
      findingCount: findings.length,
      reason,
      provider: this.id,
      failClosed: true,
    };
  }

  public redactPayload(params: DlpSanitizerV01RedactPayloadParams): DlpRedactResult {
    validateTextOrPayload(params.text, params.payload);
    const replacement = typeof params.replacement === 'string' && params.replacement ? params.replacement : '[REDACTED]';
    const findings: DlpFinding[] = [];
    let changed = false;
    let redactedText: string | null = null;

    if (typeof params.text === 'string') {
      scanTextForPiiAndPolicy(params.text, 'text', findings);
      const next = redactTextUsingRules(params.text, replacement);
      if (next !== params.text) changed = true;
      redactedText = next;
    }

    let redactedPayload: Record<string, unknown> | null = null;
    if (isPlainRecord(params.payload)) {
      const walked = redactStructuredValue(params.payload, 'payload', replacement, findings);
      if (walked.changed) changed = true;
      if (isPlainRecord(walked.value)) {
        redactedPayload = walked.value;
      }
    }

    return {
      clean: findings.length === 0,
      changed,
      redactedText,
      redactedPayload,
      findings,
      findingCount: findings.length,
      provider: this.id,
    };
  }

  protected override getHandlers(): SpiOperationHandlers<DlpSanitizerV01> {
    return {
      'scan-payload': (params) => this.scanPayload(params),
      'redact-payload': (params) => this.redactPayload(params),
    };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SCRIPT_PATH)) {
  const provider = new StructuredPiiDlpProvider();
  await provider.serveStdio();
}
