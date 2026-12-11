// Shared deterministic NLP, readability, sentence-splitting, and audit utilities for voice-profile@0.1 providers.
// Strictly zero external dependencies.
import type { VoiceTextMetrics } from '../../lib/types.mts';

export interface ReplacementRule {
  readonly id: string;
  readonly pattern: RegExp;
  readonly replacement: string;
  readonly reason: string;
}

export interface ReplacementHit {
  readonly ruleId: string;
  readonly matched: string;
  readonly replacement: string;
  readonly reason: string;
}

export function normalizeWhitespace(text: string): string {
  return String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function splitSentences(text: string): string[] {
  const cleaned = normalizeWhitespace(text)
    .replace(/^\s*(?:\d+\.|[-•*]|Step\s+\d+:)\s+/gm, '')
    .replace(/\n+/g, ' ');
  if (!cleaned) return [];
  // Protect common abbreviations and version numbers briefly
  const safe = cleaned
    .replace(/\b(e\.g|i\.e|vs|Dr|Mr|Ms|Mrs|Prof|Inc|Ltd|etc)\./gi, '$1__DOT__')
    .replace(/(\d)\.(\d)/g, '$1__DOT__$2');
  const raw = safe
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.replace(/__DOT__/g, '.').trim())
    .filter(Boolean);
  return raw.length > 0 ? raw : [cleaned];
}

export function extractWords(text: string): string[] {
  return String(text ?? '')
    .replace(/[^\p{L}\p{N}'-]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0 && /[A-Za-z0-9]/.test(w));
}

export function countWords(text: string): number {
  return extractWords(text).length;
}

export function estimateSyllables(word: string): number {
  const clean = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!clean) return 1;
  if (clean.length <= 3) return 1;
  const trimmed = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
  const groups = trimmed.match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups ? groups.length : 1);
}

export function fleschKincaidGrade(text: string): number {
  const words = extractWords(text);
  const sentences = splitSentences(text);
  const wordCount = words.length;
  const sentenceCount = Math.max(1, sentences.length);
  if (wordCount === 0) return 0;
  let syllables = 0;
  for (const w of words) syllables += estimateSyllables(w);
  const grade = 0.39 * (wordCount / sentenceCount) + 11.8 * (syllables / wordCount) - 15.59;
  return Number(Math.max(1, Math.min(20, grade)).toFixed(1));
}

export function preserveCase(source: string, target: string): string {
  if (!source || !target) return target;
  if (source === source.toUpperCase() && /[A-Z]/.test(source) && source.length > 1) {
    return target.toUpperCase();
  }
  const first = source[0];
  if (first && first === first.toUpperCase() && first !== first.toLowerCase()) {
    return target.charAt(0).toUpperCase() + target.slice(1);
  }
  return target;
}

