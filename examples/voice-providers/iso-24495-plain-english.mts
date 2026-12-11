#!/usr/bin/env node
// Reference voice-profile@0.1 provider implementing ISO 24495-1:2023 (Plain Language — Part 1: Governing Principles and Guidelines).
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
  detectPassiveClauses,
  normalizeWhitespace,
  splitLongSentence,
  splitSentences,
  type ReplacementRule,
} from './text-utils.mts';

const ISO_24495_RULES: readonly ReplacementRule[] = [
  { id: 'ISO-FILLER-1', pattern: /\bit is important to note that\s+/gi, replacement: '', reason: 'Remove filler preamble (Relevant principle)' },
  { id: 'ISO-FILLER-2', pattern: /\bplease be advised that\s+/gi, replacement: '', reason: 'Remove bureaucratic preamble (Relevant principle)' },
  { id: 'ISO-FILLER-3', pattern: /\bit should be noted that\s+/gi, replacement: '', reason: 'Remove filler preamble (Relevant principle)' },
  { id: 'ISO-FILLER-4', pattern: /\bfor the purpose of\b/gi, replacement: 'to', reason: 'Replace wordy connector with plain preposition' },
  { id: 'ISO-FILLER-5', pattern: /\bin order to\b/gi, replacement: 'to', reason: 'Use direct infinitive "to"' },
  { id: 'ISO-FILLER-6', pattern: /\bat this point in time\b/gi, replacement: 'now', reason: 'Use everyday time word "now"' },
  { id: 'ISO-FILLER-7', pattern: /\bdue to the fact that\b/gi, replacement: 'because', reason: 'Use "because"' },
  { id: 'ISO-FILLER-8', pattern: /\bin the event that\b/gi, replacement: 'if', reason: 'Use "if"' },
  { id: 'ISO-FILLER-9', pattern: /\bwith respect to\b/gi, replacement: 'about', reason: 'Use "about"' },
  { id: 'ISO-FILLER-10', pattern: /\bprior to\b/gi, replacement: 'before', reason: 'Use "before"' },
  { id: 'ISO-FILLER-11', pattern: /\bsubsequent to\b/gi, replacement: 'after', reason: 'Use "after"' },
  { id: 'ISO-FILLER-12', pattern: /\bpursuant to\b/gi, replacement: 'under', reason: 'Use "under"' },
  { id: 'ISO-VOCAB-1', pattern: /\butilize\b/gi, replacement: 'use', reason: 'Prefer familiar word "use"' },
  { id: 'ISO-VOCAB-2', pattern: /\butilizing\b/gi, replacement: 'using', reason: 'Prefer familiar word "using"' },
  { id: 'ISO-VOCAB-3', pattern: /\bcommencing\b/gi, replacement: 'starting', reason: 'Prefer familiar word "starting"' },
  { id: 'ISO-VOCAB-4', pattern: /\bcommence\b/gi, replacement: 'start', reason: 'Prefer familiar word "start"' },
  { id: 'ISO-VOCAB-5', pattern: /\bterminate\b/gi, replacement: 'stop', reason: 'Prefer familiar word "stop"' },
  { id: 'ISO-VOCAB-6', pattern: /\bascertain\b/gi, replacement: 'find out', reason: 'Prefer familiar phrase "find out"' },
  { id: 'ISO-VOCAB-7', pattern: /\bendeavor\b/gi, replacement: 'try', reason: 'Prefer familiar word "try"' },
  { id: 'ISO-VOCAB-8A', pattern: /\bfacilitate rapid remediation\b/gi, replacement: 'help fix issues fast', reason: 'Replace bureaucratic phrase with clear everyday action' },
  { id: 'ISO-VOCAB-8', pattern: /\bfacilitate\b/gi, replacement: 'help', reason: 'Prefer familiar word "help"' },
  { id: 'ISO-VOCAB-9', pattern: /\bnevertheless\b/gi, replacement: 'however', reason: 'Prefer simpler transition "however"' },
  { id: 'ISO-VOCAB-10', pattern: /\bsufficient\b/gi, replacement: 'enough', reason: 'Prefer familiar word "enough"' },
  { id: 'ISO-VOCAB-11', pattern: /\bapproximately\b/gi, replacement: 'about', reason: 'Prefer familiar word "about"' },
  { id: 'ISO-VOCAB-12', pattern: /\bdemonstrate\b/gi, replacement: 'show', reason: 'Prefer familiar word "show"' },
  { id: 'ISO-VOCAB-13A', pattern: /\bdeployment procedure\b/gi, replacement: 'deployment', reason: 'Cut redundant noun "procedure"' },
  { id: 'ISO-VOCAB-13B', pattern: /\bpersonnel must utilize\b/gi, replacement: 'you must run', reason: 'Address reader directly with active verb' },
  { id: 'ISO-VOCAB-13', pattern: /\bpersonnel\b/gi, replacement: 'you', reason: 'Address readers directly' },
  { id: 'ISO-VOCAB-14', pattern: /\bremediation\b/gi, replacement: 'fix', reason: 'Prefer everyday word "fix"' },
  { id: 'ISO-VOCAB-15', pattern: /\bmodifications\b/gi, replacement: 'changes', reason: 'Prefer everyday word "changes"' },
  { id: 'ISO-VOCAB-16', pattern: /\bis required to\b/gi, replacement: 'must', reason: 'Use strong direct verb "must"' },
  { id: 'ISO-VOCAB-17', pattern: /\bhas the ability to\b/gi, replacement: 'can', reason: 'Use direct modal "can"' },
  { id: 'ISO-VOCAB-18', pattern: /\bmake a decision\b/gi, replacement: 'decide', reason: 'Replace nominalization with active verb' },
  { id: 'ISO-VOCAB-19', pattern: /\bconduct an evaluation of\b/gi, replacement: 'review', reason: 'Replace nominalization with active verb' },
  { id: 'ISO-VOCAB-20', pattern: /\bperform an analysis of\b/gi, replacement: 'analyze', reason: 'Replace nominalization with active verb' },
  { id: 'ISO-VOCAB-21', pattern: /\bcarry out an inspection of\b/gi, replacement: 'check', reason: 'Replace nominalization with active verb' },
  { id: 'ISO-VOCAB-22', pattern: /\bit is necessary that\s+/gi, replacement: '', reason: 'Lead directly with the action' },
  { id: 'ISO-PASSIVE-1', pattern: /\bshould be verified\b/gi, replacement: 'you must check', reason: 'Prefer active voice with explicit actor' },
  { id: 'ISO-PASSIVE-2', pattern: /\bmust be verified\b/gi, replacement: 'you must check', reason: 'Prefer active voice with explicit actor' },
  { id: 'ISO-PASSIVE-3', pattern: /\bwas validated properly\b/gi, replacement: 'passed validation', reason: 'Prefer clear active wording' },
  { id: 'ISO-PASSIVE-4', pattern: /\bwill be automatically triggered\b/gi, replacement: 'starts automatically', reason: 'Prefer active voice' },
];

