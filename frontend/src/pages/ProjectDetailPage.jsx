import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import CheckHistory from '../components/CheckHistory';
import ConfirmDialog from '../components/ConfirmDialog';
import DeploymentList from '../components/DeploymentList';
import ErrorMessage from '../components/ErrorMessage';
import IncidentList from '../components/IncidentList';
import LoadingState from '../components/LoadingState';
import ProjectForm from '../components/ProjectForm';
import StatsCards from '../components/StatsCards';
import StatusBadge from '../components/StatusBadge';
import { useSocket } from '../context/SocketContext';
import { extractApiErrorMessage } from '../services/apiClient';
import {
  deleteProject,
  getProjectById,
  getProjectChecks,
  getProjectDeployments,
  getProjectIncidents,
  getProjectStats,
  triggerProjectCheck,
  updateProject,
} from '../services/projectService';
import { SOCKET_EVENTS } from '../services/socketClient';
import {
  describeCheckOutcome,
  formatResponseTimeMs,
  formatTimestamp,
} from '../utils/formatters';

const PAGE_LIMIT = 10;

export default function ProjectDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { connectionStatus, socketError, reconnectCount, subscribe } = useSocket();

  const [project, setProject] = useState(null);
  const [projectLoading, setProjectLoading] = useState(true);
  const [projectError, setProjectError] = useState('');

  const [stats, setStats] = useState(null);
  const [statsPeriod, setStatsPeriod] = useState('24h');
  const [statsLoading, setStatsLoading] = useState(true);
  const [statsError, setStatsError] = useState('');

  const [checks, setChecks] = useState([]);
  const [latestCheck, setLatestCheck] = useState(null);
  const [checksPagination, setChecksPagination] = useState({
    page: 1,
    limit: PAGE_LIMIT,
    totalRecords: 0,
    totalPages: 0,
  });
  const [checksLoading, setChecksLoading] = useState(true);
  const [checksError, setChecksError] = useState('');

  const [incidents, setIncidents] = useState([]);
  const [incidentsPagination, setIncidentsPagination] = useState({
    page: 1,
    limit: PAGE_LIMIT,
    totalRecords: 0,
    totalPages: 0,
  });
  const [incidentsLoading, setIncidentsLoading] = useState(true);
  const [incidentsError, setIncidentsError] = useState('');

  const [deployments, setDeployments] = useState([]);
  const [deploymentsPagination, setDeploymentsPagination] = useState({
    page: 1,
    limit: PAGE_LIMIT,
    totalRecords: 0,
    totalPages: 0,
  });
  const [deploymentStatusFilter, setDeploymentStatusFilter] = useState('');
  const [deploymentEnvironmentFilter, setDeploymentEnvironmentFilter] = useState('');
  const [deploymentsLoading, setDeploymentsLoading] = useState(true);
  const [deploymentsError, setDeploymentsError] = useState('');

  const inFlightCheckRef = useRef(false);
  const [isChecking, setIsChecking] = useState(false);
  const [manualCheckError, setManualCheckError] = useState('');
  const [manualCheckResult, setManualCheckResult] = useState(null);

  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [editError, setEditError] = useState('');

  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const checksPageRef = useRef(1);
  checksPageRef.current = checksPagination.page;
  const incidentsPageRef = useRef(1);
  incidentsPageRef.current = incidentsPagination.page;
  const deploymentsPageRef = useRef(1);
  deploymentsPageRef.current = deploymentsPagination.page;
  const deploymentStatusRef = useRef('');
  deploymentStatusRef.current = deploymentStatusFilter;
  const deploymentEnvironmentRef = useRef('');
  deploymentEnvironmentRef.current = deploymentEnvironmentFilter;
  const statsPeriodRef = useRef('24h');
  statsPeriodRef.current = statsPeriod;

  const fetchStats = useCallback(
    async (period = statsPeriodRef.current, { silent = false } = {}) => {
      if (!silent) setStatsLoading(true);
      setStatsError('');
      try {
        const data = await getProjectStats(id, period);
        setStats(data);
      } catch (error) {
        setStatsError(extractApiErrorMessage(error, 'Failed to load statistics.'));
      } finally {
        setStatsLoading(false);
      }
    },
    [id]
  );

  const fetchChecks = useCallback(
    async (page = checksPageRef.current, { silent = false } = {}) => {
      if (!silent) setChecksLoading(true);
      setChecksError('');
      try {
        const data = await getProjectChecks(id, { page, limit: PAGE_LIMIT });
        setChecks(data.checks || []);
        setChecksPagination(
          data.pagination || { page, limit: PAGE_LIMIT, totalRecords: 0, totalPages: 0 }
        );
        if (page === 1) {
          setLatestCheck(data.latestCheck ?? data.checks?.[0] ?? null);
        }
      } catch (error) {
        setChecksError(extractApiErrorMessage(error, 'Failed to load monitoring history.'));
      } finally {
        setChecksLoading(false);
      }
    },
    [id]
  );

  const fetchIncidents = useCallback(
    async (page = incidentsPageRef.current, { silent = false } = {}) => {
      if (!silent) setIncidentsLoading(true);
      setIncidentsError('');
      try {
        const data = await getProjectIncidents(id, { page, limit: PAGE_LIMIT });
        setIncidents(data.incidents || []);
        setIncidentsPagination(
          data.pagination || { page, limit: PAGE_LIMIT, totalRecords: 0, totalPages: 0 }
        );
      } catch (error) {
        setIncidentsError(extractApiErrorMessage(error, 'Failed to load incidents.'));
      } finally {
        setIncidentsLoading(false);
      }
    },
    [id]
  );

  const fetchDeployments = useCallback(
    async (
      page = deploymentsPageRef.current,
      status = deploymentStatusRef.current,
      environment = deploymentEnvironmentRef.current,
      { silent = false } = {}
    ) => {
      if (!silent) setDeploymentsLoading(true);
      setDeploymentsError('');
      try {
        const data = await getProjectDeployments(id, {
          page,
          limit: PAGE_LIMIT,
          status,
          environment,
        });
        setDeployments(data?.deployments || []);
        setDeploymentsPagination(
          data?.pagination || { page, limit: PAGE_LIMIT, totalRecords: 0, totalPages: 0 }
        );
      } catch (error) {
        setDeploymentsError(extractApiErrorMessage(error, 'Failed to load deployments.'));
      } finally {
        setDeploymentsLoading(false);
      }
    },
    [id]
  );

  const loadAll = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) setProjectLoading(true);
      setProjectError('');

      try {
        const loadedProject = await getProjectById(id);
        setProject(loadedProject);
        setProjectLoading(false);

        await Promise.allSettled([
          fetchStats(statsPeriodRef.current, { silent }),
          fetchChecks(checksPageRef.current, { silent }),
          fetchIncidents(incidentsPageRef.current, { silent }),
          fetchDeployments(
            deploymentsPageRef.current,
            deploymentStatusRef.current,
            deploymentEnvironmentRef.current,
            { silent }
          ),
        ]);
      } catch (error) {
        setProjectError(extractApiErrorMessage(error, 'Failed to load project details.'));
        setProjectLoading(false);
      }
    },
    [fetchChecks, fetchDeployments, fetchIncidents, fetchStats, id]
  );

  useEffect(() => {
    setChecksPagination({ page: 1, limit: PAGE_LIMIT, totalRecords: 0, totalPages: 0 });
    setIncidentsPagination({ page: 1, limit: PAGE_LIMIT, totalRecords: 0, totalPages: 0 });
    setDeploymentsPagination({ page: 1, limit: PAGE_LIMIT, totalRecords: 0, totalPages: 0 });
    setDeploymentStatusFilter('');
    setDeploymentEnvironmentFilter('');
    setManualCheckResult(null);
    setManualCheckError('');
    loadAll();
  }, [id, loadAll]);

  // Recover missed real-time updates after Socket.IO reconnect.
  useEffect(() => {
    if (reconnectCount > 0 && project) {
      loadAll({ silent: true });
    }
  }, [loadAll, project, reconnectCount]);

  // Subscribe to Socket.IO events scoped strictly to this project ID.
  useEffect(() => {
    const unsubCheck = subscribe(SOCKET_EVENTS.CHECK_COMPLETED, (event) => {
      if (event?.projectId !== id) {
        return;
      }

      const incomingCheck = {
        _id: `live-${event.checkedAt}-${event.status}`,
        project: event.projectId,
        status: event.status,
        statusCode: event.statusCode ?? null,
        responseTimeMs: event.responseTimeMs ?? null,
        isReachable: Boolean(event.isReachable),
        errorType: event.errorType ?? null,
        checkedAt: event.checkedAt,
      };

      setLatestCheck((prev) => {
        if (!prev?.checkedAt) return incomingCheck;
        return new Date(event.checkedAt).getTime() >= new Date(prev.checkedAt).getTime()
          ? incomingCheck
          : prev;
      });

      void fetchStats(statsPeriodRef.current, { silent: true });
      if (checksPageRef.current === 1) {
        void fetchChecks(1, { silent: true });
      }
      if (event.status === 'down' && incidentsPageRef.current === 1) {
        void fetchIncidents(1, { silent: true });
      }
    });

    const unsubOpened = subscribe(SOCKET_EVENTS.INCIDENT_OPENED, (event) => {
      if (event?.projectId !== id || !event?.incidentId) {
        return;
      }

      setIncidents((prev) => {
        const exists = prev.some(
          (item) => (item.id || item.incidentId) === event.incidentId
        );
        if (exists) {
          return prev;
        }
        if (incidentsPageRef.current !== 1) {
          return prev;
        }
        const nextRow = {
          id: event.incidentId,
          project: event.projectId,
          status: 'open',
          startedAt: event.startedAt,
          resolvedAt: null,
          lastCheckedAt: event.startedAt,
          failureCount: event.failureCount ?? 1,
          durationMs: null,
          lastErrorType: event.lastErrorType ?? null,
        };
        return [nextRow, ...prev].slice(0, PAGE_LIMIT);
      });

      if (incidentsPageRef.current === 1) {
        void fetchIncidents(1, { silent: true });
      }
    });

    const unsubResolved = subscribe(SOCKET_EVENTS.INCIDENT_RESOLVED, (event) => {
      if (event?.projectId !== id || !event?.incidentId) {
        return;
      }

      setIncidents((prev) =>
        prev.map((item) => {
          const itemId = item.id || item.incidentId;
          if (itemId !== event.incidentId) {
            return item;
          }
          return {
            ...item,
            status: 'resolved',
            resolvedAt: event.resolvedAt,
            durationMs: event.durationMs,
            failureCount: event.failureCount ?? item.failureCount,
          };
        })
      );

      if (incidentsPageRef.current === 1) {
        void fetchIncidents(1, { silent: true });
      }
    });

    const unsubDeployment = subscribe(SOCKET_EVENTS.DEPLOYMENT_UPDATED, (event) => {
      if (event?.projectId !== id || !event?.deploymentId) {
        return;
      }

      const activeStatus = deploymentStatusRef.current;
      const activeEnv = deploymentEnvironmentRef.current;
      const matchesFilters =
        (!activeStatus || activeStatus === event.status) &&
        (!activeEnv || activeEnv === event.environment);

      if (deploymentsPageRef.current === 1 && matchesFilters) {
        setDeployments((prev) => {
          const eventKey = event.id || event.deploymentId;
          const nextItem = {
            id: event.id,
            project: event.projectId,
            provider: event.provider || 'generic',
            deploymentId: event.deploymentId,
            environment: event.environment || 'production',
            status: event.status,
            deploymentUrl: event.deploymentUrl ?? null,
            commitSha: event.commitSha ?? null,
            startedAt: event.startedAt ?? null,
            completedAt: event.completedAt ?? null,
            failureMessage: event.failureMessage ?? null,
            eventReceivedAt: event.eventReceivedAt,
          };

          const existingIdx = prev.findIndex(
            (item) => (item.id && item.id === eventKey) || item.deploymentId === event.deploymentId
          );

          if (existingIdx >= 0) {
            const copy = prev.slice();
            copy[existingIdx] = nextItem;
            return copy;
          }

          return [nextItem, ...prev].slice(0, PAGE_LIMIT);
        });
      }

      if (deploymentsPageRef.current === 1) {
        void fetchDeployments(1, activeStatus, activeEnv, { silent: true });
      }
    });

    return () => {
      unsubCheck();
      unsubOpened();
      unsubResolved();
      unsubDeployment();
    };
  }, [fetchChecks, fetchDeployments, fetchIncidents, fetchStats, id, subscribe]);

  const handleCheckNow = async () => {
    if (inFlightCheckRef.current) {
      return;
    }

    inFlightCheckRef.current = true;
    setIsChecking(true);
    setManualCheckError('');

    try {
      const check = await triggerProjectCheck(id);
      setManualCheckResult(check);
      if (check) {
        setLatestCheck(check);
      }

      await Promise.allSettled([
        fetchStats(statsPeriodRef.current, { silent: true }),
        fetchChecks(1, { silent: true }),
        fetchIncidents(1, { silent: true }),
      ]);
    } catch (error) {
      setManualCheckError(extractApiErrorMessage(error, 'Manual health check failed.'));
    } finally {
      inFlightCheckRef.current = false;
      setIsChecking(false);
    }
  };

  const handlePeriodChange = (nextPeriod) => {
    setStatsPeriod(nextPeriod);
    void fetchStats(nextPeriod);
  };

  const handleSaveEdit = async (values) => {
    setEditError('');
    setIsSavingEdit(true);

    try {
      const updated = await updateProject(id, values);
      setProject(updated);
      setIsEditOpen(false);
    } catch (error) {
      setEditError(extractApiErrorMessage(error, 'Failed to update project.'));
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleDeleteProject = async () => {
    setDeleteError('');
    setIsDeleting(true);

    try {
      await deleteProject(id);
      navigate('/dashboard', { replace: true });
    } catch (error) {
      setDeleteError(extractApiErrorMessage(error, 'Failed to delete project.'));
      setIsDeleting(false);
    }
  };

  if (projectLoading) {
    return (
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
        <LoadingState message="Loading project details..." />
      </main>
    );
  }

  if (projectError || !project) {
    return (
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
        <div className="mb-4">
          <Link
            to="/dashboard"
            className="inline-flex items-center gap-1.5 rounded-full bg-black/[0.045] px-3.5 py-1.5 text-[13px] font-medium text-[#1d1d1f] transition-colors hover:bg-black/[0.08]"
          >
            &larr; Back to Dashboard
          </Link>
        </div>
        <ErrorMessage
          message={projectError || 'Project not found.'}
          onRetry={() => loadAll()}
        />
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6 sm:py-10">
      <div>
        <Link
          to="/dashboard"
          className="inline-flex items-center gap-1.5 rounded-full bg-black/[0.045] px-3.5 py-1.5 text-[13px] font-medium text-[#1d1d1f] transition-colors hover:bg-black/[0.08]"
        >
          &larr; Back to Dashboard
        </Link>
      </div>

      {/* Project Header */}
      <section className="apple-card rounded-[22px] p-6 sm:p-7">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-[26px] font-semibold tracking-[-0.03em] text-[#1d1d1f]">
                {project.name}
              </h1>
              <StatusBadge status={latestCheck?.status || 'unknown'} />
            </div>
            <p className="mt-1 text-sm text-[#6e6e73]">
              <a
                href={project.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[#007aff] transition-colors hover:underline"
              >
                {project.url}
              </a>
            </p>
            {project.description && (
              <p className="mt-2.5 text-sm leading-relaxed text-[#6e6e73]">{project.description}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCheckNow}
              disabled={isChecking}
              className="rounded-full bg-[#007aff] px-4 py-2 text-[13px] font-semibold text-white shadow-[0_2px_6px_rgba(0,122,255,0.28)] transition-all hover:bg-[#0066d6] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isChecking ? 'Checking...' : 'Check Now'}
            </button>
            <button
              type="button"
              onClick={() => {
                setEditError('');
                setIsEditOpen(true);
              }}
              className="rounded-full border border-black/[0.1] bg-white px-4 py-2 text-[13px] font-medium text-[#1d1d1f] transition-colors hover:bg-[#f5f5f7]"
            >
              Edit
            </button>
            <button
              type="button"
              onClick={() => {
                setDeleteError('');
                setIsDeleteOpen(true);
              }}
              className="rounded-full border border-[#ff3b30]/20 bg-[#ff3b30]/[0.05] px-4 py-2 text-[13px] font-medium text-[#c9231b] transition-colors hover:bg-[#ff3b30]/[0.12]"
            >
              Delete
            </button>
          </div>
        </div>

        {/* Socket connection notice if degraded */}
        {connectionStatus === 'error' && socketError && (
          <p className="mt-4 rounded-2xl border border-[#ff9500]/25 bg-[#ff9500]/[0.09] px-4 py-2.5 text-xs font-medium text-[#9e5800]">
            {socketError}
          </p>
        )}

        {manualCheckError && (
          <div className="mt-4">
            <ErrorMessage
              message={manualCheckError}
              onDismiss={() => setManualCheckError('')}
            />
          </div>
        )}

        {manualCheckResult && (
          <div
            role="status"
            className={`mt-4 rounded-2xl border px-4 py-3 text-sm ${
              manualCheckResult.status === 'up'
                ? 'border-[#34c759]/25 bg-[#34c759]/10 text-[#167930]'
                : 'border-[#ff3b30]/20 bg-[#ff3b30]/[0.07] text-[#b41d15]'
            }`}
          >
            <p className="font-semibold">
              Latest manual check: {describeCheckOutcome(manualCheckResult)}
            </p>
            <p className="tabular-metrics mt-1 text-xs opacity-90">
              Response time: {formatResponseTimeMs(manualCheckResult.responseTimeMs)} · HTTP status:{' '}
              {manualCheckResult.statusCode != null ? manualCheckResult.statusCode : 'None'} ·
              Reachable: {manualCheckResult.isReachable ? 'Yes' : 'No'} · Checked at:{' '}
              {formatTimestamp(manualCheckResult.checkedAt)}
            </p>
          </div>
        )}
      </section>

      {/* Rolling Uptime & Response Time Statistics */}
      <StatsCards
        stats={stats}
        period={statsPeriod}
        isLoading={statsLoading}
        error={statsError}
        onPeriodChange={handlePeriodChange}
        onRetry={() => fetchStats(statsPeriod)}
      />

      {/* Incidents (Open + Resolved) */}
      <IncidentList
        incidents={incidents}
        pagination={incidentsPagination}
        isLoading={incidentsLoading}
        error={incidentsError}
        onPageChange={(nextPage) => void fetchIncidents(nextPage)}
        onRetry={() => void fetchIncidents(incidentsPagination.page)}
      />

      {/* Paginated Deployment Events */}
      <DeploymentList
        deployments={deployments}
        pagination={deploymentsPagination}
        statusFilter={deploymentStatusFilter}
        environmentFilter={deploymentEnvironmentFilter}
        isLoading={deploymentsLoading}
        error={deploymentsError}
        onStatusFilterChange={(nextStatus) => {
          setDeploymentStatusFilter(nextStatus);
          void fetchDeployments(1, nextStatus, deploymentEnvironmentRef.current);
        }}
        onEnvironmentFilterChange={(nextEnv) => {
          setDeploymentEnvironmentFilter(nextEnv);
          void fetchDeployments(1, deploymentStatusRef.current, nextEnv);
        }}
        onPageChange={(nextPage) =>
          void fetchDeployments(nextPage, deploymentStatusFilter, deploymentEnvironmentFilter)
        }
        onRetry={() =>
          void fetchDeployments(
            deploymentsPagination.page,
            deploymentStatusFilter,
            deploymentEnvironmentFilter
          )
        }
      />

      {/* Paginated Check History */}
      <CheckHistory
        checks={checks}
        pagination={checksPagination}
        isLoading={checksLoading}
        error={checksError}
        onPageChange={(nextPage) => void fetchChecks(nextPage)}
        onRetry={() => void fetchChecks(checksPagination.page)}
      />

      {isEditOpen && (
        <ProjectForm
          mode="edit"
          initialValues={project}
          isSubmitting={isSavingEdit}
          serverError={editError}
          onSubmit={handleSaveEdit}
          onCancel={() => {
            if (!isSavingEdit) {
              setIsEditOpen(false);
            }
          }}
        />
      )}

      <ConfirmDialog
        isOpen={isDeleteOpen}
        title="Delete project"
        message={`Are you sure you want to delete "${project.name}"?`}
        confirmLabel="Delete project"
        isLoading={isDeleting}
        error={deleteError}
        onConfirm={handleDeleteProject}
        onCancel={() => {
          if (!isDeleting) {
            setIsDeleteOpen(false);
          }
        }}
      />
    </main>
  );
}
