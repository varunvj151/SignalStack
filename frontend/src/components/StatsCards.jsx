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
    <section aria-labelledby="stats-heading" className="apple-card rounded-[20px] p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="stats-heading" className="text-[17px] font-semibold tracking-[-0.02em] text-[#1d1d1f]">
            Monitoring Statistics
          </h2>
          <p className="mt-0.5 text-xs text-[#6e6e73]">
            Uptime percentage is check-based (successful checks divided by total checks), not time-weighted.
          </p>
        </div>

        <div
          className="inline-flex rounded-[11px] bg-[#e9e9ee]/85 p-1 ring-1 ring-black/[0.04]"
          role="group"
          aria-label="Statistics period"
        >
          {PERIOD_OPTIONS.map((option) => {
            const active = period === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={active}
                onClick={() => onPeriodChange(option.id)}
                className={`rounded-[8px] px-3.5 py-1 text-xs font-medium transition-all ${
                  active
                    ? 'bg-white text-[#1d1d1f] shadow-[0_1px_3px_rgba(0,0,0,0.12),0_1px_1px_rgba(0,0,0,0.06)]'
                    : 'text-[#6e6e73] hover:text-[#1d1d1f]'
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
        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="rounded-2xl bg-[#f5f5f7]/85 p-4 ring-1 ring-black/[0.04]">
            <dt className="text-xs font-medium text-[#6e6e73]">Uptime</dt>
            <dd className="tabular-metrics mt-1.5 text-2xl font-semibold tracking-[-0.025em] text-[#1d1d1f]">
              {formatUptimePercentage(stats?.uptimePercentage)}
            </dd>
            {stats?.uptimePercentage === null && (
              <p className="mt-0.5 text-[11px] text-[#86868b]">No checks in period</p>
            )}
          </div>

          <div className="rounded-2xl bg-[#f5f5f7]/85 p-4 ring-1 ring-black/[0.04]">
            <dt className="text-xs font-medium text-[#6e6e73]">Total Checks</dt>
            <dd className="tabular-metrics mt-1.5 text-2xl font-semibold tracking-[-0.025em] text-[#1d1d1f]">
              {stats?.totalChecks ?? 0}
            </dd>
          </div>

          <div className="rounded-2xl bg-[#34c759]/[0.08] p-4 ring-1 ring-[#34c759]/20">
            <dt className="text-xs font-medium text-[#167930]">Successful Checks</dt>
            <dd className="tabular-metrics mt-1.5 text-2xl font-semibold tracking-[-0.025em] text-[#167930]">
              {stats?.successfulChecks ?? 0}
            </dd>
          </div>

          <div className="rounded-2xl bg-[#ff3b30]/[0.06] p-4 ring-1 ring-[#ff3b30]/15">
            <dt className="text-xs font-medium text-[#c9231b]">Failed Checks</dt>
            <dd className="tabular-metrics mt-1.5 text-2xl font-semibold tracking-[-0.025em] text-[#c9231b]">
              {stats?.failedChecks ?? 0}
            </dd>
          </div>

          <div className="rounded-2xl bg-[#f5f5f7]/85 p-4 ring-1 ring-black/[0.04]">
            <dt className="text-xs font-medium text-[#6e6e73]">Avg Response Time</dt>
            <dd className="tabular-metrics mt-1.5 text-2xl font-semibold tracking-[-0.025em] text-[#1d1d1f]">
              {formatResponseTimeMs(stats?.averageResponseTimeMs)}
            </dd>
          </div>
        </div>
      )}
    </section>
  );
}
