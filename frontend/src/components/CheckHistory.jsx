import {
  formatErrorType,
  formatResponseTimeMs,
  formatTimestamp,
} from '../utils/formatters';
import ErrorMessage from './ErrorMessage';
import LoadingState from './LoadingState';
import StatusBadge from './StatusBadge';

export default function CheckHistory({
  checks = [],
  pagination = { page: 1, limit: 10, totalRecords: 0, totalPages: 0 },
  isLoading = false,
  error = '',
  onPageChange,
  onRetry,
}) {
  const { page = 1, totalRecords = 0, totalPages = 0 } = pagination || {};

  return (
    <section aria-labelledby="history-heading" className="rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="history-heading" className="text-base font-semibold text-slate-900">
            Monitoring History
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Newest checks first ({totalRecords} total record{totalRecords === 1 ? '' : 's'})
          </p>
        </div>
      </div>

      {error && (
        <div className="mt-4">
          <ErrorMessage message={error} onRetry={onRetry} />
        </div>
      )}

      {isLoading && checks.length === 0 ? (
        <div className="mt-4">
          <LoadingState message="Loading check history..." />
        </div>
      ) : checks.length === 0 ? (
        <p className="mt-4 rounded-md border border-dashed border-slate-200 px-4 py-6 text-center text-sm text-slate-500">
          No monitoring checks recorded yet. Click Check Now or wait for the scheduled monitor.
        </p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead>
              <tr className="text-xs font-medium uppercase tracking-wide text-slate-500">
                <th className="py-2.5 pr-4">Timestamp</th>
                <th className="py-2.5 pr-4">Status</th>
                <th className="py-2.5 pr-4">HTTP Status</th>
                <th className="py-2.5 pr-4">Response Time</th>
                <th className="py-2.5 pr-4">Reachability</th>
                <th className="py-2.5">Error Type</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {checks.map((check, index) => {
                const reachabilityText = check.isReachable
                  ? check.status === 'down'
                    ? 'Server responded (app DOWN)'
                    : 'Reachable'
                  : 'Unreachable';

                const errorText = formatErrorType(check.errorType);

                return (
                  <tr key={check._id || `${check.checkedAt}-${index}`} className="text-slate-700">
                    <td className="whitespace-nowrap py-2.5 pr-4 text-xs text-slate-600">
                      {formatTimestamp(check.checkedAt)}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4">
                      <StatusBadge status={check.status} />
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4 font-mono text-xs">
                      {check.statusCode != null ? check.statusCode : '—'}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4 text-xs">
                      {formatResponseTimeMs(check.responseTimeMs)}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4 text-xs">
                      <span
                        className={
                          check.isReachable ? 'text-slate-700' : 'font-medium text-red-700'
                        }
                      >
                        {reachabilityText}
                      </span>
                    </td>
                    <td className="whitespace-nowrap py-2.5 text-xs text-slate-600">
                      {errorText || '—'}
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
