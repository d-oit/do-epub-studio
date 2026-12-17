import { MAX_FINDINGS, buildMessages } from '@do-epub-studio/reader-core/ai-editorial-prompt';
import {
  extractAssistantText,
  isPromptEcho,
  parseCandidates,
  resolveCitation,
  splitSentences,
  type NumberedChapter,
} from '@do-epub-studio/reader-core/ai-editorial-format';
import type { AssistanceFinding } from '@do-epub-studio/schema';

/**
 * Cloud dispatch client for the allowlisted provider (GOAP-1436, ADR-999 D5).
 *
 * Transport is the Workers AI binding (`env.AI`): stateless single-shot
 * inference inside Cloudflare's network — the lane the provider's data-usage
 * terms cover with zero data retention and no training (evidence recorded in
 * the qualification milestone). No request leaves for a stateful feature, no
 * AI Gateway logging/caching, no batch.
 *
 * Reuses the B-track prompt and parsing contract verbatim (buildMessages →
 * parseCandidates → resolveCitation): the cloud corpus run is therefore
 * measured against the same §3 contract as the local engine, and a model that
 * paraphrases instead of citing verbatim fails grounding exactly like the
 * rejected local 0.5B did. Findings are returned only when every span resolved
 * to a verbatim manuscript substring; an unresolvable citation drops the
 * finding, and a failed draw is an honest refusal — never a fabricated result.
 */

// Pin: live catalog queried via env.AI.models() (2026-12-16): the 3.1-8b
// instruct models were deprecated 2026-11-20; this is the account's fast
// 70b instruct variant — strongest at verbatim-quote JSON adherence.
export const CLOUD_ASSISTANCE_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

/** Findings cap shares one source of truth with the prompt contract. */
const MAX_OUTPUT_TOKENS = 1_024;

export type CloudDispatchOutcome =
  | { status: 'ok'; findings: AssistanceFinding[] }
  | { status: 'no_supported_findings' }
  | { status: 'unavailable'; reason: 'refused' | 'timeout' | 'incomplete_analysis' };

/** The dispatched passages, numbered as citable chapters (`p0`…`pN`). */
function buildChapters(passages: readonly string[]): {
  chapters: NumberedChapter[];
  indexByRef: Map<string, number>;
} {
  const chapters = passages.map((passage, index) => ({
    ref: `p${index}`,
    sentences: splitSentences(passage),
  }));
  const indexByRef = new Map(chapters.map((chapter, index) => [chapter.ref, index]));
  return { chapters, indexByRef };
}

/**
 * Workers AI text generation answers `{ response: string }`; fall back to the
 * shared extractor for string/pipeline shapes so the parsing contract stays
 * identical to the local engine.
 */
function responseText(result: unknown): string | null {
  if (typeof result === 'string') return result;
  if (result !== null && typeof result === 'object' && 'response' in result) {
    const response = result.response;
    if (typeof response === 'string') return response;
  }
  return extractAssistantText(result);
}

/**
 * Runs one review draw against the qualified provider. Throws nothing:
 * every failure mode is a typed, honest refusal the route audits.
 */
export async function dispatchCloudAssistance(
  ai: Ai,
  passages: readonly string[],
): Promise<CloudDispatchOutcome> {
  if (passages.length === 0) {
    // Nothing reviewable is not a clean run — an empty dispatch must never
    // read as "checked, found nothing".
    return { status: 'unavailable', reason: 'incomplete_analysis' };
  }
  const { chapters, indexByRef } = buildChapters(passages);
  const byRef = new Map(chapters.map((chapter) => [chapter.ref, chapter]));
  const messages = buildMessages(chapters);

  let text: string | null;
  try {
    const result: unknown = await ai.run(CLOUD_ASSISTANCE_MODEL, {
      messages,
      max_tokens: MAX_OUTPUT_TOKENS,
      temperature: 0,
    });
    text = responseText(result);
  } catch {
    return { status: 'unavailable', reason: 'refused' };
  }
  if (text === null) {
    return { status: 'unavailable', reason: 'incomplete_analysis' };
  }

  const { candidates, parseable } = parseCandidates(text, ['story', 'logic']);
  if (!parseable || candidates.length > MAX_FINDINGS) {
    return { status: 'unavailable', reason: 'incomplete_analysis' };
  }
  // Echo backstop (probe #4, shared with the local engine): a question that
  // restates the prompt, the demo, or a chapter sentence is a degenerate draw.
  if (candidates.some((candidate) => isPromptEcho(candidate.question, messages))) {
    return { status: 'unavailable', reason: 'incomplete_analysis' };
  }

  const findings: AssistanceFinding[] = [];
  for (const candidate of candidates) {
    // parseCandidates' selection rule admits only story/logic; restated here
    // as the type boundary the wire DTO requires.
    if (candidate.category !== 'story' && candidate.category !== 'logic') continue;
    // Grounding: every span must resolve to a verbatim substring of its cited
    // passage. Any unresolvable citation drops the whole finding — keeping it
    // would fabricate a quote, dropping only the span would silently discard
    // a concern the engine raised.
    const spans: AssistanceFinding['spans'] = [];
    let resolved = candidate.spans.length > 0;
    for (const cited of candidate.spans) {
      const chapter = byRef.get(cited.chapterRef);
      const passageIndex = chapter ? indexByRef.get(chapter.ref) : undefined;
      const passage = passageIndex !== undefined ? (passages[passageIndex] ?? null) : null;
      const quote = chapter ? resolveCitation(chapter, passage, cited) : null;
      if (!chapter || passageIndex === undefined || passage === null || quote === null) {
        resolved = false;
        break;
      }
      spans.push({
        passageIndex,
        quote,
      });
    }
    if (!resolved) continue;
    findings.push({
      category: candidate.category,
      explanation: candidate.question,
      spans,
      uncertainty: candidate.uncertainty,
    });
  }
  return findings.length > 0 ? { status: 'ok', findings } : { status: 'no_supported_findings' };
}
