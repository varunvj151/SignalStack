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
    <section aria-labelledby="history-heading" className="apple-card rounded-[20px] p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="history-heading" className="text-[17px] font-semibold tracking-[-0.02em] text-[#1d1d1f]">
            Monitoring History
          </h2>
          <p className="mt-0.5 text-xs text-[#6e6e73]">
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
        <p className="mt-4 rounded-2xl border border-dashed border-black/[0.1] bg-[#f5f5f7]/60 px-4 py-8 text-center text-sm text-[#6e6e73]">
          No monitoring checks recorded yet. Click Check Now or wait for the scheduled monitor.
        </p>
      ) : (
        <div className="mt-4 overflow-hidden rounded-2xl border border-black/[0.06]">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-black/[0.06] text-left text-sm">
              <thead className="bg-[#f5f5f7]/80">
                <tr className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[#6e6e73]">
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">HTTP Status</th>
                  <th className="px-4 py-3">Response Time</th>
                  <th className="px-4 py-3">Reachability</th>
                  <th className="px-4 py-3">Error Type</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.05] bg-white">
                {checks.map((check, index) => {
                  const reachabilityText = check.isReachable
                    ? check.status === 'down'
                      ? 'Server responded (app DOWN)'
                      : 'Reachable'
                    : 'Unreachable';

                  const errorText = formatErrorType(check.errorType);

                  return (
                    <tr
                      key={check._id || `${check.checkedAt}-${index}`}
                      className="text-[#1d1d1f] transition-colors hover:bg-[#f5f5f7]/55"
                    >
                      <td className="tabular-metrics whitespace-nowrap px-4 py-3 text-xs text-[#6e6e73]">
                        {formatTimestamp(check.checkedAt)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <StatusBadge status={check.status} />
                      </td>
                      <td className="tabular-metrics whitespace-nowrap px-4 py-3 font-mono text-xs text-[#1d1d1f]">
                        {check.statusCode != null ? check.statusCode : '—'}
                      </td>
                      <td className="tabular-metrics whitespace-nowrap px-4 py-3 text-xs font-medium text-[#1d1d1f]">
                        {formatResponseTimeMs(check.responseTimeMs)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs">
                        <span
                          className={
                            check.isReachable ? 'text-[#1d1d1f]' : 'font-semibold text-[#c9231b]'
                          }
                        >
                          {reachabilityText}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-[#6e6e73]">
                        {errorText || '—'}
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
