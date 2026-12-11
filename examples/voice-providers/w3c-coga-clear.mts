#!/usr/bin/env node
// Reference voice-profile@0.1 provider implementing W3C COGA Clear & Accessible Language guidelines.
import { fileURLToPath } from 'node:url';
import { ExecProviderBase } from '../../lib/provider-base.mts';
import type {
  ExecTransportConfig,
  VoiceAuditResult,
  VoiceAuditViolation,
  VoiceDirectivesResult,
  VoiceProfileSpec,
  VoiceProfileV01,
  VoiceTransformResult,
} from '../../lib/types.mts';
import {
  applyReplacements,
  capitalizeSentence,
  computeAuditMetrics,
  computeTransformMetrics,
  countWords,
  normalizeWhitespace,
  splitLongSentence,
  splitSentences,
  type ReplacementRule,
} from './text-utils.mts';

const COGA_RULES: readonly ReplacementRule[] = [
  // Literal replacements for idioms/metaphors
  { id: 'COGA-LITERAL-1', pattern: /\bboil the ocean\b/gi, replacement: 'try to do too much at once', reason: 'COGA Pattern 4.4.3: avoid figurative idioms' },
  { id: 'COGA-LITERAL-2', pattern: /\bmove the needle\b/gi, replacement: 'make a real improvement', reason: 'COGA Pattern 4.4.3: use literal wording' },
  { id: 'COGA-LITERAL-3', pattern: /\bhit the ground running\b/gi, replacement: 'start right away', reason: 'COGA Pattern 4.4.3: avoid metaphors' },
  { id: 'COGA-LITERAL-4', pattern: /\bdeep dive\b/gi, replacement: 'close look', reason: 'COGA Pattern 4.4.3: use literal phrase' },
  { id: 'COGA-LITERAL-5', pattern: /\bcircle back\b/gi, replacement: 'follow up later', reason: 'COGA Pattern 4.4.3: avoid idioms' },
  // Concrete everyday words
  { id: 'COGA-CLEAR-1', pattern: /\bit is important to note that\s+/gi, replacement: '', reason: 'Keep openings direct and low-load' },
  { id: 'COGA-CLEAR-2', pattern: /\bplease be advised that\s+/gi, replacement: '', reason: 'Keep openings friendly and direct' },
  { id: 'COGA-CLEAR-3', pattern: /\bit is necessary that\s+/gi, replacement: '', reason: 'Use direct everyday phrasing' },
  { id: 'COGA-CLEAR-4', pattern: /\bin order to\b/gi, replacement: 'to', reason: 'Use simple connector "to"' },
  { id: 'COGA-CLEAR-5', pattern: /\bprior to\b/gi, replacement: 'before', reason: 'Use common word "before"' },
  { id: 'COGA-CLEAR-6', pattern: /\bsubsequent to\b/gi, replacement: 'after', reason: 'Use common word "after"' },
  { id: 'COGA-CLEAR-7', pattern: /\bat this point in time\b/gi, replacement: 'now', reason: 'Use common word "now"' },
  { id: 'COGA-CLEAR-8', pattern: /\bdue to the fact that\b/gi, replacement: 'because', reason: 'Use common word "because"' },
  { id: 'COGA-CLEAR-9', pattern: /\bin the event that\b/gi, replacement: 'if', reason: 'Use common word "if"' },
  { id: 'COGA-CLEAR-10', pattern: /\butilize\b/gi, replacement: 'use', reason: 'Use common word "use"' },
  { id: 'COGA-CLEAR-11', pattern: /\bcommencing\b/gi, replacement: 'starting', reason: 'Use common word "starting"' },
  { id: 'COGA-CLEAR-12', pattern: /\bcommence\b/gi, replacement: 'start', reason: 'Use common word "start"' },
  { id: 'COGA-CLEAR-13', pattern: /\bterminate\b/gi, replacement: 'stop', reason: 'Use common word "stop"' },
  { id: 'COGA-CLEAR-14A', pattern: /\bascertain whether\b/gi, replacement: 'make sure', reason: 'Use warm concrete phrase "make sure"' },
  { id: 'COGA-CLEAR-14', pattern: /\bascertain\b/gi, replacement: 'check', reason: 'Use common word "check"' },
  { id: 'COGA-CLEAR-15A', pattern: /\bfacilitate rapid remediation\b/gi, replacement: 'help fix problems fast', reason: 'Use literal concrete outcome' },
  { id: 'COGA-CLEAR-15', pattern: /\bfacilitate\b/gi, replacement: 'help with', reason: 'Use concrete everyday phrase' },
  { id: 'COGA-CLEAR-16A', pattern: /\bdeployment procedure\b/gi, replacement: 'deployment', reason: 'Keep noun phrases simple' },
  { id: 'COGA-CLEAR-16', pattern: /\bpersonnel\b/gi, replacement: 'you', reason: 'Speak directly to the reader' },
  { id: 'COGA-CLEAR-17', pattern: /\bverification\b/gi, replacement: 'check', reason: 'Avoid abstract nouns' },
  { id: 'COGA-CLEAR-18', pattern: /\bremediation\b/gi, replacement: 'fix', reason: 'Avoid abstract nouns' },
  { id: 'COGA-CLEAR-19', pattern: /\bconfiguration\b/gi, replacement: 'setup', reason: 'Use familiar concrete noun "setup"' },
  { id: 'COGA-CLEAR-20', pattern: /\bprocedure\b/gi, replacement: 'steps', reason: 'Use familiar concrete noun "steps"' },
  { id: 'COGA-CLEAR-21', pattern: /\bwas validated properly\b/gi, replacement: 'worked without errors', reason: 'Concrete plain outcome' },
  { id: 'COGA-CLEAR-22', pattern: /\bwill be automatically triggered\b/gi, replacement: 'starts on its own', reason: 'Concrete active phrasing' },
];

