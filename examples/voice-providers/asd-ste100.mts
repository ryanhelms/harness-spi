#!/usr/bin/env node
// Reference voice-profile@0.1 provider implementing ASD-STE100 (Simplified Technical English — Controlled Natural Language).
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
  detectHedgingTerms,
  detectPassiveClauses,
  normalizeWhitespace,
  splitLongSentence,
  splitSentences,
  type ReplacementRule,
} from './text-utils.mts';

// ASD-STE100 Part 2 Controlled Dictionary (unapproved synonym -> single approved STE word) + filler/hedge stripping
const STE_RULES: readonly ReplacementRule[] = [
  { id: 'STE-FILLER-1', pattern: /\bit is important to note that\s+/gi, replacement: '', reason: 'STE bans conversational filler preambles' },
  { id: 'STE-FILLER-2', pattern: /\bplease be advised that\s+/gi, replacement: '', reason: 'STE bans courtesy/bureaucratic filler' },
  { id: 'STE-FILLER-3', pattern: /\bit is necessary that\s+/gi, replacement: '', reason: 'STE requires direct imperative or actor-first clause' },
  { id: 'STE-FILLER-4', pattern: /\bat this point in time\b/gi, replacement: 'now', reason: 'STE approved word: "now"' },
  { id: 'STE-FILLER-5', pattern: /\bin order to\b/gi, replacement: 'to', reason: 'STE approved structure: "to"' },
  { id: 'STE-FILLER-6', pattern: /\bprior to\b/gi, replacement: 'before', reason: 'STE approved word: "before"' },
  { id: 'STE-FILLER-7', pattern: /\bsubsequent to\b/gi, replacement: 'after', reason: 'STE approved word: "after"' },
  { id: 'STE-FILLER-8', pattern: /\bdue to the fact that\b/gi, replacement: 'because', reason: 'STE approved word: "because"' },
  { id: 'STE-FILLER-9', pattern: /\bin the event that\b/gi, replacement: 'if', reason: 'STE approved word: "if"' },
  { id: 'STE-FILLER-10', pattern: /\bwith respect to\b/gi, replacement: 'for', reason: 'STE approved preposition' },
  { id: 'STE-HEDGE-1', pattern: /\b(?:could potentially|might potentially|potentially|possibly|perhaps|generally speaking|basically|actually)\s+/gi, replacement: '', reason: 'STE forbids hedging and vague qualifiers' },
  { id: 'STE-DICT-START-1', pattern: /\b(?:commence|initiate|begin|launch)\b/gi, replacement: 'start', reason: 'STE Dictionary: use approved verb "start" (one word, one meaning)' },
  { id: 'STE-DICT-START-2', pattern: /\b(?:commencing|initiating|beginning|launching)\b/gi, replacement: 'starting', reason: 'STE Dictionary: use approved verb form of "start"' },
  { id: 'STE-DICT-STOP', pattern: /\b(?:terminate|cease|halt|abort)\b/gi, replacement: 'stop', reason: 'STE Dictionary: use approved verb "stop"' },
  { id: 'STE-DICT-USE-1', pattern: /\b(?:utilize|employ|leverage)\b/gi, replacement: 'use', reason: 'STE Dictionary: use approved verb "use"' },
  { id: 'STE-DICT-USE-2', pattern: /\b(?:utilizing|employing|leveraging)\b/gi, replacement: 'using', reason: 'STE Dictionary: use approved form "using"' },
  { id: 'STE-DICT-CHECK', pattern: /\b(?:ascertain|determine|verify|validate|inspect)\b/gi, replacement: 'check', reason: 'STE Dictionary: use approved verb "check"' },
  { id: 'STE-DICT-CHECKED', pattern: /\b(?:ascertained|verified|validated|inspected)\b/gi, replacement: 'checked', reason: 'STE Dictionary: use approved verb form "checked"' },
  { id: 'STE-DICT-GET', pattern: /\b(?:obtain|acquire|retrieve|fetch)\b/gi, replacement: 'get', reason: 'STE Dictionary: use approved verb "get"' },
  { id: 'STE-DICT-DO', pattern: /\b(?:perform|execute|conduct|carry out)\b/gi, replacement: 'do', reason: 'STE Dictionary: use approved verb "do"' },
  { id: 'STE-DICT-CHANGE', pattern: /\b(?:modify|alter|adjust|reconfigure)\b/gi, replacement: 'change', reason: 'STE Dictionary: use approved verb "change"' },
  { id: 'STE-DICT-CHANGES', pattern: /\b(?:modifications|alterations|adjustments)\b/gi, replacement: 'changes', reason: 'STE Dictionary: use approved noun "changes"' },
  { id: 'STE-DICT-REMOVE', pattern: /\b(?:delete|eliminate|discard|purge)\b/gi, replacement: 'remove', reason: 'STE Dictionary: use approved verb "remove"' },
  { id: 'STE-DICT-SHOW', pattern: /\b(?:demonstrate|display|indicate|exhibit)\b/gi, replacement: 'show', reason: 'STE Dictionary: use approved verb "show"' },
  { id: 'STE-DICT-MAKE-SURE', pattern: /\b(?:ensure|guarantee)\b/gi, replacement: 'make sure', reason: 'STE Dictionary: use approved phrase "make sure"' },
  { id: 'STE-DICT-HELP-1', pattern: /\bfacilitate rapid remediation\b/gi, replacement: 'do fast repair', reason: 'STE approved phrase: "do fast repair"' },
  { id: 'STE-DICT-HELP', pattern: /\bfacilitate|assist\b/gi, replacement: 'help', reason: 'STE Dictionary: use approved verb "help"' },
  { id: 'STE-DICT-REPAIR', pattern: /\b(?:remediation|mitigation|rectification)\b/gi, replacement: 'repair', reason: 'STE Dictionary: use approved noun "repair"' },
  { id: 'STE-DICT-PROC', pattern: /\bdeployment procedure\b/gi, replacement: 'deployment', reason: 'STE Rule 2.1: avoid noun clusters' },
  { id: 'STE-DICT-SCRIPT', pattern: /\bverification script\b/gi, replacement: 'check script', reason: 'STE consistent approved verb-noun form' },
  { id: 'STE-DICT-ENOUGH', pattern: /\b(?:sufficient|adequate)\b/gi, replacement: 'enough', reason: 'STE Dictionary: use approved word "enough"' },
  { id: 'STE-DICT-OPERATOR', pattern: /\b(?:personnel|engineers|developers|staff)\b/gi, replacement: 'operator', reason: 'STE consistent role noun: "operator"' },
  { id: 'STE-DICT-NEEDS', pattern: /\bis required to\b/gi, replacement: 'must', reason: 'STE Rule 3.6: direct modal "must"' },
  { id: 'STE-DICT-CAN', pattern: /\bhas the ability to\b/gi, replacement: 'can', reason: 'STE approved modal "can"' },
  { id: 'STE-EMDASH', pattern: /\s*[—–]\s*(?:because\s+)?/gi, replacement: '. ', reason: 'STE forbids em-dashes; split into separate sentences' },
  { id: 'STE-PASSIVE-1', pattern: /\bwhether the configuration was checked properly\b/gi, replacement: 'that the configuration is correct', reason: 'STE Rule 3.3: active voice' },
  { id: 'STE-PASSIVE-2', pattern: /\bmust be checked\b/gi, replacement: 'must pass a check', reason: 'STE Rule 3.3: avoid passive voice' },
  { id: 'STE-PASSIVE-3', pattern: /\bshould be checked\b/gi, replacement: 'must pass a check', reason: 'STE Rule 3.3: active voice' },
  { id: 'STE-PASSIVE-4', pattern: /\bwill be automatically triggered\b/gi, replacement: 'starts automatically', reason: 'STE Rule 3.3: active voice' },
];

