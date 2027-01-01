import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http, type RequestHandler } from 'msw';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  API_URL,
  buildHandlers,
  type FakeVacancy,
  fakeVacancy,
  holdGet,
} from '@/test/msw/handlers';
import { mswServer } from '@/test/msw/server';
import { renderAt } from '@/test/renderAt';
import {
  expectLoadedPage,
  expectLoadedTable,
  expectSkeletonPage,
  expectSkeletonTable,
} from '@/test/skeleton';

/** `first` go in front of the fake's own handlers — a `holdGet` must. */
function renderWithRows(path: string, rows: FakeVacancy[], ...first: RequestHandler[]) {
  mswServer.use(...first, ...buildHandlers(rows));
  return renderAt(path);
}

/** The writes the page sent, as `METHOD /path`. */
function recordWrites(): string[] {
  const writes: string[] = [];
  mswServer.events.on('request:start', ({ request }) => {
    if (request.method !== 'GET') {
      writes.push(`${request.method} ${new URL(request.url).pathname}`);
    }
  });
  return writes;
}

/** The card whose heading matches `name` — a region it names. */
async function card(name: RegExp) {
  return within(await screen.findByRole('region', { name }));
}

const applied = () =>
  fakeVacancy({
    id: 1,
    company: 'Acme',
    title: 'Backend Engineer',
    fullText: 'We build things.',
    status: 'APPLIED',
    salaryInApplication: '90 PLN/h',
    sentCoverLetter: true,
    timeline: [
      { status: 'NOT_REVIEWED', createdAt: '2026-09-01T00:00:00.000Z' },
      { status: 'APPLIED', createdAt: '2026-09-03T00:00:00.000Z' },
    ],
    comments: [
      { id: 1, createdAt: '2026-09-01T00:00:00.000Z', body: 'Strong match.', source: 'ANALYZER' },
      { id: 2, createdAt: '2026-09-03T00:00:00.000Z', body: 'Sent the CV.', source: 'USER' },
    ],
  });

