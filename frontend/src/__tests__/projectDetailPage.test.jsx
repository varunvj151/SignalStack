import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../context/AuthContext';
import { SocketContext } from '../context/SocketContext';
import ProjectDetailPage from '../pages/ProjectDetailPage';
import * as projectService from '../services/projectService';

vi.mock('../services/projectService');

const PROJECT_ID = '607f1f77bcf86cd799439099';

function renderProjectDetail({ routeId = PROJECT_ID } = {}) {
  const handlers = {};
  const subscribe = vi.fn((event, fn) => {
    if (!handlers[event]) handlers[event] = new Set();
    handlers[event].add(fn);
    return () => handlers[event].delete(fn);
  });

  const authValue = {
    user: { _id: 'user-1', name: 'Jane Doe', email: 'jane@example.com' },
    token: 'valid.jwt',
    isAuthenticated: true,
    logout: vi.fn(),
  };

  const socketValue = {
    connectionStatus: 'connected',
    socketError: null,
    isConnected: true,
    reconnectCount: 0,
    subscribe,
  };

  const utils = render(
    <MemoryRouter initialEntries={[`/projects/${routeId}`]}>
      <AuthContext.Provider value={authValue}>
        <SocketContext.Provider value={socketValue}>
          <Routes>
            <Route path="/dashboard" element={<div>Dashboard Home</div>} />
            <Route path="/projects/:id" element={<ProjectDetailPage />} />
          </Routes>
        </SocketContext.Provider>
      </AuthContext.Provider>
    </MemoryRouter>
  );

  return {
    ...utils,
    triggerSocketEvent: (event, payload) => {
      act(() => {
        handlers[event]?.forEach((fn) => fn(payload));
      });
    },
  };
}

