import {
  formatDurationMs,
  formatErrorType,
  formatTimestamp,
} from '../utils/formatters';
import ErrorMessage from './ErrorMessage';
import LoadingState from './LoadingState';
import StatusBadge from './StatusBadge';

export default function IncidentList({
  incidents = [],
  pagination = { page: 1, limit: 10, totalRecords: 0, totalPages: 0 },
  isLoading = false,
  error = '',
  onPageChange,
  onRetry,
}) {
  const { page = 1, totalRecords = 0, totalPages = 0 } = pagination || {};
  const openCount = incidents.filter((item) => item.status === 'open').length;

  return (
    <section aria-labelledby="incidents-heading" className="apple-card rounded-[20px] p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="incidents-heading" className="text-[17px] font-semibold tracking-[-0.02em] text-[#1d1d1f]">
            Incidents
          </h2>
          <p className="mt-0.5 text-xs text-[#6e6e73]">
            {totalRecords} recorded incident{totalRecords === 1 ? '' : 's'}
            {openCount > 0 ? ` · ${openCount} open on current page` : ''}
          </p>
        </div>
      </div>

      {error && (
        <div className="mt-4">
          <ErrorMessage message={error} onRetry={onRetry} />
        </div>
      )}

      {isLoading && incidents.length === 0 ? (
        <div className="mt-4">
          <LoadingState message="Loading incidents..." />
        </div>
      ) : incidents.length === 0 ? (
        <p className="mt-4 rounded-2xl border border-dashed border-black/[0.1] bg-[#f5f5f7]/60 px-4 py-8 text-center text-sm text-[#6e6e73]">
          No incidents recorded for this project.
        </p>
      ) : (
        <div className="mt-4 overflow-hidden rounded-2xl border border-black/[0.06]">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-black/[0.06] text-left text-sm">
              <thead className="bg-[#f5f5f7]/80">
                <tr className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[#6e6e73]">
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Started</th>
                  <th className="px-4 py-3">Resolved</th>
                  <th className="px-4 py-3">Duration</th>
                  <th className="px-4 py-3">Failures</th>
                  <th className="px-4 py-3">Last Error Type</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.05] bg-white">
                {incidents.map((incident, index) => {
                  const incidentKey =
                    incident.id || incident.incidentId || `${incident.startedAt}-${index}`;
                  const isOpen = incident.status === 'open';

                  return (
                    <tr
                      key={incidentKey}
                      className="text-[#1d1d1f] transition-colors hover:bg-[#f5f5f7]/55"
                    >
                      <td className="whitespace-nowrap px-4 py-3">
                        <StatusBadge status={incident.status} />
                      </td>
                      <td className="tabular-metrics whitespace-nowrap px-4 py-3 text-xs text-[#6e6e73]">
                        {formatTimestamp(incident.startedAt)}
                      </td>
                      <td className="tabular-metrics whitespace-nowrap px-4 py-3 text-xs text-[#6e6e73]">
                        {isOpen || !incident.resolvedAt
                          ? 'Ongoing'
                          : formatTimestamp(incident.resolvedAt)}
                      </td>
                      <td className="tabular-metrics whitespace-nowrap px-4 py-3 text-xs font-semibold text-[#1d1d1f]">
                        {isOpen ? 'Ongoing' : formatDurationMs(incident.durationMs)}
                      </td>
                      <td className="tabular-metrics whitespace-nowrap px-4 py-3 text-xs font-medium text-[#1d1d1f]">
                        {incident.failureCount ?? 1}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-[#6e6e73]">
                        {formatErrorType(incident.lastErrorType) || '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between pt-2 text-xs text-[#6e6e73]">
          <span className="tabular-metrics font-medium">
            Page {page} of {totalPages}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1 || isLoading}
              onClick={() => onPageChange(page - 1)}
              className="rounded-full border border-black/[0.09] bg-white px-3.5 py-1 font-medium text-[#1d1d1f] transition-colors hover:bg-[#f5f5f7] disabled:cursor-not-allowed disabled:opacity-45"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={page >= totalPages || isLoading}
              onClick={() => onPageChange(page + 1)}
              className="rounded-full border border-black/[0.09] bg-white px-3.5 py-1 font-medium text-[#1d1d1f] transition-colors hover:bg-[#f5f5f7] disabled:cursor-not-allowed disabled:opacity-45"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
