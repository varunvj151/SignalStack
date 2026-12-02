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
    <article className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-5">
      <div>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <Link
              to={`/projects/${project._id}`}
              className="text-base font-semibold text-slate-900 hover:underline"
            >
              {project.name}
            </Link>
            <p className="mt-0.5 truncate text-xs text-slate-500">
              <a
                href={project.url}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-slate-800 hover:underline"
              >
                {project.url}
              </a>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge status={currentStatus} />
            {openIncident && (
              <span className="inline-flex items-center rounded-full border border-red-200 bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">
                Open incident ({openIncident.failureCount || 1})
              </span>
            )}
          </div>
        </div>

        {project.description && (
          <p className="mt-2 line-clamp-2 text-sm text-slate-600">{project.description}</p>
        )}

        <dl className="mt-4 grid grid-cols-3 gap-3 border-t border-slate-100 pt-3 text-xs">
          <div>
            <dt className="text-slate-500">Response Time</dt>
            <dd className="mt-0.5 font-medium text-slate-900">
              {formatResponseTimeMs(latestCheck?.responseTimeMs)}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">HTTP Status</dt>
            <dd className="mt-0.5 font-medium text-slate-900">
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
            <dt className="text-slate-500">Last Checked</dt>
            <dd className="mt-0.5 font-medium text-slate-900">
              {latestCheck?.checkedAt ? formatTimestamp(latestCheck.checkedAt) : 'Not checked'}
            </dd>
          </div>
        </dl>

        {latestCheck && latestCheck.status === 'down' && (
          <p className="mt-3 rounded border border-red-100 bg-red-50/70 px-2.5 py-1.5 text-xs text-red-700">
            {describeCheckOutcome(latestCheck)}
          </p>
        )}

        {latestDeployment && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded border border-slate-100 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-slate-700">Latest deploy:</span>
              <StatusBadge status={latestDeployment.status} />
              <span>{latestDeployment.environment || 'production'}</span>
            </div>
            <span>
              {formatTimestamp(
                latestDeployment.completedAt ||
                  latestDeployment.startedAt ||
                  latestDeployment.eventReceivedAt
              )}
            </span>
          </div>
        )}

        {partialError && (
          <p className="mt-2 text-xs text-amber-700">{partialError}</p>
        )}

        {checkError && (
          <p role="alert" className="mt-2 text-xs text-red-600">
            {checkError}
          </p>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
        <button
          type="button"
          onClick={() => onCheckNow(project._id)}
          disabled={isChecking}
          className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isChecking ? 'Checking...' : 'Check Now'}
        </button>

        <div className="flex items-center gap-2">
          <Link
            to={`/projects/${project._id}`}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            View details
          </Link>
          <button
            type="button"
            onClick={() => onEdit(project)}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Edit
          </button>
          <button
            type="button"
            onClick={() => onDelete(project)}
            className="rounded-md border border-red-200 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
          >
            Delete
          </button>
        </div>
      </div>
    </article>
  );
}
