import { Link } from 'react-router-dom';
import {
  describeCheckOutcome,
  formatResponseTimeMs,
  formatTimestamp,
} from '../utils/formatters';
import StatusBadge from './StatusBadge';

export default function ProjectCard({
  project,
  latestCheck = null,
  openIncident = null,
  latestDeployment = null,
  isChecking = false,
  checkError = '',
  partialError = '',
  onCheckNow,
  onEdit,
  onDelete,
}) {
  const currentStatus = latestCheck ? latestCheck.status : 'unknown';

  return (
    <article className="apple-card apple-card-hover flex flex-col justify-between rounded-[20px] p-5 sm:p-6">
      <div>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <Link
              to={`/projects/${project._id}`}
              className="text-[17px] font-semibold tracking-[-0.02em] text-[#1d1d1f] transition-colors hover:text-[#007aff]"
            >
              {project.name}
            </Link>
            <p className="mt-0.5 truncate text-xs text-[#6e6e73]">
              <a
                href={project.url}
                target="_blank"
                rel="noopener noreferrer"
                className="transition-colors hover:text-[#007aff] hover:underline"
              >
                {project.url}
              </a>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge status={currentStatus} />
            {openIncident && (
              <span className="inline-flex items-center rounded-full border border-[#ff3b30]/25 bg-[#ff3b30]/10 px-2.5 py-0.5 text-[11px] font-semibold text-[#c9231b]">
                Open incident ({openIncident.failureCount || 1})
              </span>
            )}
          </div>
        </div>

        {project.description && (
          <p className="mt-2.5 line-clamp-2 text-[13px] leading-relaxed text-[#6e6e73]">
            {project.description}
          </p>
        )}

        <dl className="mt-4 grid grid-cols-3 gap-2.5 rounded-2xl bg-[#f5f5f7]/85 p-3.5 text-xs ring-1 ring-black/[0.04]">
          <div>
            <dt className="text-[11px] font-medium text-[#86868b]">Response Time</dt>
            <dd className="tabular-metrics mt-0.5 text-[13px] font-semibold text-[#1d1d1f]">
              {formatResponseTimeMs(latestCheck?.responseTimeMs)}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] font-medium text-[#86868b]">HTTP Status</dt>
            <dd className="tabular-metrics mt-0.5 text-[13px] font-semibold text-[#1d1d1f]">
              {latestCheck?.statusCode != null
                ? latestCheck.statusCode
                : latestCheck
                  ? latestCheck.isReachable
                    ? '—'
                    : 'Unreachable'
                  : '—'}
            </dd>
          </div>
          <div>
            <dt className="text-[11px] font-medium text-[#86868b]">Last Checked</dt>
            <dd className="tabular-metrics mt-0.5 truncate text-[13px] font-medium text-[#1d1d1f]">
              {latestCheck?.checkedAt ? formatTimestamp(latestCheck.checkedAt) : 'Not checked'}
            </dd>
          </div>
        </dl>

        {latestCheck && latestCheck.status === 'down' && (
          <p className="mt-3 rounded-xl border border-[#ff3b30]/15 bg-[#ff3b30]/[0.07] px-3 py-2 text-xs font-medium text-[#b41d15]">
            {describeCheckOutcome(latestCheck)}
          </p>
        )}

        {latestDeployment && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-black/[0.05] bg-[#f5f5f7]/65 px-3 py-2 text-xs text-[#6e6e73]">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-[#1d1d1f]">Latest deploy:</span>
              <StatusBadge status={latestDeployment.status} />
              <span className="rounded-md bg-black/[0.045] px-1.5 py-0.5 text-[11px] font-medium text-[#636366]">
                {latestDeployment.environment || 'production'}
              </span>
            </div>
            <span className="tabular-metrics text-[11px]">
              {formatTimestamp(
                latestDeployment.completedAt ||
                  latestDeployment.startedAt ||
                  latestDeployment.eventReceivedAt
              )}
            </span>
          </div>
        )}

        {partialError && (
          <p className="mt-2.5 text-xs font-medium text-[#a15c00]">{partialError}</p>
        )}

        {checkError && (
          <p role="alert" className="mt-2.5 text-xs font-medium text-[#c9231b]">
            {checkError}
          </p>
        )}
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-black/[0.06] pt-4">
        <button
          type="button"
          onClick={() => onCheckNow(project._id)}
          disabled={isChecking}
          className="rounded-full bg-[#007aff] px-4 py-1.5 text-xs font-semibold text-white shadow-[0_1px_2px_rgba(0,122,255,0.28)] transition-all hover:bg-[#0066d6] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isChecking ? 'Checking...' : 'Check Now'}
        </button>

        <div className="flex items-center gap-1.5">
          <Link
            to={`/projects/${project._id}`}
            className="rounded-full border border-black/[0.08] bg-white px-3 py-1.5 text-xs font-medium text-[#1d1d1f] transition-colors hover:bg-[#f5f5f7]"
          >
            View details
          </Link>
          <button
            type="button"
            onClick={() => onEdit(project)}
            className="rounded-full border border-black/[0.08] bg-white px-3 py-1.5 text-xs font-medium text-[#1d1d1f] transition-colors hover:bg-[#f5f5f7]"
          >
            Edit
          </button>
          <button
            type="button"
            onClick={() => onDelete(project)}
            className="rounded-full border border-[#ff3b30]/20 bg-[#ff3b30]/[0.05] px-3 py-1.5 text-xs font-medium text-[#c9231b] transition-colors hover:bg-[#ff3b30]/[0.12]"
          >
            Delete
          </button>
        </div>
      </div>
    </article>
  );
}
