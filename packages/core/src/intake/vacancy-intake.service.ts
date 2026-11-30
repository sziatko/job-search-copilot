import { forUser, type Unscoped, type UserTx } from '../db/for-user';
import { getPrisma } from '../db/prisma-client';
import { InvalidIntakeEntryError } from '../domain/errors';
import { matchKeys } from '../domain/identity';
import { usablePostingText } from '../domain/posting-text';
import { firstStatus } from '../domain/status';
import { lockVacancies, tagNewVacancies } from '../domain/tags';
import { normalizeApplyUrl } from '../domain/url';
import type {
  IntakeItemResult,
  IntakeResult,
  PostingTextInput,
  VacancyIntakeInput,
} from './vacancy-intake';

const REQUIRED = 'applyUrl (an http(s) link), company and title are all required';

interface PreparedEntry {
  applyUrl: string;
  company: string;
  title: string;
  companyKey: string | null;
  titleKey: string | null;
  source: string | null;
}

/** Normalizes every input value; null when the entry lacks a usable url, a company or
 * a title. */
function prepare(entry: VacancyIntakeInput): PreparedEntry | null {
  const applyUrl = normalizeApplyUrl(entry.applyUrl);
  const company = entry.company.trim();
  const title = entry.title.trim();
  if (!applyUrl || !company || !title) return null;
  return {
    applyUrl,
    company,
    title,
    ...matchKeys(company, title),
    source: entry.source?.trim() || null,
  };
}

/**
 * How a posting enters `Vacancy` unanalysed (ADR-0033): a new one is created in NEW, without
 * text, a known one is answered as a duplicate and left untouched. The text comes after, by
 * id (`saveTexts`). Per user: another user's vacancies are never a duplicate (`forUser`,
 * ADR-0038).
 */
export class VacancyIntakeService {
  /** @param db defaults (on construction, not import) to the lazy process-wide client —
   *   same rationale as VacancyService. Nest passes its managed client. */
  constructor(private readonly db: Unscoped = getPrisma()) {}

  /** One posting; `tags` go on it only if this call creates it. An entry without an http(s)
   * url, a company or a title is an error, not a silent skip. */
  async intake(userId: string, entry: VacancyIntakeInput, tags?: string[]): Promise<IntakeResult> {
    const prepared = prepare(entry);
    if (!prepared) throw new InvalidIntakeEntryError(REQUIRED);
    const [result] = await this.take(userId, [prepared], tags);
    return result;
  }

  /**
   * A batch, in order and in one transaction, so a later entry can match an earlier one:
   * one result per entry, with its url as sent. `tags` go on the vacancies this call
   * created only (who brought them). One unusable entry fails the whole call, naming its
   * index.
   */
  async intakeMany(
    userId: string,
    entries: VacancyIntakeInput[],
    tags?: string[],
  ): Promise<{ items: IntakeItemResult[] }> {
    const prepared = entries.map((entry, i) => {
      const ready = prepare(entry);
      if (!ready) throw new InvalidIntakeEntryError(`Entry ${i}: ${REQUIRED}`);
      return ready;
    });
    const results = await this.take(userId, prepared, tags);
    return { items: results.map((result, i) => ({ ...result, applyUrl: entries[i].applyUrl })) };
  }

  /**
   * The posting texts, in one transaction. Never overwrites and moves no status: a text
   * under MIN_TEXT_LENGTH (a captcha page), a row that has text already, an unknown id or
   * another user's is skipped. The transports cap the items (a text is up to
   * `MAX_LENGTH.fullText`, the body 5 MB).
   */
  saveTexts(
    userId: string,
    items: PostingTextInput[],
  ): Promise<{ saved: number[]; skipped: number[] }> {
    return forUser(this.db, userId).$transaction(async (db) => {
      // In id order, as every batch write takes them, or a batch in another order deadlocks.
      const known = await lockVacancies(
        db,
        userId,
        items.map((item) => item.id),
      );
      const saved: number[] = [];
      const skipped: number[] = [];
      for (const { id, fullText } of items) {
        const text = usablePostingText(fullText);
        const { count } =
          text && known.has(id)
            ? await db.vacancy.updateMany({
                where: { id, fullText: null },
                data: { fullText: text },
              })
            : { count: 0 };
        (count === 1 ? saved : skipped).push(id);
      }
      return { saved, skipped };
    });
  }

  private take(userId: string, entries: PreparedEntry[], tags: string[] = []) {
    return forUser(this.db, userId).$transaction(
      async (db) => {
        const results: IntakeResult[] = [];
        for (const entry of entries) results.push(await intakeOne(db, userId, entry));
        const created = results.flatMap((r) => (r.outcome === 'created' ? [r.id] : []));
        await tagNewVacancies(db, userId, created, tags);
        return results;
      },
      // A fixed ceiling, sized for the transports' batch cap (mcp's BATCH_MAX, the intake
      // DTO's @ArrayMaxSize) over a remote DB.
      { timeout: 60_000 },
    );
  }
}

/**
 * Match by url, else by (companyKey, titleKey), oldest row — the same posting
 * re-published under a new link (`identity.ts`). A miss creates the vacancy in NEW. A hit
 * is left untouched: never a status, a source or an analysis.
 */
async function intakeOne(db: UserTx, userId: string, entry: PreparedEntry): Promise<IntakeResult> {
  const select = { id: true, fullText: true } as const;
  const byUrl = await db.vacancy.findUnique({
    where: { userId_applyUrl: { userId, applyUrl: entry.applyUrl } },
    select,
  });
  if (byUrl) {
    return { outcome: 'duplicate', id: byUrl.id, matchedBy: 'url', needsText: !byUrl.fullText };
  }
  const byName =
    entry.companyKey && entry.titleKey
      ? await db.vacancy.findFirst({
          where: { companyKey: entry.companyKey, titleKey: entry.titleKey },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select,
        })
      : null;
  if (byName) {
    return { outcome: 'duplicate', id: byName.id, matchedBy: 'name', needsText: !byName.fullText };
  }
  const { id } = await db.vacancy.create({
    data: { ...entry, userId, ...firstStatus(new Date()) },
    select: { id: true },
  });
  return { outcome: 'created', id, needsText: true };
}
