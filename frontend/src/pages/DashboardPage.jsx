import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ConfirmDialog from '../components/ConfirmDialog';
import ErrorMessage from '../components/ErrorMessage';
import LoadingState from '../components/LoadingState';
import ProjectCard from '../components/ProjectCard';
import ProjectForm from '../components/ProjectForm';
import { useSocket } from '../context/SocketContext';
import { extractApiErrorMessage } from '../services/apiClient';
import {
  createProject,
  deleteProject,
  fetchProjectOverviewSnapshot,
  listProjects,
  triggerProjectCheck,
  updateProject,
} from '../services/projectService';
import { SOCKET_EVENTS } from '../services/socketClient';
import { describeCheckOutcome } from '../utils/formatters';

function getIncidentId(incident) {
  return incident?.id || incident?.incidentId || null;
}

export default function DashboardPage() {
  const { connectionStatus, socketError, reconnectCount, subscribe } = useSocket();

  const [projects, setProjects] = useState([]);
  const [snapshots, setSnapshots] = useState({});
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionSuccess, setActionSuccess] = useState(null);

  // Form modal state for creating or editing a project
  const [formModal, setFormModal] = useState({ open: false, mode: 'create', project: null });
  const [isFormSubmitting, setIsFormSubmitting] = useState(false);
  const [formError, setFormError] = useState('');

  // Delete confirmation dialog state
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  // Per-project Check Now loading & error state
  const inFlightChecksRef = useRef(new Set());
  const [checkingMap, setCheckingMap] = useState({});
  const [checkErrors, setCheckErrors] = useState({});

  const projectsRef = useRef([]);
  projectsRef.current = projects;

  const refreshSingleSnapshot = useCallback(async (projectId) => {
    try {
      const snapshot = await fetchProjectOverviewSnapshot(projectId);
      setSnapshots((prev) => {
        const current = prev[projectId];
        const currentTime = current?.latestCheck?.checkedAt
          ? new Date(current.latestCheck.checkedAt).getTime()
          : 0;
        const incomingTime = snapshot.latestCheck?.checkedAt
          ? new Date(snapshot.latestCheck.checkedAt).getTime()
          : 0;

        const latestCheck =
          snapshot.latestCheck && incomingTime >= currentTime
            ? snapshot.latestCheck
            : current?.latestCheck || snapshot.latestCheck || null;

        return {
          ...prev,
          [projectId]: {
            latestCheck,
            openIncident: snapshot.openIncident,
            latestDeployment: snapshot.latestDeployment || current?.latestDeployment || null,
            partialError: snapshot.partialError,
          },
        };
      });
    } catch {
      // Partial snapshot errors are isolated inside fetchProjectOverviewSnapshot.
    }
  }, []);

  const loadDashboard = useCallback(async ({ silent = false } = {}) => {
    if (!silent) {
      setIsLoading(true);
    }
    setLoadError('');

    try {
      const loadedProjects = await listProjects();
      setProjects(loadedProjects);

      const snapshotEntries = await Promise.all(
        loadedProjects.map(async (project) => {
          const snapshot = await fetchProjectOverviewSnapshot(project._id);
          return [project._id, snapshot];
        })
      );

      setSnapshots(Object.fromEntries(snapshotEntries));
    } catch (error) {
      setLoadError(extractApiErrorMessage(error, 'Failed to load monitored projects.'));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  // Recover missed events automatically after a Socket.IO reconnection.
  useEffect(() => {
    if (reconnectCount > 0) {
      loadDashboard({ silent: true });
    }
  }, [loadDashboard, reconnectCount]);

  // Subscribe to real-time monitoring events for the authenticated owner's rooms.
  useEffect(() => {
    const unsubCheck = subscribe(SOCKET_EVENTS.CHECK_COMPLETED, (event) => {
      if (!event?.projectId) {
        return;
      }
      const isOwnedProject = projectsRef.current.some((p) => p._id === event.projectId);
      if (!isOwnedProject) {
        return;
      }

      const incomingTime = new Date(event.checkedAt).getTime();

      setSnapshots((prev) => {
        const current = prev[event.projectId] || {
          latestCheck: null,
          openIncident: null,
          partialError: null,
        };
        const currentTime = current.latestCheck?.checkedAt
          ? new Date(current.latestCheck.checkedAt).getTime()
          : 0;

        if (!Number.isNaN(currentTime) && !Number.isNaN(incomingTime) && incomingTime < currentTime) {
          return prev;
        }

        return {
          ...prev,
          [event.projectId]: {
            ...current,
            latestCheck: {
              project: event.projectId,
              status: event.status,
              statusCode: event.statusCode ?? null,
              responseTimeMs: event.responseTimeMs ?? null,
              isReachable: Boolean(event.isReachable),
              errorType: event.errorType ?? null,
              checkedAt: event.checkedAt,
            },
          },
        };
      });

      // Refresh open incident failureCount from authoritative REST state if down.
      if (event.status === 'down') {
        void refreshSingleSnapshot(event.projectId);
      }
    });

    const unsubOpened = subscribe(SOCKET_EVENTS.INCIDENT_OPENED, (event) => {
      if (!event?.projectId || !event?.incidentId) {
        return;
      }
      const isOwnedProject = projectsRef.current.some((p) => p._id === event.projectId);
      if (!isOwnedProject) {
        return;
      }

      setSnapshots((prev) => {
        const current = prev[event.projectId] || {
          latestCheck: null,
          openIncident: null,
          partialError: null,
        };

        const existingId = getIncidentId(current.openIncident);
        if (existingId === event.incidentId) {
          return prev;
        }

        return {
          ...prev,
          [event.projectId]: {
            ...current,
            openIncident: {
              id: event.incidentId,
              project: event.projectId,
              startedAt: event.startedAt,
              status: 'open',
              failureCount: event.failureCount ?? 1,
              lastErrorType: event.lastErrorType ?? null,
            },
          },
        };
      });

      void refreshSingleSnapshot(event.projectId);
    });

    const unsubResolved = subscribe(SOCKET_EVENTS.INCIDENT_RESOLVED, (event) => {
      if (!event?.projectId || !event?.incidentId) {
        return;
      }

      setSnapshots((prev) => {
        const current = prev[event.projectId];
        if (!current?.openIncident) {
          return prev;
        }

        const existingId = getIncidentId(current.openIncident);
        if (existingId && existingId !== event.incidentId) {
          return prev;
        }

        return {
          ...prev,
          [event.projectId]: {
            ...current,
            openIncident: null,
          },
        };
      });

      void refreshSingleSnapshot(event.projectId);
    });

    const unsubDeployment = subscribe(SOCKET_EVENTS.DEPLOYMENT_UPDATED, (event) => {
      if (!event?.projectId || !event?.deploymentId) {
        return;
      }
      const isOwnedProject = projectsRef.current.some((p) => p._id === event.projectId);
      if (!isOwnedProject) {
        return;
      }

      setSnapshots((prev) => {
        const current = prev[event.projectId] || {
          latestCheck: null,
          openIncident: null,
          latestDeployment: null,
          partialError: null,
        };

        return {
          ...prev,
          [event.projectId]: {
            ...current,
            latestDeployment: {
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
            },
          },
        };
      });
    });

    return () => {
      unsubCheck();
      unsubOpened();
      unsubResolved();
      unsubDeployment();
    };
  }, [refreshSingleSnapshot, subscribe]);

  // Compute overview KPI counts directly from current project snapshots.
  const summary = useMemo(() => {
    let up = 0;
    let down = 0;
    let unknown = 0;
    let openIncidents = 0;

    for (const project of projects) {
      const snap = snapshots[project._id];
      const status = snap?.latestCheck?.status;
      if (status === 'up') {
        up += 1;
      } else if (status === 'down') {
        down += 1;
      } else {
        unknown += 1;
      }

      if (snap?.openIncident && snap.openIncident.status === 'open') {
        openIncidents += 1;
      }
    }

    return {
      total: projects.length,
      up,
      down,
      unknown,
      openIncidents,
    };
  }, [projects, snapshots]);

  const handleOpenCreateModal = () => {
    setFormError('');
    setFormModal({ open: true, mode: 'create', project: null });
  };

  const handleOpenEditModal = (project) => {
    setFormError('');
    setFormModal({ open: true, mode: 'edit', project });
  };

  const handleFormSubmit = async (values) => {
    setFormError('');
    setIsFormSubmitting(true);

    try {
      if (formModal.mode === 'edit' && formModal.project) {
        const updated = await updateProject(formModal.project._id, values);
        setProjects((prev) =>
          prev.map((item) => (item._id === updated._id ? updated : item))
        );
        setActionSuccess({ type: 'success', message: `Updated "${updated.name}".` });
      } else {
        const created = await createProject(values);
        setProjects((prev) => [created, ...prev]);
        setSnapshots((prev) => ({
          ...prev,
          [created._id]: {
            latestCheck: null,
            openIncident: null,
            latestDeployment: null,
            partialError: null,
          },
        }));
        setActionSuccess({ type: 'success', message: `Created "${created.name}".` });
      }
      setFormModal({ open: false, mode: 'create', project: null });
    } catch (error) {
      setFormError(extractApiErrorMessage(error, 'Failed to save project.'));
    } finally {
      setIsFormSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) {
      return;
    }

    setDeleteError('');
    setIsDeleting(true);

    try {
      await deleteProject(deleteTarget._id);
      const removedId = deleteTarget._id;
      const removedName = deleteTarget.name;

      setProjects((prev) => prev.filter((item) => item._id !== removedId));
      setSnapshots((prev) => {
        const next = { ...prev };
        delete next[removedId];
        return next;
      });
      setDeleteTarget(null);
      setActionSuccess({ type: 'success', message: `Deleted "${removedName}".` });
    } catch (error) {
      setDeleteError(extractApiErrorMessage(error, 'Failed to delete project.'));
    } finally {
      setIsDeleting(false);
    }
  };

  const handleCheckNow = async (projectId) => {
    if (inFlightChecksRef.current.has(projectId)) {
      return;
    }

    inFlightChecksRef.current.add(projectId);
    setCheckingMap((prev) => ({ ...prev, [projectId]: true }));
    setCheckErrors((prev) => ({ ...prev, [projectId]: '' }));

    try {
      const check = await triggerProjectCheck(projectId);
      if (check) {
        setSnapshots((prev) => ({
          ...prev,
          [projectId]: {
            ...(prev[projectId] || { openIncident: null, partialError: null }),
            latestCheck: check,
          },
        }));
        const target = projectsRef.current.find((p) => p._id === projectId);
        setActionSuccess({
          type: check.status === 'down' ? 'error' : 'success',
          message: `${target?.name || 'Project'}: ${describeCheckOutcome(check)}.`,
        });
      }
      await refreshSingleSnapshot(projectId);
    } catch (error) {
      setCheckErrors((prev) => ({
        ...prev,
        [projectId]: extractApiErrorMessage(error, 'Health check failed.'),
      }));
    } finally {
      inFlightChecksRef.current.delete(projectId);
      setCheckingMap((prev) => ({ ...prev, [projectId]: false }));
    }
  };

  return (
    <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <div className="mb-6 flex flex-col gap-4 border-b border-slate-200 pb-6 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Monitoring Dashboard
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Manage monitored websites, trigger on-demand checks, and observe live incident updates.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => loadDashboard()}
            className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Refresh
          </button>
          <button
            type="button"
            onClick={handleOpenCreateModal}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
          >
            Add Project
          </button>
        </div>
      </div>

      {/* Real-time socket status notice when offline or reconnecting — REST remains usable */}
      {connectionStatus === 'error' && socketError && (
        <div
          role="status"
          className="mb-5 rounded-md border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800"
        >
          {socketError}
        </div>
      )}
      {connectionStatus === 'reconnecting' && (
        <div
          role="status"
          className="mb-5 rounded-md border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800"
        >
          Reconnecting live telemetry stream... REST data will sync automatically once connected.
        </div>
      )}

      {actionSuccess?.message && (
        <div
          role="status"
          className={`mb-5 flex items-center justify-between gap-3 rounded-md border px-4 py-2.5 text-sm ${
            actionSuccess.type === 'error'
              ? 'border-red-200 bg-red-50 text-red-800'
              : 'border-emerald-200 bg-emerald-50 text-emerald-800'
          }`}
        >
          <span>{actionSuccess.message}</span>
          <button
            type="button"
            onClick={() => setActionSuccess(null)}
            className="text-xs font-medium underline underline-offset-2"
          >
            Dismiss
          </button>
        </div>
      )}

      {loadError && (
        <div className="mb-6">
          <ErrorMessage message={loadError} onRetry={() => loadDashboard()} />
        </div>
      )}

      {/* Overview Summary KPI Cards */}
      <section aria-label="Monitoring summary" className="mb-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Total Projects</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900">{summary.total}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">UP Websites</p>
          <p className="mt-1 text-2xl font-semibold text-emerald-700">{summary.up}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">DOWN Websites</p>
          <p className="mt-1 text-2xl font-semibold text-red-700">{summary.down}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Not Checked</p>
          <p className="mt-1 text-2xl font-semibold text-slate-700">{summary.unknown}</p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Open Incidents</p>
          <p className="mt-1 text-2xl font-semibold text-red-700">{summary.openIncidents}</p>
        </div>
      </section>

      {/* Monitored Projects List */}
      {isLoading ? (
        <LoadingState message="Loading monitored projects..." />
      ) : projects.length === 0 && !loadError ? (
        <section className="rounded-lg border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
          <h2 className="text-base font-semibold text-slate-900">No monitored projects yet</h2>
          <p className="mt-1 text-sm text-slate-600">
            Add your first HTTP or HTTPS endpoint to start tracking uptime, latency, and incidents.
          </p>
          <button
            type="button"
            onClick={handleOpenCreateModal}
            className="mt-4 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
          >
            Add your first project
          </button>
        </section>
      ) : (
        <section aria-label="Monitored projects" className="grid gap-4 md:grid-cols-2">
          {projects.map((project) => {
            const snap = snapshots[project._id];
            return (
              <ProjectCard
                key={project._id}
                project={project}
                latestCheck={snap?.latestCheck || null}
                openIncident={snap?.openIncident || null}
                latestDeployment={snap?.latestDeployment || null}
                partialError={snap?.partialError || ''}
                isChecking={Boolean(checkingMap[project._id])}
                checkError={checkErrors[project._id] || ''}
                onCheckNow={handleCheckNow}
                onEdit={handleOpenEditModal}
                onDelete={(target) => {
                  setDeleteError('');
                  setDeleteTarget(target);
                }}
              />
            );
          })}
        </section>
      )}

      {formModal.open && (
        <ProjectForm
          mode={formModal.mode}
          initialValues={
            formModal.project || { name: '', url: '', description: '' }
          }
          isSubmitting={isFormSubmitting}
          serverError={formError}
          onSubmit={handleFormSubmit}
          onCancel={() => {
            if (!isFormSubmitting) {
              setFormModal({ open: false, mode: 'create', project: null });
            }
          }}
        />
      )}

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        title="Delete project"
        message={
          deleteTarget
            ? `Are you sure you want to remove "${deleteTarget.name}" (${deleteTarget.url}) from monitoring?`
            : ''
        }
        confirmLabel="Delete project"
        isLoading={isDeleting}
        error={deleteError}
        onConfirm={handleConfirmDelete}
        onCancel={() => {
          if (!isDeleting) {
            setDeleteTarget(null);
          }
        }}
      />
    </main>
  );
}
