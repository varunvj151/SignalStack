import { formatResponseTimeMs, formatUptimePercentage } from '../utils/formatters';
import ErrorMessage from './ErrorMessage';
import LoadingState from './LoadingState';

const PERIOD_OPTIONS = [
  { id: '24h', label: '24 Hours' },
  { id: '7d', label: '7 Days' },
  { id: '30d', label: '30 Days' },
];

export default function StatsCards({
  stats = null,
  period = '24h',
  isLoading = false,
  error = '',
  onPeriodChange,
  onRetry,
}) {
  return (
    <section aria-labelledby="stats-heading" className="rounded-lg border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="stats-heading" className="text-base font-semibold text-slate-900">
            Monitoring Statistics
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Uptime percentage is check-based (successful checks divided by total checks), not time-weighted.
          </p>
        </div>

        <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5" role="group" aria-label="Statistics period">
          {PERIOD_OPTIONS.map((option) => {
            const active = period === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={active}
                onClick={() => onPeriodChange(option.id)}
                className={`rounded px-3 py-1 text-xs font-medium ${
                  active
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div className="mt-4">
          <ErrorMessage message={error} onRetry={onRetry} />
        </div>
      )}

      {isLoading && !stats ? (
        <div className="mt-4">
          <LoadingState message="Loading statistics..." />
        </div>
      ) : (
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="rounded-md border border-slate-100 bg-slate-50 p-3.5">
            <dt className="text-xs font-medium text-slate-500">Uptime</dt>
            <dd className="mt-1 text-xl font-semibold text-slate-900">
              {formatUptimePercentage(stats?.uptimePercentage)}
            </dd>
            {stats?.uptimePercentage === null && (
              <p className="mt-0.5 text-[11px] text-slate-500">No checks in period</p>
            )}
          </div>

          <div className="rounded-md border border-slate-100 bg-slate-50 p-3.5">
            <dt className="text-xs font-medium text-slate-500">Total Checks</dt>
            <dd className="mt-1 text-xl font-semibold text-slate-900">
              {stats?.totalChecks ?? 0}
            </dd>
          </div>

          <div className="rounded-md border border-slate-100 bg-slate-50 p-3.5">
            <dt className="text-xs font-medium text-slate-500">Successful Checks</dt>
            <dd className="mt-1 text-xl font-semibold text-emerald-700">
              {stats?.successfulChecks ?? 0}
            </dd>
          </div>

          <div className="rounded-md border border-slate-100 bg-slate-50 p-3.5">
            <dt className="text-xs font-medium text-slate-500">Failed Checks</dt>
            <dd className="mt-1 text-xl font-semibold text-red-700">
              {stats?.failedChecks ?? 0}
            </dd>
          </div>

          <div className="rounded-md border border-slate-100 bg-slate-50 p-3.5">
            <dt className="text-xs font-medium text-slate-500">Avg Response Time</dt>
            <dd className="mt-1 text-xl font-semibold text-slate-900">
              {formatResponseTimeMs(stats?.averageResponseTimeMs)}
            </dd>
          </div>
        </div>
      )}
    </section>
  );
}