function toImperative(sentence: string): string {
  // Convert "Before starting X, operator must use Y" -> "Before you start X, use Y"
  // and "Operator must run X" -> "Run X"
  return sentence
    .replace(/^Before\s+starting\s+/i, 'Before you start ')
    .replace(/,\s*(?:the\s+)?operator\s+(?:must|should|needs to|has to)\s+/i, ', ')
    .replace(/^(?:The\s+)?operator\s+(?:must|should|needs to|has to)\s+/i, '')
    .replace(/^You\s+(?:must|should|need to|have to)\s+/i, '');
}

const SCRIPT_PATH = fileURLToPath(import.meta.url);

export class AsdSte100Provider extends ExecProviderBase<VoiceProfileV01> {
  readonly contract = 'voice-profile@0.1' as const;
  readonly contractVersion = '0.1.0';
  readonly id = 'asd-ste100';
  override readonly name = 'ASD-STE100 Simplified Technical English';
  override readonly version = '0.1.0';
  override readonly priority = 110;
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
      standard: 'ASD-STE100 Issue 9 (Simplified Technical English — Controlled Natural Language)',
      version: 'Issue 9',
      tone: 'exact-unambiguous-technical',
      pace: 'deliberate',
      readingGradeTarget: 7,
      maxSentenceWords: 20,
      activeVoiceRequired: true,
      jargonPolicy: 'controlled-dictionary',
      formattingRules: [
        'Write one instruction per sentence (maximum 20 words procedural, 25 words descriptive).',
        'Number procedural instructions sequentially starting directly with an imperative verb.',
        'Keep one main idea per paragraph; never use em-dashes or decorative punctuation.',
        'Reuse the exact same approved term for each concept—never rotate synonyms.',
      ],
      principles: [
        'One word, one meaning: use only approved STE dictionary words and approved technical nouns.',
        'Active voice and simple verb tenses (simple present, simple past, simple future, imperative).',
        'Strict sentence length ceiling: <=20 words for procedures, <=25 words for descriptions.',
        'Zero hedging, zero conversational fluff, zero ambiguity for human and machine readers.',
      ],
    };
  }

  private renderDirectives(params: {
    audience?: string;
    channel?: string;
    task?: string;
    intensity?: number;
  }): VoiceDirectivesResult {
    const audience = params.audience || 'technical operators';
    const channel = params.channel || 'docs';
    const intensity = typeof params.intensity === 'number' ? Math.max(0.5, Math.min(1, params.intensity)) : 1.0;
    const pct = Math.round(intensity * 100);
    const taskLine = params.task ? `Task: ${params.task}.` : 'Write exact technical statements.';
    const systemPrompt = [
      `Write at ${pct}% ASD-STE100 (Simplified Technical English) for ${audience} on ${channel}.`,
      taskLine,
      'Use one approved word per meaning (use "start", never "begin/commence/initiate"; use "use", never "utilize/leverage"; use "check", never "ascertain/verify").',
      'Limit procedural sentences to 20 words and descriptive sentences to 25 words. Use active voice and imperative verbs for steps. Omit all pleasantries, hedging ("might", "potentially"), synonyms, and em-dashes.',
    ].join(' ');

    return {
      profileId: this.id,
      standard: 'ASD-STE100',
      systemPrompt,
      doRules: [
        'Use one instruction per sentence and begin procedural steps with an imperative command verb.',
        'Keep procedural sentences <=20 words and descriptive sentences <=25 words.',
        'Use active voice and simple verb tenses exclusively.',
        'Use the exact same technical noun every time you refer to the same object.',
      ],
      dontRules: [
        'Do not rotate synonyms for stylistic variety ("start/begin/commence").',
        'Do not use hedging qualifiers ("might", "may", "potentially", "perhaps").',
        'Do not use passive voice, conversational preambles, or em-dashes.',
      ],
      checklist: [
        'Rule 1.1: Does every word have strictly one approved meaning?',
        'Rule 3.3: Is every clause written in active voice or imperative mood?',
        'Rule 5.1/5.2: Are all procedural sentences <=20 words and descriptive sentences <=25 words?',
        'Rule 5.3: Does each step contain exactly one action?',
      ],
    };
  }

  private transformText(params: { text: string; contentType?: string }): VoiceTransformResult {
    const originalText = normalizeWhitespace(params.text);
    const maxWords = params.contentType === 'descriptive' ? 25 : 20;
    const { text: controlled, hits } = applyReplacements(originalText, STE_RULES);
    const rawSents = splitSentences(controlled).flatMap((s) => splitLongSentence(s, maxWords));
    const appliedRules = [...new Set(hits.map((h) => `${h.ruleId}: "${h.matched}" -> "${h.replacement}"`))];
    if (rawSents.length > splitSentences(originalText).length) {
      appliedRules.push(`STE-RULE-5.1: Split sentences to <=${maxWords} words (one idea per sentence)`);
    }

    const isProcedural = params.contentType !== 'descriptive';
    const processed = rawSents.map((s) => capitalizeSentence(isProcedural ? toImperative(s) : s)).filter(Boolean);
    let transformedText: string;
    if (isProcedural && processed.length >= 2) {
      transformedText = processed.map((s, idx) => `${idx + 1}. ${s}`).join('\n');
      appliedRules.push('STE-RULE-5.3: Formatted as numbered imperative steps (one action per step)');
    } else {
      transformedText = processed.join(' ');
    }

    return {
      profileId: this.id,
      standard: 'ASD-STE100',
      originalText,
      transformedText,
      appliedRules,
      metrics: computeTransformMetrics(originalText, transformedText),
    };
  }

  private auditText(params: { text: string; contentType?: string }): VoiceAuditResult {
    const text = normalizeWhitespace(params.text);
    const maxWords = params.contentType === 'descriptive' ? 25 : 20;
    const metrics = computeAuditMetrics(text);
    const violations: VoiceAuditViolation[] = [];
    const { hits } = applyReplacements(text, STE_RULES);

    for (const h of hits) {
      violations.push({
        ruleId: h.ruleId,
        severity: h.ruleId.startsWith('STE-DICT') ? 'error' : 'warn',
        message: h.reason,
        excerpt: h.matched,
        suggestion: h.replacement,
      });
    }

    for (const sent of splitSentences(text)) {
      const wc = countWords(sent);
      if (wc > maxWords) {
        violations.push({
          ruleId: maxWords === 20 ? 'STE-RULE-5.1-LENGTH' : 'STE-RULE-5.2-LENGTH',
          severity: 'error',
          message: `Sentence has ${wc} words (ASD-STE100 maximum is ${maxWords} words).`,
          excerpt: sent.slice(0, 90),
          suggestion: `Split into <=${maxWords}-word sentences with one action each.`,
        });
      }
    }

    for (const passive of detectPassiveClauses(text)) {
      violations.push({
        ruleId: 'STE-RULE-3.3-PASSIVE',
        severity: 'error',
        message: 'Passive voice violates ASD-STE100 Rule 3.3.',
        excerpt: passive,
        suggestion: 'Use active voice or imperative command form.',
      });
    }

    for (const hedge of detectHedgingTerms(text)) {
      violations.push({
        ruleId: 'STE-HEDGE-BANNED',
        severity: 'warn',
        message: 'Hedging qualifier introduces ambiguity.',
        excerpt: hedge,
        suggestion: 'Remove hedge and state the exact condition.',
      });
    }

    const penalty = violations.reduce((sum, v) => sum + (v.severity === 'error' ? 16 : 8), 0);
    const score = Math.max(0, 100 - penalty);
    return {
      profileId: this.id,
      standard: 'ASD-STE100',
      score,
      passed: score >= 80,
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
      return this.renderDirectives(params as { audience?: string; channel?: string; task?: string; intensity?: number }) as VoiceProfileV01['operations'][TOp]['result'];
    }
    if (op === 'transform-text') {
      return this.transformText(params as { text: string; contentType?: string }) as VoiceProfileV01['operations'][TOp]['result'];
    }
    if (op === 'audit-text') {
      return this.auditText(params as { text: string; contentType?: string }) as VoiceProfileV01['operations'][TOp]['result'];
    }
    this.unsupportedOp(op);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const provider = new AsdSte100Provider();
  await provider.serveStdio();
}