const PLAIN_GLOSSARY: ReadonlyArray<{ readonly term: string; readonly re: RegExp; readonly meaning: string }> = [
  { term: 'deployment', re: /\bdeployment\b/i, meaning: 'publishing a new version of software so people can use it' },
  { term: 'rollback', re: /\brollback\b/i, meaning: 'undoing a release and returning to the last working version' },
  { term: 'script', re: /\bscript\b/i, meaning: 'a small saved command program that runs checks automatically' },
  { term: 'pipeline', re: /\bpipeline\b/i, meaning: 'a series of automated steps that run one after another' },
  { term: 'schema', re: /\bschema\b/i, meaning: 'the required shape and fields for a piece of data' },
  { term: 'telemetry', re: /\btelemetry\b/i, meaning: 'automatic status measurements sent while a system runs' },
  { term: 'latency', re: /\blatency\b/i, meaning: 'how long a request takes to finish' },
];

const SCRIPT_PATH = fileURLToPath(import.meta.url);

export class W3cCogaClearProvider extends ExecProviderBase<VoiceProfileV01> {
  readonly contract = 'voice-profile@0.1' as const;
  readonly contractVersion = '0.1.0';
  readonly id = 'w3c-coga-clear';
  override readonly name = 'W3C COGA Clear & Accessible Language';
  override readonly version = '0.1.0';
  override readonly priority = 90;
  override readonly features = ['get-profile', 'render-directives', 'transform-text', 'audit-text'] as const;

  readonly execConfig: ExecTransportConfig = {
    command: process.execPath,
    args: [SCRIPT_PATH],
    timeoutMs: 5000,
  };

  private getProfile(): VoiceProfileSpec {
    return {
      profileId: this.id,
      name: this.name ?? this.id,
      standard: 'W3C WAI COGA (Making Content Usable for People with Cognitive and Learning Disabilities)',
      version: 'W3C Note',
      tone: 'warm-literal-accessible',
      pace: 'relaxed',
      readingGradeTarget: 6,
      maxSentenceWords: 15,
      activeVoiceRequired: true,
      jargonPolicy: 'ban-unless-defined',
      formattingRules: [
        'Keep every sentence short (<=15 words) and express one concrete idea per line.',
        'Use literal language—never use idioms, sarcasm, or figurative metaphors.',
        'Explain any technical word in a short "Plain terms" section.',
        'Use clear step-by-step labels ("What to do:") with generous line breaks.',
      ],
      principles: [
        'Cognitive ease: reduce working-memory load with short sentences and clear visual chunks.',
        'Literal clarity: say exactly what you mean using common concrete words.',
        'No unexplained jargon: define technical terms or acronyms immediately.',
        'Supportive pacing: guide the reader gently one step at a time.',
      ],
    };
  }

  private renderDirectives(params: {
    audience?: string;
    channel?: string;
    task?: string;
  }): VoiceDirectivesResult {
    const audience = params.audience || 'all readers, including people with cognitive or reading differences';
    const channel = params.channel || 'docs';
    const taskLine = params.task ? `Help the reader with: ${params.task}.` : 'Make every step easy to follow.';
    const systemPrompt = [
      `Follow W3C COGA Clear Language guidelines for ${audience} on ${channel}.`,
      taskLine,
      'Use very short sentences (<=15 words), literal everyday words, and warm calm pacing. Avoid idioms, metaphors, double negatives, and unexplained technical terms. Put one step on each line and add a short "Plain terms" glossary for any specialized words.',
    ].join(' ');

    return {
      profileId: this.id,
      standard: 'W3C COGA',
      systemPrompt,
      doRules: [
        'Write short sentences (10–15 words) with one clear thought per line.',
        'Use common, literal words and speak directly ("you").',
        'Include a brief "Plain terms" explanation whenever a technical word stays in the text.',
        'Break multi-step tasks into clear numbered lines.',
      ],
      dontRules: [
        'Do not use idioms, metaphors, or figurative expressions ("boil the ocean", "deep dive").',
        'Do not pack multiple conditions or nested clauses into one sentence.',
        'Do not leave acronyms or technical jargon undefined.',
      ],
      checklist: [
        'Is every sentence <=15 words?',
        'Would a reader taking every phrase literally understand the exact meaning?',
        'Is every technical term explained in plain language?',
      ],
    };
  }

