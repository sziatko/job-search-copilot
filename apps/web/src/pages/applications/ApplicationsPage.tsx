import { useState } from 'react';
import { FilterBar } from '@/components/filters/FilterBar';
import { ListCount, ListFrame } from '@/components/ui/ListFrame';
import { TableOrState } from '@/components/ui/TableOrState';
import { View } from '@/components/ui/View';
import { AddTagModal } from '@/components/vacancies/AddTagModal';
import { ApplyDialog } from '@/components/vacancies/ApplyDialog';
import { CompanyHistoryModal } from '@/components/vacancies/CompanyHistoryModal';
import { type ApplicationListItem, applicationSortSchema } from '@/lib/applications/types';
import { filterChips } from '@/lib/filters';
import { ApplicationsKpis, ApplicationsKpisSkeleton } from './components/ApplicationsKpis';
import { ApplicationsTable } from './components/ApplicationsTable';
import { APPLICATION_FILTERS, useApplications } from './useApplications';

export function ApplicationsPage() {
  const {
    loading,
    loadError,
    total,
    loadMore,
    visibleItems,
    stats,
    statsLoading,
    savingIds,
    rowErrors,
    filters,
    setFilters,
    sort,
    changeStatus,
    editApplication,
    writeTags,
  } = useApplications();
  const [editing, setEditing] = useState<ApplicationListItem | null>(null);
  // Page state, not row state: a virtualized row unmounts as it scrolls out of the window.
  const [addingTag, setAddingTag] = useState<ApplicationListItem | null>(null);
  const [companyHistory, setCompanyHistory] = useState<{
    company: string;
    vacancyId: number;
  } | null>(null);

  const emptyLine =
    filterChips(filters, APPLICATION_FILTERS, undefined).length > 0
      ? 'No applications match this filter.'
      : 'No applications recorded yet.';

  return (
    <View fill>
      {statsLoading && <ApplicationsKpisSkeleton />}
      {stats && (
        <ApplicationsKpis
          stats={stats}
          status={filters.status}
          onStatusChange={(status) => setFilters({ ...filters, status })}
        />
      )}

      <ListFrame
        toolbar={
          <>
            <div className="mr-auto">
              {!loadError && !loading && <ListCount shown={visibleItems.length} total={total} />}
            </div>
            <FilterBar
              set={APPLICATION_FILTERS}
              filters={filters}
              sort={sort}
              sorts={applicationSortSchema.options}
              onChange={setFilters}
            />
          </>
        }
      >
        <TableOrState
          error={loadError && `Failed to load applications: ${loadError}`}
          empty={!loading && visibleItems.length === 0 ? emptyLine : null}
        >
          <ApplicationsTable
            loading={loading}
            items={visibleItems}
            savingIds={savingIds}
            rowErrors={rowErrors}
            onStatusChange={changeStatus}
            onEdit={setEditing}
            onShowCompanyHistory={(company, vacancyId) => setCompanyHistory({ company, vacancyId })}
            onAddTag={setAddingTag}
            onRemoveTag={(id, remove) => writeTags({ id, remove })}
            onEndReached={loadMore}
            filterKey={JSON.stringify([filters, sort.current])}
            sort={sort}
          />
        </TableOrState>
      </ListFrame>

      {companyHistory && (
        <CompanyHistoryModal
          company={companyHistory.company}
          currentId={companyHistory.vacancyId}
          onClose={() => setCompanyHistory(null)}
        />
      )}

      {addingTag && (
        <AddTagModal
          assigned={addingTag.tags}
          onAdd={(add) => writeTags({ id: addingTag.id, add })}
          onClose={() => setAddingTag(null)}
        />
      )}

      {editing && (
        <ApplyDialog
          company={editing.company}
          title={editing.title}
          heading="Edit application"
          initial={{
            salary: editing.salaryInApplication ?? '',
            usedTailoredResume: editing.usedTailoredResume,
            sentCoverLetter: editing.sentCoverLetter,
          }}
          onCancel={() => setEditing(null)}
          onConfirm={({ salary, usedTailoredResume, sentCoverLetter, comment }) => {
            editApplication(editing, {
              salaryInApplication: salary,
              usedTailoredResume,
              sentCoverLetter,
              comment,
            });
            setEditing(null);
          }}
        />
      )}
    </View>
  );
}
