import { formatTimestamp } from '../utils/formatters';
import { isValidHttpUrl } from '../utils/validation';
import ErrorMessage from './ErrorMessage';
import LoadingState from './LoadingState';
import StatusBadge from './StatusBadge';

const STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  { value: 'succeeded', label: 'Succeeded' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'queued', label: 'Queued' },
  { value: 'failed', label: 'Failed' },
  { value: 'canceled', label: 'Canceled' },
];

const ENVIRONMENT_OPTIONS = [
  { value: '', label: 'All environments' },
  { value: 'production', label: 'production' },
  { value: 'preview', label: 'preview' },
  { value: 'staging', label: 'staging' },
  { value: 'development', label: 'development' },
];

export default function DeploymentList({
  deployments = [],
  pagination = { page: 1, limit: 10, totalRecords: 0, totalPages: 0 },
  statusFilter = '',
  environmentFilter = '',
  isLoading = false,
  error = '',
  onStatusFilterChange,
  onEnvironmentFilterChange,
  onPageChange,
  onRetry,
}) {
  const { page = 1, totalRecords = 0, totalPages = 0 } = pagination || {};

  return (
    <section
      aria-labelledby="deployments-heading"
      className="apple-card rounded-[20px] p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="deployments-heading" className="text-[17px] font-semibold tracking-[-0.02em] text-[#1d1d1f]">
            Deployments
          </h2>
          <p className="mt-0.5 text-xs text-[#6e6e73]">
            {totalRecords} recorded deployment event{totalRecords === 1 ? '' : 's'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="deployment-status-filter">
            Filter deployments by status
          </label>
          <select
            id="deployment-status-filter"
            aria-label="Filter deployments by status"
            value={statusFilter}
            onChange={(e) => onStatusFilterChange?.(e.target.value)}
            className="apple-input rounded-xl px-3 py-1.5 text-xs font-medium text-[#1d1d1f]"
          >
            {STATUS_OPTIONS.map((opt) => (
              <option key={opt.value || 'all-statuses'} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <label className="sr-only" htmlFor="deployment-environment-filter">
            Filter deployments by environment
          </label>
          <select
            id="deployment-environment-filter"
            aria-label="Filter deployments by environment"
            value={environmentFilter}
            onChange={(e) => onEnvironmentFilterChange?.(e.target.value)}
            className="apple-input rounded-xl px-3 py-1.5 text-xs font-medium text-[#1d1d1f]"
          >
            {ENVIRONMENT_OPTIONS.map((opt) => (
              <option key={opt.value || 'all-envs'} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div className="mt-4">
          <ErrorMessage message={error} onRetry={onRetry} />
        </div>
      )}

      {isLoading && deployments.length === 0 ? (
        <div className="mt-4">
          <LoadingState message="Loading deployments..." />
        </div>
      ) : deployments.length === 0 ? (
        <p className="mt-4 rounded-2xl border border-dashed border-black/[0.1] bg-[#f5f5f7]/60 px-4 py-8 text-center text-sm text-[#6e6e73]">
          {statusFilter || environmentFilter
            ? 'No deployment events match the selected filters.'
            : 'No deployment events recorded for this project yet.'}
        </p>
      ) : (
        <div className="mt-4 overflow-hidden rounded-2xl border border-black/[0.06]">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-black/[0.06] text-left text-sm">
              <thead className="bg-[#f5f5f7]/80">
                <tr className="text-[11px] font-semibold uppercase tracking-[0.04em] text-[#6e6e73]">
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Provider</th>
                  <th className="px-4 py-3">Environment</th>
                  <th className="px-4 py-3">Deployment</th>
                  <th className="px-4 py-3">Commit</th>
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.05] bg-white">
                {deployments.map((deployment, index) => {
                  const rowKey =
                    deployment.id ||
                    deployment._id ||
                    `${deployment.provider}-${deployment.deploymentId}-${index}`;
                  const displayTime =
                    deployment.completedAt || deployment.startedAt || deployment.eventReceivedAt;
                  const hasSafeUrl = isValidHttpUrl(deployment.deploymentUrl);

                  return (
                    <tr
                      key={rowKey}
                      className="text-[#1d1d1f] transition-colors hover:bg-[#f5f5f7]/55"
                    >
                      <td className="whitespace-nowrap px-4 py-3">
                        <StatusBadge status={deployment.status} />
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs font-medium text-[#1d1d1f]">
                        {deployment.provider || 'generic'}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-[#6e6e73]">
                        <span className="rounded-md bg-black/[0.045] px-2 py-0.5 text-[11px] font-medium text-[#1d1d1f]">
                          {deployment.environment || 'production'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <div className="font-mono text-[#1d1d1f]">{deployment.deploymentId}</div>
                        {hasSafeUrl && (
                          <a
                            href={deployment.deploymentUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-0.5 inline-block text-xs font-medium text-[#007aff] hover:underline"
                          >
                            Open URL
                          </a>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-[#6e6e73]">
                        {deployment.commitSha ? (
                          <span className="rounded-md bg-black/[0.04] px-1.5 py-0.5 text-[#1d1d1f]">
                            {deployment.commitSha.slice(0, 7)}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="tabular-metrics whitespace-nowrap px-4 py-3 text-xs text-[#6e6e73]">
                        {formatTimestamp(displayTime)}
                      </td>
                      <td className="max-w-xs px-4 py-3 text-xs text-[#6e6e73]">
                        {deployment.failureMessage ? (
                          <span className="font-medium text-[#c9231b]">
                            {deployment.failureMessage}
                          </span>
                        ) : (
                          '—'
                        )}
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
              onClick={() => onPageChange?.(page - 1)}
              className="rounded-full border border-black/[0.09] bg-white px-3.5 py-1 font-medium text-[#1d1d1f] transition-colors hover:bg-[#f5f5f7] disabled:cursor-not-allowed disabled:opacity-45"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={page >= totalPages || isLoading}
              onClick={() => onPageChange?.(page + 1)}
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
