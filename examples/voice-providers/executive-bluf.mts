#!/usr/bin/env node
// Reference voice-profile@0.1 provider implementing Executive BLUF (Bottom Line Up Front) decision-briefing voice.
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
  normalizeWhitespace,
  splitLongSentence,
  splitSentences,
  type ReplacementRule,
} from './text-utils.mts';

const BLUF_RULES: readonly ReplacementRule[] = [
  { id: 'BLUF-CUT-1', pattern: /\bit is important to note that\s+/gi, replacement: '', reason: 'Cut preamble' },
  { id: 'BLUF-CUT-2', pattern: /\bplease be advised that\s+/gi, replacement: '', reason: 'Cut ceremony' },
  { id: 'BLUF-CUT-3', pattern: /\bit should be noted that\s+/gi, replacement: '', reason: 'Cut filler' },
  { id: 'BLUF-CUT-4', pattern: /\bit is necessary that\s+/gi, replacement: '', reason: 'Cut filler' },
  { id: 'BLUF-CUT-5', pattern: /\b(?:could potentially|might potentially|potentially|possibly|perhaps|actually|basically|really|very)\s+/gi, replacement: '', reason: 'Cut softeners and hedges' },
  { id: 'BLUF-TIGHT-1', pattern: /\bin order to\b/gi, replacement: 'to', reason: 'Tighten wording' },
  { id: 'BLUF-TIGHT-2', pattern: /\bprior to\b/gi, replacement: 'before', reason: 'Tighten wording' },
  { id: 'BLUF-TIGHT-3', pattern: /\bsubsequent to\b/gi, replacement: 'after', reason: 'Tighten wording' },
  { id: 'BLUF-TIGHT-4', pattern: /\bat this point in time\b/gi, replacement: 'now', reason: 'Tighten wording' },
  { id: 'BLUF-TIGHT-5', pattern: /\bdue to the fact that\b/gi, replacement: 'because', reason: 'Tighten wording' },
  { id: 'BLUF-TIGHT-6', pattern: /\bin the event that\b/gi, replacement: 'if', reason: 'Tighten wording' },
  { id: 'BLUF-TIGHT-7', pattern: /\bwith respect to\b/gi, replacement: 'on', reason: 'Tighten wording' },
  { id: 'BLUF-TIGHT-8', pattern: /\butilize\b/gi, replacement: 'use', reason: 'Tighten verb' },
  { id: 'BLUF-TIGHT-9', pattern: /\bcommencing\b/gi, replacement: 'starting', reason: 'Tighten verb' },
  { id: 'BLUF-TIGHT-10', pattern: /\bcommence\b/gi, replacement: 'start', reason: 'Tighten verb' },
  { id: 'BLUF-TIGHT-11', pattern: /\bascertain whether\b/gi, replacement: 'verify', reason: 'Tighten verb' },
  { id: 'BLUF-TIGHT-12', pattern: /\bascertain\b/gi, replacement: 'confirm', reason: 'Tighten verb' },
  { id: 'BLUF-TIGHT-13A', pattern: /\bfacilitate rapid remediation\b/gi, replacement: 'speed up fixes', reason: 'Ultra-terse action' },
  { id: 'BLUF-TIGHT-13', pattern: /\bfacilitate\b/gi, replacement: 'speed up', reason: 'Tighten verb' },
  { id: 'BLUF-TIGHT-13B', pattern: /\bdeployment procedure\b/gi, replacement: 'deployment', reason: 'Cut redundant noun' },
  { id: 'BLUF-TIGHT-14A', pattern: /\bpersonnel must utilize\b/gi, replacement: 'run', reason: 'Imperative executive verb' },
  { id: 'BLUF-TIGHT-14', pattern: /\bpersonnel must\b/gi, replacement: 'team must', reason: 'Direct actor' },
  { id: 'BLUF-TIGHT-15', pattern: /\bis required to\b/gi, replacement: 'must', reason: 'Direct modal' },
  { id: 'BLUF-TIGHT-16', pattern: /\bconduct an evaluation of\b/gi, replacement: 'evaluate', reason: 'Tighten verb' },
  { id: 'BLUF-TIGHT-17', pattern: /\bwas validated properly\b/gi, replacement: 'passed validation', reason: 'Active concise verb' },
  { id: 'BLUF-TIGHT-18', pattern: /\bwill be automatically triggered\b/gi, replacement: 'auto-triggers', reason: 'Ultra-terse verb' },
];

function scoreDecisionSalience(sentence: string): number {
  let score = 0;
  if (/\b(?:must|verify|stop|rollback|block|fail|risk|critical|decision|recommend|require|prevent|auto-triggers)\b/i.test(sentence)) {
    score += 4;
  }
  if (/\b(?:before|if|only|zero|never|always)\b/i.test(sentence)) score += 2;
  if (countWords(sentence) <= 15) score += 1;
  return score;
}

function trimToBriefBullet(sentence: string, maxWords = 14): string {
  const words = sentence.replace(/[.!?]+$/, '').trim().split(/\s+/);
  if (words.length <= maxWords) return capitalizeSentence(words.join(' '));
  return `${capitalizeSentence(words.slice(0, maxWords).join(' ').replace(/[,;:\-]+$/, ''))}`;
}

const SCRIPT_PATH = fileURLToPath(import.meta.url);

