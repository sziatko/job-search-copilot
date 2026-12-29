import {
  IconBan,
  IconBookmark,
  IconCheck,
  IconCross,
  IconFilter,
  IconUndo,
} from '@/components/icons';
import { Button, type ButtonVariant } from '@/components/ui/Button';
import { DetailsLink } from '@/components/ui/DetailsLink';
import { ExpandableText } from '@/components/ui/ExpandableText';
import { ScorePill } from '@/components/ui/ScorePill';
import { type Column, type ColumnSort, Table, type TableSort } from '@/components/ui/Table';
import {
  AddTagButton,
  CommentSkeleton,
  CompanyHistoryButton,
  DateCell,
  IconsSkeleton,
  LineSkeleton,
  PillSkeleton,
  RoleMeta,
  RoleTitle,
  RowError,
  TagSkeleton,
} from '@/components/ui/TableCells';
import { Tip } from '@/components/ui/Tip';
import { isPipelineStatus } from '@/lib/applications/types';
import { shortDate } from '@/lib/dates';
import type { TagRef } from '@/lib/tags/types';
import {
  ROW_ACTION,
  type RowAction,
  VACANCY_ACTION,
  VACANCY_SORT,
  type VacancyAction,
  type VacancyListItem,
  type VacancySort,
} from '@/lib/vacancies/types';
import { AnalysisComment } from './AnalysisComment';
import { CopyVacancyButton } from './CopyVacancyButton';
import { RecommendationTag } from './RecommendationTag';
import { StatusTag } from './StatusTag';
import { VacancyTags } from './VacancyTags';

/** One button per action, in the order they render. Total over `RowAction`, so a
 * new action cannot ship without a control. A status's *tag*
 * text ("Applied") is a state, not an instruction — hence separate verbs. Which ones
 * confirm first is `useVacancyRows`' call, not this map's. `variant` is the hover: the colour of
 * the status the action gives, grey where that status is grey. */
const ROW_BUTTONS: Record<
  RowAction,
  { verb: string; Icon: typeof IconCheck; variant?: ButtonVariant }
> = {
  APPLIED: { verb: 'Apply', Icon: IconCheck, variant: 'iconGood' },
  DECLINED: { verb: 'Decline', Icon: IconCross, variant: 'iconDanger' },
  SAVED_FOR_LATER: { verb: 'Save for later', Icon: IconBookmark, variant: 'iconSaved' },
  UNAVAILABLE: { verb: 'Mark unavailable', Icon: IconBan },
  NOT_REVIEWED: { verb: 'Mark not reviewed', Icon: IconUndo },
  FILTERED_OUT: { verb: 'Filter out', Icon: IconFilter },
  NEW: { verb: 'Back to queue', Icon: IconUndo },
};
/** The /vacancies actions, in ROW_BUTTONS' order. */
const VACANCY_ACTIONS = (Object.keys(ROW_BUTTONS) as RowAction[]).filter(
  (action): action is VacancyAction => action in VACANCY_ACTION,
);

/** What overrules a SKIP from the table, in ROW_BUTTONS' order. */
const OVERRULE_ACTIONS: RowAction[] = [
  ROW_ACTION.APPLIED,
  ROW_ACTION.SAVED_FOR_LATER,
  ROW_ACTION.NOT_REVIEWED,
];

/** The status buttons a row gets — the lifecycle the UI enforces (ADR-0033); the
 * vacancy page's select offers the same, and on FILTERED_OUT every /vacancies action
 * (`StatusControl`). A NEW row leaves only for FILTERED_OUT (its other exit is an
 * analysis); a FILTERED_OUT one goes back to the queue while it has no analysis (the
 * server refuses it otherwise), and on to triage once it has one. Any other row gets
 * every /vacancies action but its own — a triage repeat carries no event, and the server
 * refuses it — a pipeline row (one just applied to, until the refetch drops it) counting
 * as Applied. */
export function actionsFor({
  status,
  recommendation,
}: Pick<VacancyListItem, 'status' | 'recommendation'>): RowAction[] {
  if (status === ROW_ACTION.NEW) return [ROW_ACTION.FILTERED_OUT];
  if (status === ROW_ACTION.FILTERED_OUT) {
    return recommendation === null ? [ROW_ACTION.NEW] : OVERRULE_ACTIONS;
  }
  const own = isPipelineStatus(status) ? VACANCY_ACTION.APPLIED : status;
  return VACANCY_ACTIONS.filter((action) => action !== own);
}

/** The placeholders that differ between the two pages' rows: /inbox's is the queue's, with no
 * analysis and three buttons. */
const PLACEHOLDERS = {
  vacancies: {
    score: <PillSkeleton />,
    recommendation: <TagSkeleton />,
    comment: <CommentSkeleton />,
    actions: <IconsSkeleton count={6} />,
  },
  inbox: {
    score: <LineSkeleton width="w-6" />,
    recommendation: <LineSkeleton width="w-6" />,
    comment: <LineSkeleton width="w-6" />,
    actions: <IconsSkeleton count={3} />,
  },
};

/** The rows of /vacancies and /inbox. Vacancy and Comment have no width: the two split
 * what the others leave. */