const SCRIPT_PATH = fileURLToPath(import.meta.url);

export class Iso24495PlainEnglishProvider extends ExecProviderBase<VoiceProfileV01> {
  readonly contract = 'voice-profile@0.1' as const;
  readonly contractVersion = '0.1.0';
  readonly id = 'iso-24495-plain-english';
  override readonly name = 'ISO 24495-1:2023 Plain Language';
  override readonly version = '0.1.0';
  override readonly priority = 120;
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
      standard: 'ISO 24495-1:2023 (Plain Language — Part 1: Governing Principles and Guidelines)',
      version: '2023',
      tone: 'clear-direct-helpful',
      pace: 'measured',
      readingGradeTarget: 8,
      maxSentenceWords: 20,
      activeVoiceRequired: true,
      jargonPolicy: 'plain-everyday',
      formattingRules: [
        'Lead with the reader’s primary goal or key takeaway first.',
        'Use short paragraphs (one topic per paragraph) and bullet lists for parallel items.',
        'Use informative headings so readers can scan and find what they need quickly.',
        'Address the reader directly ("you") and name who performs every action.',
      ],
      principles: [
        'Relevant: Readers get only the information they need for their purpose.',
        'Findable: Structure, headings, and lists help readers locate information fast.',
        'Understandable: Familiar everyday words, active voice, and concise sentences make meaning clear on first reading.',
        'Usable: Explicit actors and concrete steps let readers act immediately.',
      ],
    };
  }

  private renderDirectives(params: {
    audience?: string;
    channel?: string;
    task?: string;
    intensity?: number;
  }): VoiceDirectivesResult {
    const audience = params.audience || 'general readers';
    const channel = params.channel || 'chat';
    const taskLine = params.task ? `Current task: ${params.task}.` : 'Keep every response focused on what the reader needs next.';
    const systemPrompt = [
      `Write in ISO 24495-1:2023 Plain Language for ${audience} via ${channel}.`,
      taskLine,
      'Follow the 4 governing principles: Relevant (cut throat-clearing and tangents), Findable (use clear headings and scannable bullets), Understandable (use everyday words, active voice, and <=20-word sentences), and Usable (state who does what next).',
      'Replace bureaucratic phrases ("utilize", "prior to", "in order to", "commence") with familiar equivalents ("use", "before", "to", "start"). Define any unavoidable technical term on first use.',
    ].join(' ');

    return {
      profileId: this.id,
      standard: 'ISO 24495-1:2023',
      systemPrompt,
      doRules: [
        'Lead with the main point so the reader gets the answer immediately.',
        'Use active voice with a clear subject ("Run the script", "The build checks...").',
        'Keep sentences around 15–20 words and group parallel actions into bullets.',
        'Use familiar words ("use", "start", "before", "check", "fix") and define domain terms once.',
      ],
      dontRules: [
        'Do not start with filler preambles ("It is important to note that...", "Please be advised...").',
        'Do not hide actions inside nominalizations ("conduct an evaluation of" -> "review").',
        'Do not bury critical prerequisites or warnings at the end of a long paragraph.',
      ],
      checklist: [
        'Relevant: Does every sentence directly serve the reader’s goal?',
        'Findable: Can the reader scan headings/bullets in 5 seconds and spot the key action?',
        'Understandable: Would the intended audience understand every sentence on first read?',
        'Usable: Are next steps concrete and unambiguous?',
      ],
    };
  }

  private transformText(params: { text: string; audience?: string; contentType?: string }): VoiceTransformResult {
    const originalText = normalizeWhitespace(params.text);
    const { text: simplified, hits } = applyReplacements(originalText, ISO_24495_RULES);
    const sentences = splitSentences(simplified).flatMap((s) => splitLongSentence(s, 20));
    const appliedRules = [...new Set(hits.map((h) => `${h.ruleId}: "${h.matched}" -> "${h.replacement}"`))];
    if (sentences.length > splitSentences(originalText).length) {
      appliedRules.push('ISO-FINDABLE-SPLIT: Split long sentences to <=20 words for first-read clarity');
    }

    let transformedText: string;
    const isStructured =
      sentences.length >= 3 && (params.contentType === 'procedural' || params.contentType === 'summary' || params.contentType === 'general' || !params.contentType);
    if (isStructured) {
      const lead = capitalizeSentence(sentences[0]!);
      const rest = sentences.slice(1).map((s) => `- ${capitalizeSentence(s)}`);
      transformedText = `${lead}\n\nKey steps:\n${rest.join('\n')}`;
      appliedRules.push('ISO-FINDABLE-LAYOUT: Front-loaded key point and formatted follow-up items as scannable bullets');
    } else {
      transformedText = sentences.map((s) => capitalizeSentence(s)).join(' ');
    }

    return {
      profileId: this.id,
      standard: 'ISO 24495-1:2023',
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
    const { hits } = applyReplacements(text, ISO_24495_RULES);

    for (const h of hits) {
      violations.push({
        ruleId: h.ruleId,
        severity: h.ruleId.includes('FILLER') ? 'warn' : 'info',
        message: h.reason,
        excerpt: h.matched,
        suggestion: h.replacement,
      });
    }

    for (const sent of splitSentences(text)) {
      const wc = countWords(sent);
      if (wc > 20) {
        violations.push({
          ruleId: 'ISO-24495-SENTENCE-LEN',
          severity: wc > 28 ? 'error' : 'warn',
          message: `Sentence has ${wc} words (ISO 24495 plain-language target is <=20 words).`,
          excerpt: sent.slice(0, 90),
          suggestion: 'Split into two direct sentences with one idea each.',
        });
      }
    }

    for (const passive of detectPassiveClauses(text)) {
      violations.push({
        ruleId: 'ISO-24495-PASSIVE',
        severity: 'warn',
        message: 'Passive construction obscures who performs the action.',
        excerpt: passive,
        suggestion: 'Rewrite in active voice naming the actor.',
      });
    }

    if (metrics.estimatedGrade > 10) {
      violations.push({
        ruleId: 'ISO-24495-GRADE',
        severity: 'warn',
        message: `Estimated reading grade (${metrics.estimatedGrade}) exceeds plain-language target (<=8–10).`,
        suggestion: 'Shorten sentences and substitute familiar everyday words.',
      });
    }

    const penalty = violations.reduce((sum, v) => sum + (v.severity === 'error' ? 18 : v.severity === 'warn' ? 10 : 5), 0);
    const score = Math.max(0, 100 - penalty);
    return {
      profileId: this.id,
      standard: 'ISO 24495-1:2023',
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
      return this.renderDirectives(params as { audience?: string; channel?: string; task?: string; intensity?: number }) as VoiceProfileV01['operations'][TOp]['result'];
    }
    if (op === 'transform-text') {
      return this.transformText(params as { text: string; audience?: string; contentType?: string }) as VoiceProfileV01['operations'][TOp]['result'];
    }
    if (op === 'audit-text') {
      return this.auditText(params as { text: string }) as VoiceProfileV01['operations'][TOp]['result'];
    }
    this.unsupportedOp(op);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const provider = new Iso24495PlainEnglishProvider();
  await provider.serveStdio();
}