  private transformText(params: { text: string }): VoiceTransformResult {
    const originalText = normalizeWhitespace(params.text);
    const { text: clear, hits } = applyReplacements(originalText, COGA_RULES);
    const sentences = splitSentences(clear).flatMap((s) => splitLongSentence(s, 15));
    const appliedRules = [...new Set(hits.map((h) => `${h.ruleId}: "${h.matched}" -> "${h.replacement}"`))];
    if (sentences.length > splitSentences(originalText).length) {
      appliedRules.push('COGA-CHUNK: Split sentences to <=15 words for low cognitive load');
    }

    const glossaryHits = PLAIN_GLOSSARY.filter((g) => g.re.test(clear));
    if (glossaryHits.length > 0) {
      appliedRules.push(`COGA-GLOSSARY: Defined ${glossaryHits.length} technical term(s) inline`);
    }

    const bodyLines = sentences.map((s, i) => `Step ${i + 1}: ${capitalizeSentence(s)}`);
    const blocks: string[] = ['What to do:', ...bodyLines];
    if (glossaryHits.length > 0) {
      blocks.push('', 'Plain terms:');
      for (const g of glossaryHits) {
        blocks.push(`- ${g.term}: ${g.meaning}.`);
      }
    }

    const transformedText = blocks.join('\n');
    return {
      profileId: this.id,
      standard: 'W3C COGA',
      originalText,
      transformedText,
      appliedRules,
      metrics: computeTransformMetrics(originalText, transformedText),
    };
  }

  private auditText(params: { text: string }): VoiceAuditResult {
    const text = normalizeWhitespace(params.text);
    const metrics = computeAuditMetrics(text);
    const violations: VoiceAuditViolation[] = [];
    const { hits } = applyReplacements(text, COGA_RULES);

    for (const h of hits) {
      violations.push({
        ruleId: h.ruleId,
        severity: h.ruleId.startsWith('COGA-LITERAL') ? 'error' : 'warn',
        message: h.reason,
        excerpt: h.matched,
        suggestion: h.replacement,
      });
    }

    for (const sent of splitSentences(text)) {
      const wc = countWords(sent);
      if (wc > 15) {
        violations.push({
          ruleId: 'COGA-SENTENCE-LEN',
          severity: wc > 20 ? 'error' : 'warn',
          message: `Sentence has ${wc} words (W3C COGA clear-language target is <=15 words).`,
          excerpt: sent.slice(0, 80),
          suggestion: 'Break into short one-idea sentences.',
        });
      }
    }

    const unexplained = PLAIN_GLOSSARY.filter((g) => g.re.test(text) && !text.toLowerCase().includes('plain terms'));
    for (const term of unexplained) {
      violations.push({
        ruleId: 'COGA-JARGON',
        severity: 'info',
        message: `Technical term "${term.term}" is not defined in plain words.`,
        excerpt: term.term,
        suggestion: `Define "${term.term}" (${term.meaning}).`,
      });
    }

    if (metrics.estimatedGrade > 8) {
      violations.push({
        ruleId: 'COGA-GRADE',
        severity: 'warn',
        message: `Reading grade (${metrics.estimatedGrade}) is above accessible clear-language target (<=Grade 7).`,
        suggestion: 'Use shorter words and break long clauses apart.',
      });
    }

    const penalty = violations.reduce((sum, v) => sum + (v.severity === 'error' ? 16 : v.severity === 'warn' ? 10 : 4), 0);
    const score = Math.max(0, 100 - penalty);
    return {
      profileId: this.id,
      standard: 'W3C COGA',
      score,
      passed: score >= 75,
      violations,
      metrics,
    };
  }

  handle<TOp extends Extract<keyof VoiceProfileV01['operations'], string>>(
    op: TOp,
    params: VoiceProfileV01['operations'][TOp]['params'],
  ): VoiceProfileV01['operations'][TOp]['result'] {
    if (op === 'get-profile') {
      return this.getProfile() as VoiceProfileV01['operations'][TOp]['result'];
    }
    if (op === 'render-directives') {
      return this.renderDirectives(params as { audience?: string; channel?: string; task?: string }) as VoiceProfileV01['operations'][TOp]['result'];
    }
    if (op === 'transform-text') {
      return this.transformText(params as { text: string }) as VoiceProfileV01['operations'][TOp]['result'];
    }
    if (op === 'audit-text') {
      return this.auditText(params as { text: string }) as VoiceProfileV01['operations'][TOp]['result'];
    }
    this.unsupportedOp(op);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const provider = new W3cCogaClearProvider();
  await provider.serveStdio();
}