export class ExecutiveBlufProvider extends ExecProviderBase<VoiceProfileV01> {
  readonly contract = 'voice-profile@0.1' as const;
  readonly contractVersion = '0.1.0';
  readonly id = 'executive-bluf';
  override readonly name = 'Executive BLUF (Bottom Line Up Front)';
  override readonly version = '0.1.0';
  override readonly priority = 100;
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
      standard: 'BLUF (Bottom Line Up Front — Executive & Military Decision Brief)',
      version: '1.0',
      tone: 'decisive-executive-terse',
      pace: 'brisk',
      readingGradeTarget: 9,
      maxSentenceWords: 15,
      activeVoiceRequired: true,
      jargonPolicy: 'domain-precise',
      formattingRules: [
        'Line 1 MUST be "BOTTOM LINE:" stating the decision, recommendation, or critical takeaway in one sentence.',
        'Follow with 2–4 scannable bullets (<=15 words each) under "KEY ACTIONS:" or "IMPACT:".',
        'Eliminate background storytelling, qualifiers, and throat-clearing.',
        'Target a 10-second executive scan time.',
      ],
      principles: [
        'Conclusion first: never make the reader wait until the final sentence for the verdict.',
        'Extreme signal density: cut every word that does not change a decision or action.',
        'Explicit ownership and risk: surface blockers, triggers, and actions upfront.',
      ],
    };
  }

  private renderDirectives(params: {
    audience?: string;
    channel?: string;
    task?: string;
  }): VoiceDirectivesResult {
    const audience = params.audience || 'executives and tech leads';
    const channel = params.channel || 'email';
    const taskLine = params.task ? `Briefing topic: ${params.task}.` : 'Deliver a decision-ready brief.';
    const systemPrompt = [
      `Write in strict Executive BLUF (Bottom Line Up Front) format for ${audience} via ${channel}.`,
      taskLine,
      'Start immediately with "BOTTOM LINE:" in one direct sentence (<=15 words). Follow with concise action/impact bullets (<=15 words each). Cut all preambles, hedging, and background buildup.',
    ].join(' ');

    return {
      profileId: this.id,
      standard: 'BLUF',
      systemPrompt,
      doRules: [
        'Start line 1 with "BOTTOM LINE:" containing the conclusion or decision.',
        'Compress supporting points into crisp <=15-word bullets.',
        'Quantify risks, deadlines, and triggers directly.',
      ],
      dontRules: [
        'Do not build up chronologically before revealing the recommendation.',
        'Do not include filler transitions, caveats, or polite fluff.',
        'Do not exceed 15 words per bullet point.',
      ],
      checklist: [
        'Can a reader stop after Line 1 and still know the exact decision?',
        'Is every supporting bullet <=15 words?',
        'Were all hedges and throat-clearing phrases removed?',
      ],
    };
  }

  private transformText(params: { text: string }): VoiceTransformResult {
    const originalText = normalizeWhitespace(params.text);
    const { text: tightened, hits } = applyReplacements(originalText, BLUF_RULES);
    const clauses = splitSentences(tightened).flatMap((s) => splitLongSentence(s, 15));
    const appliedRules = [...new Set(hits.map((h) => `${h.ruleId}: "${h.matched}" -> "${h.replacement}"`))];

    // Pick highest-salience decision/action clause as BOTTOM LINE
    let bestIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < clauses.length; i += 1) {
      const sc = scoreDecisionSalience(clauses[i]!);
      if (sc > bestScore) {
        bestScore = sc;
        bestIdx = i;
      }
    }

    const bottomLine = trimToBriefBullet(clauses[bestIdx] || tightened, 16);
    const supporting = clauses
      .filter((_, i) => i !== bestIdx)
      .slice(0, 4)
      .map((c) => `• ${trimToBriefBullet(c, 14)}`);

    appliedRules.push('BLUF-FRONTLOAD: Promoted highest-signal decision/action clause to BOTTOM LINE');
    if (supporting.length > 0) {
      appliedRules.push('BLUF-COMPRESS: Compressed remaining details into <=14-word action bullets');
    }

    const transformedText =
      supporting.length > 0
        ? `BOTTOM LINE: ${bottomLine}\n\nKEY POINTS:\n${supporting.join('\n')}`
        : `BOTTOM LINE: ${bottomLine}`;

    return {
      profileId: this.id,
      standard: 'BLUF',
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
    const { hits } = applyReplacements(text, BLUF_RULES);

    if (!/^BOTTOM LINE:/i.test(text)) {
      violations.push({
        ruleId: 'BLUF-FRONTLOAD',
        severity: 'error',
        message: 'Text does not front-load the conclusion with a "BOTTOM LINE:" lead.',
        suggestion: 'Start line 1 with "BOTTOM LINE: <decision/action>".',
      });
    }

    for (const h of hits) {
      violations.push({
        ruleId: h.ruleId,
        severity: 'warn',
        message: h.reason,
        excerpt: h.matched,
        suggestion: h.replacement,
      });
    }

    for (const sent of splitSentences(text)) {
      const wc = countWords(sent);
      if (wc > 15) {
        violations.push({
          ruleId: 'BLUF-BREVITY',
          severity: wc > 22 ? 'error' : 'warn',
          message: `Sentence has ${wc} words (BLUF target is <=15 words).`,
          excerpt: sent.slice(0, 80),
          suggestion: 'Compress into a crisp <=15-word bullet.',
        });
      }
    }

    for (const hedge of detectHedgingTerms(text)) {
      violations.push({
        ruleId: 'BLUF-HEDGING',
        severity: 'warn',
        message: 'Hedging reduces executive decisiveness.',
        excerpt: hedge,
        suggestion: 'State the call directly.',
      });
    }

    const penalty = violations.reduce((sum, v) => sum + (v.severity === 'error' ? 20 : 10), 0);
    const score = Math.max(0, 100 - penalty);
    return {
      profileId: this.id,
      standard: 'BLUF',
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
  const provider = new ExecutiveBlufProvider();
  await provider.serveStdio();
}
