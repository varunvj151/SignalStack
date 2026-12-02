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
      className="rounded-lg border border-slate-200 bg-white p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="deployments-heading" className="text-base font-semibold text-slate-900">
            Deployments
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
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
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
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
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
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
        <p className="mt-4 rounded-md border border-dashed border-slate-200 px-4 py-6 text-center text-sm text-slate-500">
          {statusFilter || environmentFilter
            ? 'No deployment events match the selected filters.'
            : 'No deployment events recorded for this project yet.'}
        </p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead>
              <tr className="text-xs font-medium uppercase tracking-wide text-slate-500">
                <th className="py-2.5 pr-4">Status</th>
                <th className="py-2.5 pr-4">Provider</th>
                <th className="py-2.5 pr-4">Environment</th>
                <th className="py-2.5 pr-4">Deployment</th>
                <th className="py-2.5 pr-4">Commit</th>
                <th className="py-2.5 pr-4">Timestamp</th>
                <th className="py-2.5">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {deployments.map((deployment, index) => {
                const rowKey =
                  deployment.id ||
                  deployment._id ||
                  `${deployment.provider}-${deployment.deploymentId}-${index}`;
                const displayTime =
                  deployment.completedAt || deployment.startedAt || deployment.eventReceivedAt;
                const hasSafeUrl = isValidHttpUrl(deployment.deploymentUrl);

                return (
                  <tr key={rowKey} className="text-slate-700">
                    <td className="whitespace-nowrap py-2.5 pr-4">
                      <StatusBadge status={deployment.status} />
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4 text-xs font-medium text-slate-700">
                      {deployment.provider || 'generic'}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4 text-xs text-slate-600">
                      <span className="rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
                        {deployment.environment || 'production'}
                      </span>
                    </td>
                    <td className="py-2.5 pr-4 text-xs">
                      <div className="font-mono text-slate-800">{deployment.deploymentId}</div>
                      {hasSafeUrl && (
                        <a
                          href={deployment.deploymentUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-0.5 inline-block text-xs text-slate-600 underline underline-offset-2 hover:text-slate-900"
                        >
                          Open URL
                        </a>
                      )}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4 font-mono text-xs text-slate-600">
                      {deployment.commitSha ? deployment.commitSha.slice(0, 7) : '—'}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-4 text-xs text-slate-600">
                      {formatTimestamp(displayTime)}
                    </td>
                    <td className="max-w-xs py-2.5 text-xs text-slate-600">
                      {deployment.failureMessage ? (
                        <span className="text-red-700">{deployment.failureMessage}</span>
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
              onClick={() => onPageChange?.(page - 1)}
              className="rounded border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={page >= totalPages || isLoading}
              onClick={() => onPageChange?.(page + 1)}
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
