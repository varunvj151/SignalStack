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
    <section aria-labelledby="incidents-heading" className="rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="incidents-heading" className="text-base font-semibold text-slate-900">
            Incidents
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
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
        <p className="mt-4 rounded-md border border-dashed border-slate-200 px-4 py-6 text-center text-sm text-slate-500">
          No incidents recorded for this project.
        </p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead>
              <tr className="text-xs font-medium uppercase tracking-wide text-slate-500">
                <th className="py-2.5 pr-4">Status</th>
                <th className="py-2.5 pr-4">Started</th>
                <th className="py-2.5 pr-4">Resolved</th>
                <th className="py-2.5 pr-4">Duration</th>
                <th className="py-2.5 pr-4">Failures</th>
                <th className="py-2.5">Last Error Type</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {incidents.map((incident, index) => {
                const incidentKey = incident.id || incident.incidentId || `${incident.startedAt}-${index}`;
                const isOpen = incident.status === 'open';

                return (
                  <tr key={incidentKey} className="text-slate-700">
                    <td className="whitespace-nowrap py-2.5 pr-4">
                      <StatusBadge status={incident.status} />
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4 text-xs text-slate-600">
                      {formatTimestamp(incident.startedAt)}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4 text-xs text-slate-600">
                      {isOpen || !incident.resolvedAt
                        ? 'Ongoing'
                        : formatTimestamp(incident.resolvedAt)}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4 text-xs font-medium text-slate-900">
                      {isOpen ? 'Ongoing' : formatDurationMs(incident.durationMs)}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4 text-xs">
                      {incident.failureCount ?? 1}
                    </td>
                    <td className="whitespace-nowrap py-2.5 text-xs text-slate-600">
                      {formatErrorType(incident.lastErrorType) || '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-xs text-slate-600">
          <span>
            Page {page} of {totalPages}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1 || isLoading}
              onClick={() => onPageChange(page - 1)}
              className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={page >= totalPages || isLoading}
              onClick={() => onPageChange(page + 1)}
              className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
