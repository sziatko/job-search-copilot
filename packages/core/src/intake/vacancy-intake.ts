/** One posting to take in. Raw — the service normalizes, and refuses an entry whose url is
 * not http(s) or whose company or title is blank. Matched by url, else by name
 * (`identity.ts`). The text comes later, by id (`saveTexts`). */
export interface VacancyIntakeInput {
  applyUrl: string;
  company: string;
  title: string;
  /** Where it was found (`justjoin`, `linkedin`, …). Stored on a new vacancy only. */
  source?: string | null;
}

/** What intake did with one entry. `needsText`: the vacancy has no posting text after the
 * call. `matchedBy: 'name'` on a duplicate is the trace of a possible false match: another
 * posting with the same company and title. */
export type IntakeResult =
  | { outcome: 'created'; id: number; needsText: boolean }
  | { outcome: 'duplicate'; id: number; matchedBy: 'url' | 'name'; needsText: boolean };

/** One entry's result in a batch, with its url as sent, so the caller finds it in its list. */
export type IntakeItemResult = IntakeResult & { applyUrl: string };

/** Max texts per `saveTexts` call: `MAX_LENGTH.fullText` characters each, up to two bytes
 * per character in Cyrillic, under the 5 MB body limit. Enforced by the transports. */
export const POSTING_TEXTS_MAX = 10;

/** One posting's text, by the id intake answered. */
export interface PostingTextInput {
  id: number;
  fullText: string;
}