export function applyReplacements(
  input: string,
  rules: readonly ReplacementRule[],
): { readonly text: string; readonly hits: ReplacementHit[] } {
  let out = input;
  const hits: ReplacementHit[] = [];
  for (const rule of rules) {
    const flags = rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`;
    const re = new RegExp(rule.pattern.source, flags);
    out = out.replace(re, (match) => {
      const repl = rule.replacement === '' ? '' : preserveCase(match, rule.replacement);
      hits.push({
        ruleId: rule.id,
        matched: match,
        replacement: repl || '(removed)',
        reason: rule.reason,
      });
      return repl;
    });
  }
  out = out
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/([,;:])\s*([.!?])/g, '$2')
    .replace(/^\s*[,;:]\s*/gm, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return { text: out, hits };
}

export function capitalizeSentence(sentence: string): string {
  const s = sentence
    .trim()
    .replace(/^[,;:\-–—\s]+/, '')
    .replace(/^because\s+(if|when)\b/i, '$1');
  if (!s) return '';
  const capped = s.charAt(0).toUpperCase() + s.slice(1);
  return /[.!?]$/.test(capped) ? capped : `${capped}.`;
}

function isSubordinateLead(fragment: string): boolean {
  return /^(?:before|after|when|if|while|because|although|since|unless|until)\b/i.test(fragment.trim()) && countWords(fragment) <= 8;
}

export function splitLongSentence(sentence: string, maxWords: number): string[] {
  const clean = sentence.trim();
  if (!clean) return [];
  if (countWords(clean) <= maxWords) return [capitalizeSentence(clean)];

  // Split progressively on semicolons, em-dashes, and natural clause boundaries
  const separators: readonly RegExp[] = [
    /\s*;\s+/,
    /\s+[—–]\s+(?:because\s+)?/i,
    /,\s+(?:and|but|while|whereas|although|however|therefore|consequently|because|so that|which)\s+/i,
    /\s+(?:however|therefore|moreover|furthermore|consequently)\s*,?\s+/i,
    /,\s+(?:so|then|ensuring|allowing|providing|enabling)\s+/i,
    /\s+(?:so that|and then|and also)\s+/i,
  ];

  let parts: string[] = [clean];
  for (const sep of separators) {
    const next: string[] = [];
    for (const part of parts) {
      if (countWords(part) <= maxWords) {
        next.push(part);
        continue;
      }
      const split = part
        .split(sep)
        .map((p) => p.trim())
        .filter((p) => countWords(p) >= 3);
      if (split.length > 1) next.push(...split);
      else next.push(part);
    }
    parts = next;
  }

  // Final clause split on commas/infinitives if a chunk still exceeds maxWords, keeping subordinate leads attached
  const finalParts: string[] = [];
  for (const part of parts) {
    if (countWords(part) <= maxWords) {
      finalParts.push(capitalizeSentence(part));
      continue;
    }
    // Try splitting an overly long "to <verb>..." purpose tail into a clear follow-up sentence
    const purposeMatch = part.match(/^(.+?)\s+to\s+(make sure|check|find out|verify|confirm|ensure)\s+(.+)$/i);
    if (purposeMatch && countWords(purposeMatch[1]!) >= 6 && countWords(purposeMatch[3]!) >= 4) {
      finalParts.push(capitalizeSentence(purposeMatch[1]!));
      finalParts.push(capitalizeSentence(`${purposeMatch[2]} ${purposeMatch[3]}`));
      continue;
    }
    const commaChunks = part
      .split(/,\s+/)
      .map((c) => c.trim())
      .filter(Boolean);
    if (commaChunks.length > 1) {
      let acc = '';
      for (let i = 0; i < commaChunks.length; i += 1) {
        const chunk = commaChunks[i]!;
        const candidate = acc ? `${acc}, ${chunk}` : chunk;
        if (acc && !isSubordinateLead(acc) && countWords(candidate) > maxWords) {
          finalParts.push(capitalizeSentence(acc));
          acc = chunk;
        } else {
          acc = candidate;
        }
      }
      if (acc) finalParts.push(capitalizeSentence(acc));
    } else {
      finalParts.push(capitalizeSentence(part));
    }
  }

  return finalParts.filter((s) => countWords(s) >= 2);
}

export function detectPassiveClauses(text: string): string[] {
  const matches = text.match(/\b(?:is|are|was|were|be|been|being)\s+[a-z]+(?:ed|en)\b(?:\s+by\b)?/gi);
  return matches ? [...new Set(matches)] : [];
}

export function detectHedgingTerms(text: string): string[] {
  const matches = text.match(
    /\b(?:might|may|could potentially|potentially|possibly|perhaps|somewhat|sort of|kind of|generally speaking|it seems|it appears|arguably)\b/gi,
  );
  return matches ? [...new Set(matches)] : [];
}

export function computeTransformMetrics(beforeText: string, afterText: string): VoiceTextMetrics {
  const beforeWords = countWords(beforeText);
  const afterWords = countWords(afterText);
  const beforeSents = Math.max(1, splitSentences(beforeText).length);
  const afterSents = Math.max(1, splitSentences(afterText).length);
  const avgBefore = Number((beforeWords / beforeSents).toFixed(1));
  const avgAfter = Number((afterWords / afterSents).toFixed(1));
  const gradeBefore = fleschKincaidGrade(beforeText);
  const gradeAfter = fleschKincaidGrade(afterText);
  const readingTimeSecAfter = Math.max(1, Math.ceil((afterWords / 220) * 60));

  return {
    wordCountBefore: beforeWords,
    wordCountAfter: afterWords,
    sentenceCountBefore: beforeSents,
    sentenceCountAfter: afterSents,
    avgSentenceWordsBefore: avgBefore,
    avgSentenceWordsAfter: avgAfter,
    estimatedGradeBefore: gradeBefore,
    estimatedGradeAfter: gradeAfter,
    readingTimeSecAfter,
  };
}

export function computeAuditMetrics(text: string): {
  readonly wordCount: number;
  readonly sentenceCount: number;
  readonly avgSentenceWords: number;
  readonly maxSentenceWordsFound: number;
  readonly estimatedGrade: number;
} {
  const sentences = splitSentences(text);
  const wordCount = countWords(text);
  const sentenceCount = Math.max(1, sentences.length);
  let maxLen = 0;
  for (const s of sentences) {
    const wc = countWords(s);
    if (wc > maxLen) maxLen = wc;
  }
  return {
    wordCount,
    sentenceCount,
    avgSentenceWords: Number((wordCount / sentenceCount).toFixed(1)),
    maxSentenceWordsFound: maxLen,
    estimatedGrade: fleschKincaidGrade(text),
  };
}