describe('ProjectDetailPage — Stats, History, Incidents, Manual Checks & Real-Time Updates', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    projectService.getProjectById.mockResolvedValue({
      _id: PROJECT_ID,
      name: 'Musify',
      url: 'https://musifyq.netlify.app',
      description: 'Music app',
    });
    projectService.getProjectDeployments.mockResolvedValue({
      deployments: [],
      pagination: { page: 1, limit: 10, totalRecords: 0, totalPages: 0 },
    });
  });

  it('displays null uptime and null latency as N/A (never 0%), explains check-based uptime, and switches periods', async () => {
    const user = userEvent.setup();

    projectService.getProjectStats
      .mockResolvedValueOnce({
        project: PROJECT_ID,
        period: '24h',
        totalChecks: 0,
        successfulChecks: 0,
        failedChecks: 0,
        uptimePercentage: null,
        averageResponseTimeMs: null,
      })
      .mockResolvedValueOnce({
        project: PROJECT_ID,
        period: '7d',
        totalChecks: 10,
        successfulChecks: 9,
        failedChecks: 1,
        uptimePercentage: 90,
        averageResponseTimeMs: 48,
      });

    projectService.getProjectChecks.mockResolvedValue({
      checks: [],
      latestCheck: null,
      pagination: { page: 1, limit: 10, totalRecords: 0, totalPages: 0 },
    });
    projectService.getProjectIncidents.mockResolvedValue({
      incidents: [],
      pagination: { page: 1, limit: 10, totalRecords: 0, totalPages: 0 },
    });

    renderProjectDetail();

    expect(await screen.findByRole('heading', { name: 'Musify' })).toBeInTheDocument();
    expect(screen.getByText('NOT CHECKED')).toBeInTheDocument();
    expect(screen.getByText(/No checks in period/i)).toBeInTheDocument();
    expect(screen.getByText(/check-based \(successful checks divided by total checks\)/i)).toBeInTheDocument();
    expect(screen.queryByText('0%')).not.toBeInTheDocument();

    // Switch period to 7d
    await user.click(screen.getByRole('button', { name: '7 Days' }));

    await waitFor(() => {
      expect(projectService.getProjectStats).toHaveBeenCalledWith(PROJECT_ID, '7d');
    });
    expect(await screen.findByText('90%')).toBeInTheDocument();
    expect(screen.getByText('48 ms')).toBeInTheDocument();
  });

  it('renders paginated check history and incident records with reachability & duration details', async () => {
    const user = userEvent.setup();

    projectService.getProjectStats.mockResolvedValue({
      period: '24h',
      totalChecks: 12,
      successfulChecks: 10,
      failedChecks: 2,
      uptimePercentage: 83.33,
      averageResponseTimeMs: 65,
    });
    projectService.getProjectChecks
      .mockResolvedValueOnce({
        checks: [
          {
            _id: 'c1',
            status: 'down',
            statusCode: 502,
            responseTimeMs: 90,
            isReachable: true,
            errorType: 'http_error',
            checkedAt: '2026-11-30T12:05:00.000Z',
          },
          {
            _id: 'c2',
            status: 'down',
            statusCode: null,
            responseTimeMs: null,
            isReachable: false,
            errorType: 'timeout',
            checkedAt: '2026-11-30T12:00:00.000Z',
          },
        ],
        latestCheck: { _id: 'c1', status: 'down', statusCode: 502, isReachable: true },
        pagination: { page: 1, limit: 10, totalRecords: 12, totalPages: 2 },
      })
      .mockResolvedValueOnce({
        checks: [
          {
            _id: 'c3',
            status: 'up',
            statusCode: 200,
            responseTimeMs: 40,
            isReachable: true,
            errorType: null,
            checkedAt: '2026-11-30T11:00:00.000Z',
          },
        ],
        pagination: { page: 2, limit: 10, totalRecords: 12, totalPages: 2 },
      });

    projectService.getProjectIncidents.mockResolvedValue({
      incidents: [
        {
          id: 'inc-open',
          status: 'open',
          startedAt: '2026-11-30T12:00:00.000Z',
          resolvedAt: null,
          failureCount: 2,
          durationMs: null,
          lastErrorType: 'http_error',
        },
        {
          id: 'inc-resolved',
          status: 'resolved',
          startedAt: '2026-11-29T10:00:00.000Z',
          resolvedAt: '2026-11-29T10:05:30.000Z',
          failureCount: 3,
          durationMs: 330000,
          lastErrorType: 'timeout',
        },
      ],
      pagination: { page: 1, limit: 10, totalRecords: 2, totalPages: 1 },
    });

    renderProjectDetail();

    expect(await screen.findByText('Server responded (app DOWN)')).toBeInTheDocument();
    expect(screen.getByText('Unreachable')).toBeInTheDocument();
    expect(screen.getAllByText('Request timed out')).toHaveLength(2);
    expect(screen.getByText('5m 30s')).toBeInTheDocument();
    expect(screen.getByText('OPEN')).toBeInTheDocument();
    expect(screen.getByText('RESOLVED')).toBeInTheDocument();

    // Paginate check history to page 2
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => {
      expect(projectService.getProjectChecks).toHaveBeenCalledWith(PROJECT_ID, {
        page: 2,
        limit: 10,
      });
    });
    expect(await screen.findByText('40 ms')).toBeInTheDocument();
  });

  it('triggers manual Check Now, updates UI without duplicate calls, and handles real-time events safely', async () => {
    const user = userEvent.setup();

    projectService.getProjectStats.mockResolvedValue({
      period: '24h',
      totalChecks: 1,
      successfulChecks: 1,
      failedChecks: 0,
      uptimePercentage: 100,
      averageResponseTimeMs: 30,
    });
    projectService.getProjectChecks.mockResolvedValue({
      checks: [],
      latestCheck: null,
      pagination: { page: 1, limit: 10, totalRecords: 0, totalPages: 0 },
    });
    projectService.getProjectIncidents.mockResolvedValue({
      incidents: [],
      pagination: { page: 1, limit: 10, totalRecords: 0, totalPages: 0 },
    });
    projectService.triggerProjectCheck.mockResolvedValueOnce({
      _id: 'manual-1',
      project: PROJECT_ID,
      status: 'up',
      statusCode: 200,
      responseTimeMs: 28,
      isReachable: true,
      errorType: null,
      checkedAt: '2026-11-30T13:00:00.000Z',
    });

    const { triggerSocketEvent } = renderProjectDetail();

    const checkButton = await screen.findByRole('button', { name: /Check Now/i });
    await user.click(checkButton);

    expect(
      await screen.findByText(/Latest manual check: Server reachable \(HTTP 200\)/i)
    ).toBeInTheDocument();

    // Real-time event for a DIFFERENT project must be ignored
    triggerSocketEvent('incident:opened', {
      incidentId: 'other-inc',
      projectId: 'different-project-id',
      startedAt: '2026-11-30T13:05:00.000Z',
      status: 'open',
      failureCount: 1,
      lastErrorType: 'timeout',
    });
    expect(screen.queryByText('Request timed out')).not.toBeInTheDocument();

    // Real-time incident:opened + duplicate + incident:resolved for THIS project
    const openedRestRecord = {
      id: 'inc-real-1',
      status: 'open',
      startedAt: '2026-11-30T13:10:00.000Z',
      resolvedAt: null,
      failureCount: 1,
      durationMs: null,
      lastErrorType: 'timeout',
    };
    projectService.getProjectIncidents.mockResolvedValue({
      incidents: [openedRestRecord],
      pagination: { page: 1, limit: 10, totalRecords: 1, totalPages: 1 },
    });

    triggerSocketEvent('incident:opened', {
      incidentId: 'inc-real-1',
      projectId: PROJECT_ID,
      startedAt: '2026-11-30T13:10:00.000Z',
      status: 'open',
      failureCount: 1,
      lastErrorType: 'timeout',
    });
    triggerSocketEvent('incident:opened', {
      incidentId: 'inc-real-1',
      projectId: PROJECT_ID,
      startedAt: '2026-11-30T13:10:00.000Z',
      status: 'open',
      failureCount: 1,
      lastErrorType: 'timeout',
    });
    expect(await screen.findAllByText('Request timed out')).toHaveLength(1);

    projectService.getProjectIncidents.mockResolvedValue({
      incidents: [
        {
          ...openedRestRecord,
          status: 'resolved',
          resolvedAt: '2026-11-30T13:12:00.000Z',
          durationMs: 120000,
        },
      ],
      pagination: { page: 1, limit: 10, totalRecords: 1, totalPages: 1 },
    });
    triggerSocketEvent('incident:resolved', {
      incidentId: 'inc-real-1',
      projectId: PROJECT_ID,
      startedAt: '2026-11-30T13:10:00.000Z',
      resolvedAt: '2026-11-30T13:12:00.000Z',
      durationMs: 120000,
      status: 'resolved',
      failureCount: 1,
    });
    expect(await screen.findByText('2m')).toBeInTheDocument();
  });

  it('handles invalid/not-found projects and partial API section failures gracefully', async () => {
    projectService.getProjectById.mockRejectedValueOnce({
      response: { status: 404, data: { message: 'Project not found.' } },
    });

    renderProjectDetail({ routeId: '607f1f77bcf86cd799439000' });

    expect(await screen.findByRole('alert')).toHaveTextContent('Project not found.');
    expect(screen.getByRole('link', { name: /Back to Dashboard/i })).toBeInTheDocument();

    // Partial failure: project + checks succeed while stats fails
    projectService.getProjectById.mockResolvedValueOnce({
      _id: PROJECT_ID,
      name: 'Partial OK',
      url: 'https://partial.example.com',
      description: '',
    });
    projectService.getProjectStats.mockRejectedValueOnce({
      response: { status: 500, data: { message: 'Stats unavailable' } },
    });
    projectService.getProjectChecks.mockResolvedValueOnce({
      checks: [
        {
          _id: 'c-ok',
          status: 'up',
          statusCode: 200,
          responseTimeMs: 21,
          isReachable: true,
          errorType: null,
          checkedAt: '2026-11-30T14:00:00.000Z',
        },
      ],
      latestCheck: { _id: 'c-ok', status: 'up', statusCode: 200, isReachable: true },
      pagination: { page: 1, limit: 10, totalRecords: 1, totalPages: 1 },
    });
    projectService.getProjectIncidents.mockResolvedValueOnce({
      incidents: [],
      pagination: { page: 1, limit: 10, totalRecords: 0, totalPages: 0 },
    });

    renderProjectDetail();

    expect(await screen.findByRole('heading', { name: 'Partial OK' })).toBeInTheDocument();
    expect(await screen.findByText('Stats unavailable')).toBeInTheDocument();
    expect(screen.getByText('21 ms')).toBeInTheDocument();
  });

  it('displays deployment history, handles filters/errors, and updates live on deployment:updated events', async () => {
    const user = userEvent.setup();

    projectService.getProjectStats.mockResolvedValue({
      period: '24h',
      totalChecks: 0,
      successfulChecks: 0,
      failedChecks: 0,
      uptimePercentage: null,
      averageResponseTimeMs: null,
    });
    projectService.getProjectChecks.mockResolvedValue({
      checks: [],
      latestCheck: null,
      pagination: { page: 1, limit: 10, totalRecords: 0, totalPages: 0 },
    });
    projectService.getProjectIncidents.mockResolvedValue({
      incidents: [],
      pagination: { page: 1, limit: 10, totalRecords: 0, totalPages: 0 },
    });
    projectService.getProjectDeployments
      .mockResolvedValueOnce({
        deployments: [
          {
            id: 'dep-doc-1',
            project: PROJECT_ID,
            provider: 'generic',
            deploymentId: 'dep_live_1',
            environment: 'production',
            status: 'in_progress',
            deploymentUrl: null,
            commitSha: '1234567abcdef',
            startedAt: '2026-12-02T11:00:00.000Z',
            eventReceivedAt: '2026-12-02T11:00:01.000Z',
          },
        ],
        pagination: { page: 1, limit: 10, totalRecords: 1, totalPages: 1 },
      })
      .mockResolvedValueOnce({
        deployments: [
          {
            id: 'dep-doc-1',
            project: PROJECT_ID,
            provider: 'generic',
            deploymentId: 'dep_live_1',
            environment: 'production',
            status: 'succeeded',
            deploymentUrl: 'https://live.example.com',
            commitSha: '1234567abcdef',
            startedAt: '2026-12-02T11:00:00.000Z',
            completedAt: '2026-12-02T11:01:00.000Z',
            eventReceivedAt: '2026-12-02T11:01:01.000Z',
          },
        ],
        pagination: { page: 1, limit: 10, totalRecords: 1, totalPages: 1 },
      })
      .mockResolvedValueOnce({
        deployments: [],
        pagination: { page: 1, limit: 10, totalRecords: 0, totalPages: 0 },
      });

    const { triggerSocketEvent } = renderProjectDetail();

    expect(await screen.findByText('dep_live_1')).toBeInTheDocument();
    expect(screen.getByText('IN PROGRESS')).toBeInTheDocument();

    // Ignore deployment event for a different project
    triggerSocketEvent('deployment:updated', {
      id: 'dep-other',
      projectId: 'different-project-id',
      provider: 'generic',
      deploymentId: 'dep_other_proj',
      environment: 'production',
      status: 'failed',
      eventReceivedAt: '2026-12-02T11:00:30.000Z',
    });
    expect(screen.queryByText('dep_other_proj')).not.toBeInTheDocument();

    // Real-time update transitions dep_live_1 -> SUCCEEDED with valid URL
    triggerSocketEvent('deployment:updated', {
      id: 'dep-doc-1',
      projectId: PROJECT_ID,
      provider: 'generic',
      deploymentId: 'dep_live_1',
      environment: 'production',
      status: 'succeeded',
      deploymentUrl: 'https://live.example.com',
      commitSha: '1234567abcdef',
      startedAt: '2026-12-02T11:00:00.000Z',
      completedAt: '2026-12-02T11:01:00.000Z',
      eventReceivedAt: '2026-12-02T11:01:01.000Z',
    });

    expect(await screen.findByText('SUCCEEDED')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open URL' })).toHaveAttribute(
      'href',
      'https://live.example.com'
    );

    // Filter deployments triggers API call with filter
    await user.selectOptions(screen.getByLabelText('Filter deployments by status'), 'failed');
    await waitFor(() => {
      expect(projectService.getProjectDeployments).toHaveBeenLastCalledWith(PROJECT_ID, {
        page: 1,
        limit: 10,
        status: 'failed',
        environment: '',
      });
    });
  });
});