describe('VacancyPage', () => {
  afterEach(() => {
    mswServer.events.removeAllListeners();
    vi.restoreAllMocks();
  });

  it('shows the header, the timeline, the comments, the details and the other vacancies', async () => {
    renderWithRows('/vacancies/1', [
      applied(),
      fakeVacancy({ id: 2, company: 'Acme', title: 'Frontend Engineer' }),
      fakeVacancy({ id: 3, company: 'Globex', title: 'Data Engineer' }),
    ]);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Backend Engineer' }),
    ).toBeInTheDocument();
    expect(screen.getByText('We build things.')).toBeInTheDocument();
    // Past APPLIED, the pipeline select.
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveValue('APPLIED');

    const timeline = await card(/status history/i);
    expect(timeline.getByText('Not reviewed')).toBeInTheDocument();
    expect(timeline.getByText('Applied')).toBeInTheDocument();

    const comments = await card(/^comments/i);
    expect(comments.getByText('2 entries')).toBeInTheDocument();
    expect(comments.getByText('LLM analysis')).toBeInTheDocument();
    expect(comments.getByText('Sent the CV.')).toBeInTheDocument();

    const details = await card(/^details$/i);
    // What the user entered when applying, not necessarily the listing's figure.
    expect(details.getByText('90 PLN/h')).toBeInTheDocument();
    expect(details.getByText('Cover letter sent').nextSibling).toHaveTextContent('Yes');
    expect(details.getByText('example.com')).toBeInTheDocument();

    // The company's others, this one left out.
    const others = await card(/other vacancies at acme/i);
    expect(await others.findByText('Frontend Engineer')).toBeInTheDocument();
    expect(others.getByText('1 vacancy')).toBeInTheDocument();
    expect(others.queryByText('Backend Engineer')).not.toBeInTheDocument();
    expect(others.queryByText('Data Engineer')).not.toBeInTheDocument();
    expect(others.getByRole('link', { name: /open vacancy details/i })).toHaveAttribute(
      'href',
      '/vacancies/2',
    );
  });

  const tab = (page: string) =>
    waitFor(() => expect(document.title).toBe(`${page} · Job Search Copilot`));

  it('names the browser tab after the vacancy and its company', async () => {
    renderWithRows('/vacancies/1', [applied()]);

    await tab('Backend Engineer at Acme');
  });

  it('names the browser tab "Vacancy details" while the vacancy loads', async () => {
    document.title = '';
    const hold = holdGet('/vacancies/1');
    renderWithRows('/vacancies/1', [applied()], hold.handler);

    await expectSkeletonPage();
    await tab('Vacancy details');
    hold.release();
  });

  it('names the browser tab "Vacancy details" when the vacancy fails to load', async () => {
    document.title = '';
    renderWithRows(
      '/vacancies/1',
      [applied()],
      http.get(`${API_URL}/vacancies/1`, () => new HttpResponse(null, { status: 500 })),
    );

    expect(await screen.findByText(/failed to load the vacancy/i)).toBeInTheDocument();
    await tab('Vacancy details');
  });

  it('names the browser tab "Vacancy details" when a loaded vacancy fails to refetch', async () => {
    const { client } = renderWithRows('/vacancies/1', [applied()]);
    await tab('Backend Engineer at Acme');

    mswServer.use(
      http.get(`${API_URL}/vacancies/1`, () => new HttpResponse(null, { status: 500 })),
    );
    await client.invalidateQueries();

    expect(await screen.findByText(/failed to load the vacancy/i)).toBeInTheDocument();
    await tab('Vacancy details');
  });

  it('names the browser tab "Vacancy details" for an unknown id', async () => {
    document.title = '';
    renderWithRows('/vacancies/42', [applied()]);

    expect(await screen.findByText('Vacancy not found.')).toBeInTheDocument();
    await tab('Vacancy details');
  });

  it('shows the tags in the header', async () => {
    renderWithRows('/vacancies/1', [
      fakeVacancy({ tags: [{ id: 1, name: 'Remote', tone: 'GREEN' }] }),
    ]);

    expect(
      within(await screen.findByRole('list', { name: 'Tags' })).getByText('Remote'),
    ).toBeInTheDocument();
  });

  it('adds a tag through the dialog, waits for the server, and removes it by its ×', async () => {
    const rows = [fakeVacancy({ id: 1 })];
    // In `first`: the fake `renderWithRows` builds knows no tag no row carries.
    renderWithRows(
      '/vacancies/1',
      rows,
      ...buildHandlers(rows, [{ id: 1, name: 'Remote', tone: 'GREEN' }]),
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Add tag' }));
    const modal = within(await screen.findByRole('dialog', { name: 'Add a tag' }));
    await user.click(await modal.findByRole('button', { name: 'Remote' }));

    const tags = within(await screen.findByRole('list', { name: 'Tags' }));
    expect(tags.getByText('Remote')).toBeInTheDocument();
    expect(rows[0].tags.map((tag) => tag.name)).toEqual(['Remote']);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add tag' })).toHaveFocus());

    await user.click(tags.getByRole('button', { name: 'Remove tag Remote' }));

    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Tags' })).not.toBeInTheDocument(),
    );
    expect(rows[0].tags).toEqual([]);
  });

  it("quotes the server when it refuses a tag, and the header's tags stay", async () => {
    const remote = { id: 1, name: 'Remote', tone: 'GREEN' } as const;
    renderWithRows(
      '/vacancies/1',
      [fakeVacancy({ id: 1, tags: [remote] })],
      http.post(`${API_URL}/vacancies/tags`, () =>
        HttpResponse.json({ message: 'That vacancy is gone' }, { status: 404 }),
      ),
    );

    await userEvent.click(await screen.findByRole('button', { name: 'Remove tag Remote' }));

    expect(await screen.findByText('That vacancy is gone')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove tag Remote' })).toBeInTheDocument();
    const addTag = screen.getByRole('button', { name: 'Add tag' });
    expect(addTag).toHaveFocus();
    expect(addTag).toHaveAttribute('aria-disabled', 'false');
  });

  it('moves focus from a removed tag to the next ×, then Add tag', async () => {
    const remote = { id: 1, name: 'Remote', tone: 'GREEN' } as const;
    const contract = { id: 2, name: 'Contract', tone: 'GREY' } as const;
    renderWithRows('/vacancies/1', [fakeVacancy({ id: 1, tags: [contract, remote] })]);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Remove tag Contract' }));
    const next = screen.getByRole('button', { name: 'Remove tag Remote' });
    expect(next).toHaveFocus();
    // Not optimistic: the chip stays until the refetch.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Remove tag Contract' })).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(next).toHaveAttribute('aria-disabled', 'false'));

    await user.click(next);
    expect(screen.getByRole('button', { name: 'Add tag' })).toHaveFocus();
  });

  it('asks for the other vacancies by company, whatever its spelling (ADR-0032)', async () => {
    const asked: (string | null)[] = [];
    mswServer.events.on('request:start', ({ request }) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/vacancies')) asked.push(url.searchParams.get('sameCompanyAs'));
    });
    renderWithRows('/vacancies/1', [applied()]);

    await card(/other vacancies at acme/i);
    await waitFor(() => expect(asked).toEqual(['Acme']));
  });

  it('draws a skeleton of the header and the cards while the vacancy loads', async () => {
    const hold = holdGet('/vacancies/1');
    renderWithRows(
      '/vacancies/1',
      [applied(), fakeVacancy({ id: 2, company: 'Acme', title: 'Frontend Engineer' })],
      hold.handler,
    );

    const page = await expectSkeletonPage();
    const facts = within(page).getAllByTestId('fact-row').length;
    hold.release();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Backend Engineer' }),
    ).toBeInTheDocument();
    // The other vacancies load after it, with skeleton rows of their own.
    await (await card(/other vacancies at acme/i)).findByText('Frontend Engineer');
    expectLoadedPage();
    // A skeleton row for each fact the details card lists.
    expect(screen.getAllByTestId('fact-row')).toHaveLength(facts);
  });

  it('shows the texts that need no data while the vacancy loads, and bars for the rest', async () => {
    const hold = holdGet('/vacancies/1');
    renderWithRows('/vacancies/1', [applied()], hold.handler);

    const page = within(await expectSkeletonPage());
    for (const text of [
      'Status history',
      'Description',
      'Comments & history',
      'Details',
      'Other vacancies at',
      'Match score',
      'Recommendation',
      'Salary',
      'Tailored resume used',
      'Cover letter sent',
      'Source',
      'Status changed',
      'Last updated',
      'Vacancy ID',
      'Added',
      'Vacancy',
      'Score',
      'Status',
    ]) {
      expect(page.getByText(text)).toBeInTheDocument();
    }
    expect(page.getAllByTestId('skeleton-step')).toHaveLength(2);
    expect(page.getAllByTestId('skeleton-comment')).toHaveLength(1);
    expect(page.getAllByTestId('skeleton-comment-form')).toHaveLength(1);
    // The header row and three of placeholders.
    const table = within(page.getByRole('table', { hidden: true }));
    expect(table.getAllByRole('row', { hidden: true })).toHaveLength(4);
    // Nothing in the placeholder takes the focus.
    expect(page.getByRole('table', { hidden: true }).closest('[inert]')).not.toBeNull();
    // None of it is read out: only the loading text and the Back link are.
    expect(page.queryByRole('heading')).not.toBeInTheDocument();
    expect(page.queryByRole('table')).not.toBeInTheDocument();
    hold.release();
  });

  it('draws skeleton rows under the other vacancies header while they load', async () => {
    const hold = holdGet('/vacancies');
    renderWithRows(
      '/vacancies/1',
      [applied(), fakeVacancy({ id: 2, company: 'Acme', title: 'Data Engineer' })],
      hold.handler,
    );

    const others = await card(/other vacancies at acme/i);
    const table = await expectSkeletonTable('Vacancy', 1, others);
    hold.release();
    await expectLoadedTable(table, 'Data Engineer');
  });

  it('says "No posting text" in place of the text of a vacancy that has none', async () => {
    renderWithRows('/vacancies/1', [fakeVacancy({ id: 1, fullText: null })]);

    const description = await card(/^description$/i);
    expect(description.getByText('No posting text')).toBeInTheDocument();
  });

  it('says "Not analysed yet" in place of the score of a vacancy with no analysis', async () => {
    renderWithRows('/vacancies/1', [
      fakeVacancy({
        id: 1,
        status: 'NEW',
        matchScore: null,
        recommendation: null,
        estimationComment: null,
      }),
    ]);

    await screen.findByRole('heading', { level: 1, name: 'Backend Engineer' });
    expect(screen.getByText('Not analysed yet')).toBeInTheDocument();
    // No score anywhere: the Details card draws a dash.
    expect(screen.queryByText(/^\d+%$/)).not.toBeInTheDocument();
  });

  it('shows the score, not "Not analysed yet", once there is an analysis', async () => {
    renderWithRows('/vacancies/1', [fakeVacancy({ id: 1, matchScore: 80 })]);

    await screen.findByRole('heading', { level: 1, name: 'Backend Engineer' });
    // The header's score, and the Details card's.
    expect(screen.getAllByText('80%')).toHaveLength(2);
    expect(screen.queryByText('Not analysed yet')).not.toBeInTheDocument();
  });

  it('says so for an unknown id', async () => {
    renderWithRows('/vacancies/42', [fakeVacancy({ id: 1 })]);

    expect(await screen.findByText('Vacancy not found.')).toBeInTheDocument();
  });

  it('moves a triage status through the vacancy endpoint', async () => {
    const success = vi.spyOn(toast, 'success');
    const rows = [fakeVacancy({ id: 1, status: 'NOT_REVIEWED' })];
    const writes = recordWrites();
    renderWithRows('/vacancies/1', rows);

    await userEvent.selectOptions(await screen.findByRole('combobox'), 'UNAVAILABLE');

    const timeline = await card(/status history/i);
    expect(await timeline.findByText('Unavailable')).toBeInTheDocument();
    expect(writes).toEqual(['PATCH /api/v1/vacancies/1/status']);
    expect(rows[0].status).toBe('UNAVAILABLE');
    expect(success).toHaveBeenCalledWith('Moved to Unavailable', {
      description: expect.stringContaining(' — '),
    });
  });

  it('saves for later through its dialog, with the comment', async () => {
    const success = vi.spyOn(toast, 'success');
    const rows = [fakeVacancy({ id: 1, status: 'NOT_REVIEWED' })];
    const writes = recordWrites();
    renderWithRows('/vacancies/1', rows);

    await userEvent.selectOptions(await screen.findByRole('combobox'), 'SAVED_FOR_LATER');
    // Nothing written until the dialog is sent.
    const dialog = within(screen.getByRole('dialog'));
    expect(writes).toEqual([]);
    await userEvent.type(dialog.getByRole('textbox', { name: 'Comment' }), 'Back in May.');
    await userEvent.click(dialog.getByRole('button', { name: 'Save for later' }));

    const comments = await card(/^comments/i);
    expect(await comments.findByText('Back in May.')).toBeInTheDocument();
    expect(writes).toEqual(['PATCH /api/v1/vacancies/1/status']);
    expect(rows[0].status).toBe('SAVED_FOR_LATER');
    expect(success).toHaveBeenCalledWith('Moved to Saved for later', {
      description: expect.stringContaining(' — '),
    });
  });

  it('writes nothing when the Save for later dialog is cancelled', async () => {
    const rows = [fakeVacancy({ id: 1, status: 'NOT_REVIEWED' })];
    const writes = recordWrites();
    renderWithRows('/vacancies/1', rows);

    await userEvent.selectOptions(await screen.findByRole('combobox'), 'SAVED_FOR_LATER');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(writes).toEqual([]);
    expect(rows[0].status).toBe('NOT_REVIEWED');
  });

  /** The status select's options, as labels, in order. */
  function statusOptions() {
    const select = screen.getByRole('combobox', { name: 'Status' }) as HTMLSelectElement;
    return [...select.options].map((option) => option.textContent);
  }

  const unanalysed = { matchScore: null, recommendation: null, estimationComment: null } as const;

  it("offers a NEW vacancy only the row buttons' Filter out, under its own status", async () => {
    const rows = [fakeVacancy({ id: 1, status: 'NEW', ...unanalysed })];
    const writes = recordWrites();
    renderWithRows('/vacancies/1', rows);

    expect(await screen.findByRole('combobox')).toHaveValue('NEW');
    expect(statusOptions()).toEqual(['New', 'Filtered out']);

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'FILTERED_OUT');
    await waitFor(() => expect(rows[0].status).toBe('FILTERED_OUT'));
    expect(writes).toEqual(['PATCH /api/v1/vacancies/1/status']);
    // Unanalysed, so it can go back to the queue — or on to triage.
    await waitFor(() => expect(statusOptions()).toEqual(['Filtered out', 'New', ...TRIAGE]));
  });

  /** The /vacancies actions' labels, in the select's order. */
  const TRIAGE = ['Not reviewed', 'Saved for later', 'Declined', 'Unavailable', 'Applied'];
  const skipped = { status: 'FILTERED_OUT', recommendation: 'SKIP', matchScore: 20 } as const;

  it('puts an unanalysed FILTERED_OUT vacancy back in the queue', async () => {
    const rows = [fakeVacancy({ id: 1, status: 'FILTERED_OUT', ...unanalysed })];
    renderWithRows('/vacancies/1', rows);

    expect(await screen.findByRole('combobox')).toHaveValue('FILTERED_OUT');
    expect(statusOptions()).toEqual(['Filtered out', 'New', ...TRIAGE]);
    expect(screen.getByRole('combobox', { name: 'Status' })).toBeEnabled();

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'NEW');
    await waitFor(() => expect(rows[0].status).toBe('NEW'));
  });

  it('offers an analysed FILTERED_OUT vacancy the /vacancies actions, never the queue', async () => {
    renderWithRows('/vacancies/1', [fakeVacancy({ id: 1, ...skipped })]);

    // The server refuses NEW on an analysed row.
    expect(await screen.findByRole('combobox')).toHaveValue('FILTERED_OUT');
    expect(statusOptions()).toEqual(['Filtered out', ...TRIAGE]);
    expect(screen.getByRole('combobox', { name: 'Status' })).toBeEnabled();
  });

  it('applies to an analysed FILTERED_OUT vacancy through the apply dialog', async () => {
    const rows = [fakeVacancy({ id: 1, ...skipped })];
    const writes = recordWrites();
    renderWithRows('/vacancies/1', rows);

    await userEvent.selectOptions(await screen.findByRole('combobox'), 'APPLIED');
    await userEvent.click(await screen.findByRole('button', { name: 'OK' }));

    await waitFor(() => expect(rows[0].status).toBe('APPLIED'));
    expect(writes).toEqual(['POST /api/v1/vacancies/1/apply']);
    expect(await screen.findByRole('option', { name: 'Action needed' })).toBeInTheDocument();
  });

  it('declines an analysed FILTERED_OUT vacancy only once confirmed', async () => {
    const rows = [fakeVacancy({ id: 1, ...skipped })];
    const writes = recordWrites();
    renderWithRows('/vacancies/1', rows);

    await userEvent.selectOptions(await screen.findByRole('combobox'), 'DECLINED');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(writes).toEqual([]);
    expect(rows[0].status).toBe('FILTERED_OUT');

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'DECLINED');
    await userEvent.click(screen.getByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(rows[0].status).toBe('DECLINED'));
    expect(writes).toEqual(['PATCH /api/v1/vacancies/1/status']);
  });

  it('saves an analysed FILTERED_OUT vacancy for later with the comment', async () => {
    const rows = [fakeVacancy({ id: 1, ...skipped })];
    const writes = recordWrites();
    renderWithRows('/vacancies/1', rows);

    await userEvent.selectOptions(await screen.findByRole('combobox'), 'SAVED_FOR_LATER');
    const dialog = within(screen.getByRole('dialog'));
    await userEvent.type(dialog.getByRole('textbox', { name: 'Comment' }), 'Worth a look.');
    await userEvent.click(dialog.getByRole('button', { name: 'Save for later' }));

    const comments = await card(/^comments/i);
    expect(await comments.findByText('Worth a look.')).toBeInTheDocument();
    expect(writes).toEqual(['PATCH /api/v1/vacancies/1/status']);
    expect(rows[0].status).toBe('SAVED_FOR_LATER');
  });

  it('offers a triage vacancy the /vacancies actions, as before', async () => {
    renderWithRows('/vacancies/1', [fakeVacancy({ id: 1, status: 'SAVED_FOR_LATER' })]);

    expect(await screen.findByRole('combobox')).toHaveValue('SAVED_FOR_LATER');
    expect(statusOptions()).toEqual([
      'Not reviewed',
      'Saved for later',
      'Declined',
      'Unavailable',
      'Applied',
    ]);
    expect(screen.getByRole('combobox', { name: 'Status' })).toBeEnabled();
  });

  it('applies through the apply dialog, which records the application', async () => {
    const success = vi.spyOn(toast, 'success');
    const rows = [fakeVacancy({ id: 1, status: 'NOT_REVIEWED' })];
    const writes = recordWrites();
    renderWithRows('/vacancies/1', rows);

    await userEvent.selectOptions(await screen.findByRole('combobox'), 'APPLIED');
    await userEvent.click(await screen.findByRole('button', { name: 'OK' }));

    await waitFor(() => expect(rows[0].status).toBe('APPLIED'));
    expect(writes).toEqual(['POST /api/v1/vacancies/1/apply']);
    expect(success).toHaveBeenCalledWith('Application submitted!', {
      description: 'Backend Engineer — Acme',
    });
    // Now in the pipeline: the select offers the pipeline's statuses.
    expect(await screen.findByRole('option', { name: 'Action needed' })).toBeInTheDocument();
  });

  it('moves a pipeline status through the one status route', async () => {
    const success = vi.spyOn(toast, 'success');
    const rows = [applied()];
    const writes = recordWrites();
    renderWithRows('/vacancies/1', rows);

    await userEvent.selectOptions(await screen.findByRole('combobox'), 'INTERVIEW');

    await waitFor(() => expect(rows[0].status).toBe('INTERVIEW'));
    expect(writes).toEqual(['PATCH /api/v1/vacancies/1/status']);
    await waitFor(() =>
      expect(success).toHaveBeenCalledWith('Moved to Interview', {
        description: 'Backend Engineer — Acme',
      }),
    );
  });

  it('adds a comment, then shows it', async () => {
    const success = vi.spyOn(toast, 'success');
    const rows = [fakeVacancy({ id: 1, status: 'NOT_REVIEWED' })];
    const writes = recordWrites();
    renderWithRows('/vacancies/1', rows);

    await userEvent.type(
      await screen.findByRole('textbox', { name: /add a comment/i }),
      'Ask about the rate.{Enter}',
    );

    const comments = await card(/^comments/i);
    expect(await comments.findByText('Ask about the rate.')).toBeInTheDocument();
    expect(writes).toEqual(['POST /api/v1/vacancies/1/comments']);
    expect(comments.getByRole('textbox', { name: /add a comment/i })).toHaveValue('');
    expect(success).toHaveBeenCalledWith('Comment added');
  });

  it('is linked from each row of /vacancies', async () => {
    renderWithRows('/vacancies?status=ALL', [
      fakeVacancy({ id: 7, status: 'NOT_REVIEWED' }),
      fakeVacancy({ id: 8, status: 'SAVED_FOR_LATER', applyUrl: 'https://example.com/8' }),
    ]);
    await screen.findAllByRole('link', { name: /open vacancy details/i });
    expect(
      screen
        .getAllByRole('link', { name: /open vacancy details/i })
        .map((link) => link.getAttribute('href')),
    ).toEqual(expect.arrayContaining(['/vacancies/7', '/vacancies/8']));
  });

  it('is linked from each row of the application tracker', async () => {
    renderWithRows('/applications', [fakeVacancy({ id: 8, status: 'APPLIED' })]);

    expect(await screen.findByRole('link', { name: /open vacancy details/i })).toHaveAttribute(
      'href',
      '/vacancies/8',
    );
  });
});