export function VacancyTable({
  placeholder,
  loading,
  items,
  savingIds,
  rowErrors,
  onActionChange,
  onShowCompanyHistory,
  onAddTag,
  onRemoveTag,
  onEndReached,
  filterKey,
  sort,
  sorts,
}: {
  /** The shape of the rows while they load. */
  placeholder: keyof typeof PLACEHOLDERS;
  loading: boolean;
  items: VacancyListItem[];
  savingIds: Set<number>;
  rowErrors: Map<number, string>;
  onActionChange: (id: number, status: RowAction) => void;
  /** Better than a per-row modal: the rows are virtualized, so anything mounted
   * inside one unmounts as soon as it scrolls out of the window. */
  onShowCompanyHistory: (company: string, vacancyId: number) => void;
  /** Opens the page's dialog, for the same reason. */
  onAddTag: (item: VacancyListItem) => void;
  onRemoveTag: (id: number, tag: TagRef) => void;
  onEndReached: () => void;
  /** The page's filter and order: a change scrolls the box back to the top. */
  filterKey: string;
  sort: TableSort<VacancySort>;
  /** The orders the page offers; a column of any other has a plain header. */
  sorts: readonly VacancySort[];
}) {
  const offered = (sides: ColumnSort<VacancySort>) =>
    sorts.includes(sides.desc) ? sides : undefined;
  const shapes = PLACEHOLDERS[placeholder];
  const columns: Column<VacancyListItem, VacancySort>[] = [
    {
      header: 'Added',
      sort: offered({ desc: VACANCY_SORT.newest, asc: VACANCY_SORT.oldest }),
      width: 90,
      cell: (item) => <DateCell date={shortDate(item.createdAt)} />,
      skeleton: <LineSkeleton width="w-12" />,
    },
    {
      header: 'Vacancy',
      skeleton: (
        <>
          <LineSkeleton width="w-3/5" height="h-5" />
          <LineSkeleton width="w-2/5" height="h-5" />
        </>
      ),
      cell: (item) => (
        <>
          <RoleTitle title={item.title} href={item.applyUrl} />
          <RoleMeta company={item.company} id={item.id}>
            <CompanyHistoryButton
              company={item.company}
              matchCount={item.companyMatchCount}
              onClick={() => onShowCompanyHistory(item.company, item.id)}
            />
            <AddTagButton saving={savingIds.has(item.id)} onClick={() => onAddTag(item)} />
          </RoleMeta>
          <VacancyTags
            tags={item.tags}
            dense
            edit={{
              saving: savingIds.has(item.id),
              onRemove: (tag) => onRemoveTag(item.id, tag),
            }}
          />
        </>
      ),
    },
    {
      header: 'Score',
      sort: offered({ desc: VACANCY_SORT.highestScore, asc: VACANCY_SORT.lowestScore }),
      width: 90,
      // No analysis, no score. Same rule as the modal's cell — one field decides, so
      // the two cannot disagree.
      cell: (item) => <ScorePill score={item.hasAnalysis ? item.matchScore : null} />,
      skeleton: shapes.score,
    },
    {
      header: 'Rec.',
      sort: offered({ desc: VACANCY_SORT.recommended, asc: VACANCY_SORT.leastRecommended }),
      width: 120,
      cell: (item) => <RecommendationTag recommendation={item.recommendation} />,
      skeleton: shapes.recommendation,
    },
    {
      header: 'Comment',
      skeleton: shapes.comment,
      cell: (item) =>
        item.estimationComment ? (
          <ExpandableText>
            <AnalysisComment text={item.estimationComment} />
          </ExpandableText>
        ) : (
          '—'
        ),
    },
    {
      header: 'Status',
      // The lifecycle from its start.
      sort: offered({
        desc: VACANCY_SORT.statusDesc,
        asc: VACANCY_SORT.statusAsc,
        first: 'asc',
      }),
      width: 150,
      cell: (item) => <StatusTag status={item.status} />,
      skeleton: <TagSkeleton />,
    },
    {
      header: 'Action',
      width: 252,
      skeleton: shapes.actions,
      cell: (item) => {
        const saving = savingIds.has(item.id);
        // Once applied, the row's status moves on /applications only.
        const applied = isPipelineStatus(item.status);
        return (
          <>
            {/* The status buttons all mean the same thing — a status change — so they
                save and disable together. Only Apply and Decline confirm first; see
                requestActionChange. Icons rather than text (the `Tip` is the
                label): words per row, repeated down every row, are what made this
                column the widest one. */}
            <div className="flex flex-wrap items-center gap-2">
              <CopyVacancyButton
                id={item.id}
                company={item.company}
                title={item.title}
                applyUrl={item.applyUrl}
                disabled={saving}
              />
              {actionsFor(item).map((action) => {
                const { verb, Icon, variant = 'icon' } = ROW_BUTTONS[action];
                return (
                  <Button
                    key={action}
                    variant={variant}
                    disabled={saving || applied}
                    onClick={() => onActionChange(item.id, action)}
                  >
                    <Icon />
                    <Tip>{verb}</Tip>
                  </Button>
                );
              })}
              <DetailsLink id={item.id} />
            </div>
            <RowError>{rowErrors.get(item.id)}</RowError>
          </>
        );
      },
    },
  ];

  return (
    <Table
      label="Vacancies"
      columns={columns}
      sort={sort}
      items={items}
      loading={loading}
      minWidth={1200}
      virtual={{ onEndReached, resetKey: filterKey }}
    />
  );
}
