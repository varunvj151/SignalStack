import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../context/AuthContext';
import { SocketContext } from '../context/SocketContext';
import DashboardPage from '../pages/DashboardPage';
import * as projectService from '../services/projectService';

vi.mock('../services/projectService');

function renderDashboard({
  projects = [],
  snapshots = {},
  socketState = { connectionStatus: 'connected', socketError: null, reconnectCount: 0 },
} = {}) {
  const eventHandlers = {};
  const subscribe = vi.fn((eventName, handler) => {
    if (!eventHandlers[eventName]) {
      eventHandlers[eventName] = new Set();
    }
    eventHandlers[eventName].add(handler);
    return () => {
      eventHandlers[eventName].delete(handler);
    };
  });

  projectService.listProjects.mockResolvedValue(projects);
  projectService.fetchProjectOverviewSnapshot.mockImplementation(async (projectId) => {
    return (
      snapshots[projectId] || {
        latestCheck: null,
        openIncident: null,
        partialError: null,
      }
    );
  });

  const authValue = {
    user: { _id: 'user-1', name: 'Jane Doe', email: 'jane@example.com' },
    token: 'valid.jwt.token',
    isAuthenticated: true,
    logout: vi.fn(),
  };

  let currentSocketValue = {
    ...socketState,
    isConnected: socketState.connectionStatus === 'connected',
    subscribe,
  };

  const ui = (socketVal = currentSocketValue) => (
    <MemoryRouter>
      <AuthContext.Provider value={authValue}>
        <SocketContext.Provider value={socketVal}>
          <DashboardPage />
        </SocketContext.Provider>
      </AuthContext.Provider>
    </MemoryRouter>
  );

  const utils = render(ui());

  return {
    ...utils,
    triggerSocketEvent: (eventName, payload) => {
      act(() => {
        eventHandlers[eventName]?.forEach((fn) => fn(payload));
      });
    },
    rerenderWithSocket: (nextSocketState) => {
      currentSocketValue = {
        ...nextSocketState,
        isConnected: nextSocketState.connectionStatus === 'connected',
        subscribe,
      };
      utils.rerender(ui(currentSocketValue));
    },
  };
}

describe('DashboardPage — Monitoring Overview, CRUD, Manual Checks & Real-Time Events', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('displays accurate summary counts including NOT CHECKED for projects without check history', async () => {
    renderDashboard({
      projects: [
        { _id: 'p1', name: 'Site Up', url: 'https://up.example.com', description: '' },
        { _id: 'p2', name: 'Site Down', url: 'https://down.example.com', description: '' },
        { _id: 'p3', name: 'Fresh Site', url: 'https://fresh.example.com', description: '' },
      ],
      snapshots: {
        p1: {
          latestCheck: {
            status: 'up',
            statusCode: 200,
            responseTimeMs: 42,
            isReachable: true,
            checkedAt: '2026-11-30T10:00:00.000Z',
          },
          openIncident: null,
        },
        p2: {
          latestCheck: {
            status: 'down',
            statusCode: 503,
            responseTimeMs: 110,
            isReachable: true,
            errorType: 'http_error',
            checkedAt: '2026-11-30T10:01:00.000Z',
          },
          openIncident: { id: 'inc-1', status: 'open', failureCount: 2 },
        },
        p3: { latestCheck: null, openIncident: null },
      },
    });

    expect(await screen.findByText('Site Up')).toBeInTheDocument();
    expect(screen.getByText('NOT CHECKED')).toBeInTheDocument();
    expect(screen.getByText('42 ms')).toBeInTheDocument();
    expect(screen.getByText('200')).toBeInTheDocument();
    expect(screen.getByText(/Server responded with HTTP 503 \(application marked DOWN\)/i)).toBeInTheDocument();

    const summary = screen.getByLabelText('Monitoring summary');
    expect(within(summary).getByText('Total Projects').nextSibling).toHaveTextContent('3');
    expect(within(summary).getByText('UP Websites').nextSibling).toHaveTextContent('1');
    expect(within(summary).getByText('DOWN Websites').nextSibling).toHaveTextContent('1');
    expect(within(summary).getByText('Not Checked').nextSibling).toHaveTextContent('1');
    expect(within(summary).getByText('Open Incidents').nextSibling).toHaveTextContent('1');
  });

  it('supports creating, editing, and deleting a project with confirmation', async () => {
    const user = userEvent.setup();

    projectService.createProject.mockResolvedValueOnce({
      _id: 'p-new',
      name: 'Musify',
      url: 'https://musifyq.netlify.app',
      description: 'Music app',
    });
    projectService.updateProject.mockResolvedValueOnce({
      _id: 'p-new',
      name: 'Musify V2',
      url: 'https://musifyq.netlify.app',
      description: 'Updated app',
    });
    projectService.deleteProject.mockResolvedValueOnce({ success: true });

    renderDashboard({ projects: [] });

    expect(await screen.findByText(/No monitored projects yet/i)).toBeInTheDocument();

    // Create project
    await user.click(screen.getByRole('button', { name: /Add your first project/i }));
    await user.type(screen.getByLabelText(/Project name/i), 'Musify');
    await user.type(screen.getByLabelText(/Website URL/i), 'https://musifyq.netlify.app');
    await user.type(screen.getByLabelText(/Description/i), 'Music app');
    await user.click(screen.getByRole('button', { name: /Create project/i }));

    expect(await screen.findByText('Musify')).toBeInTheDocument();
    expect(projectService.createProject).toHaveBeenCalledWith({
      name: 'Musify',
      url: 'https://musifyq.netlify.app',
      description: 'Music app',
    });

    // Edit project
    await user.click(screen.getByRole('button', { name: /^Edit$/i }));
    const nameInput = screen.getByLabelText(/Project name/i);
    await user.clear(nameInput);
    await user.type(nameInput, 'Musify V2');
    await user.click(screen.getByRole('button', { name: /Save changes/i }));

    expect(await screen.findByText('Musify V2')).toBeInTheDocument();
    expect(projectService.updateProject).toHaveBeenCalledWith('p-new', {
      name: 'Musify V2',
      url: 'https://musifyq.netlify.app',
      description: 'Music app',
    });

    // Delete project with confirmation
    await user.click(screen.getByRole('button', { name: /^Delete$/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Delete project/i }));

    await waitFor(() => {
      expect(screen.queryByText('Musify V2')).not.toBeInTheDocument();
    });
    expect(projectService.deleteProject).toHaveBeenCalledWith('p-new');
  });

  it('prevents duplicate manual Check Now requests and updates latest status', async () => {
    const user = userEvent.setup();
    let resolveCheck;
    projectService.triggerProjectCheck.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCheck = resolve;
        })
    );

    renderDashboard({
      projects: [{ _id: 'p1', name: 'API', url: 'https://api.example.com', description: '' }],
    });

    const checkBtn = await screen.findByRole('button', { name: /Check Now/i });
    await user.click(checkBtn);

    expect(screen.getByRole('button', { name: /Checking\.\.\./i })).toBeDisabled();
    // Second click while pending must not issue duplicate call
    await user.click(screen.getByRole('button', { name: /Checking\.\.\./i }));
    expect(projectService.triggerProjectCheck).toHaveBeenCalledTimes(1);

    resolveCheck({
      _id: 'chk-1',
      project: 'p1',
      status: 'down',
      statusCode: null,
      responseTimeMs: null,
      isReachable: false,
      errorType: 'dns_error',
      checkedAt: '2026-11-30T11:00:00.000Z',
    });

    expect(
      await screen.findByText('Server could not be reached (DNS resolution failed)')
    ).toBeInTheDocument();
  });

  it('updates UI live on Socket.IO events, deduplicates incident:opened, and recovers on reconnect', async () => {
    const { triggerSocketEvent, rerenderWithSocket } = renderDashboard({
      projects: [{ _id: 'p1', name: 'Live API', url: 'https://live.example.com', description: '' }],
      snapshots: { p1: { latestCheck: null, openIncident: null } },
    });

    expect(await screen.findByText('NOT CHECKED')).toBeInTheDocument();

    // 1. monitor:check-completed (down) updates badge and KPI immediately
    triggerSocketEvent('monitor:check-completed', {
      projectId: 'p1',
      status: 'down',
      statusCode: 500,
      responseTimeMs: 95,
      isReachable: true,
      errorType: 'http_error',
      checkedAt: '2026-11-30T12:00:00.000Z',
    });

    expect(await screen.findByText('DOWN')).toBeInTheDocument();
    expect(await screen.findByText('95 ms')).toBeInTheDocument();

    // 2. incident:opened updates Open Incidents count and guards against duplicate emissions
    projectService.fetchProjectOverviewSnapshot.mockResolvedValue({
      latestCheck: {
        project: 'p1',
        status: 'down',
        statusCode: 500,
        responseTimeMs: 95,
        isReachable: true,
        errorType: 'http_error',
        checkedAt: '2026-11-30T12:00:00.000Z',
      },
      openIncident: {
        id: 'inc-live-1',
        project: 'p1',
        startedAt: '2026-11-30T12:00:00.000Z',
        status: 'open',
        failureCount: 1,
        lastErrorType: 'http_error',
      },
      partialError: null,
    });
    triggerSocketEvent('incident:opened', {
      incidentId: 'inc-live-1',
      projectId: 'p1',
      startedAt: '2026-11-30T12:00:00.000Z',
      status: 'open',
      failureCount: 1,
      lastErrorType: 'http_error',
    });
    triggerSocketEvent('incident:opened', {
      incidentId: 'inc-live-1',
      projectId: 'p1',
      startedAt: '2026-11-30T12:00:00.000Z',
      status: 'open',
      failureCount: 1,
      lastErrorType: 'http_error',
    });

    const summary = screen.getByLabelText('Monitoring summary');
    await waitFor(() => {
      expect(within(summary).getByText('Open Incidents').nextSibling).toHaveTextContent('1');
    });

    // 3. incident:resolved clears open incident immediately
    projectService.fetchProjectOverviewSnapshot.mockResolvedValue({
      latestCheck: {
        project: 'p1',
        status: 'up',
        statusCode: 200,
        responseTimeMs: 40,
        isReachable: true,
        errorType: null,
        checkedAt: '2026-11-30T12:05:00.000Z',
      },
      openIncident: null,
      partialError: null,
    });
    triggerSocketEvent('incident:resolved', {
      incidentId: 'inc-live-1',
      projectId: 'p1',
      startedAt: '2026-11-30T12:00:00.000Z',
      resolvedAt: '2026-11-30T12:05:00.000Z',
      durationMs: 300000,
      status: 'resolved',
      failureCount: 1,
    });
    await waitFor(() => {
      expect(within(summary).getByText('Open Incidents').nextSibling).toHaveTextContent('0');
    });

    // 4. Socket reconnect triggers REST recovery refresh
    const callsBeforeReconnect = projectService.listProjects.mock.calls.length;
    rerenderWithSocket({ connectionStatus: 'connected', socketError: null, reconnectCount: 1 });
    await waitFor(() => {
      expect(projectService.listProjects.mock.calls.length).toBeGreaterThan(callsBeforeReconnect);
    });

    // 5. deployment:updated updates owned ProjectCard latest deployment badge only
    triggerSocketEvent('deployment:updated', {
      id: 'dep-99',
      projectId: 'p1',
      provider: 'generic',
      deploymentId: 'dep_live_99',
      environment: 'production',
      status: 'succeeded',
      eventReceivedAt: '2026-12-02T12:10:00.000Z',
    });
    expect(await screen.findByText('Latest deploy:')).toBeInTheDocument();
    expect(screen.getByText('SUCCEEDED')).toBeInTheDocument();
  });

  it('keeps dashboard functional if Socket.IO reports an error and displays REST errors safely', async () => {
    const { rerenderWithSocket } = renderDashboard({
      projects: [{ _id: 'p1', name: 'Resilient Site', url: 'https://ok.example.com', description: '' }],
      socketState: {
        connectionStatus: 'error',
        socketError: 'Real-time updates temporarily unavailable. REST data remains active.',
        reconnectCount: 0,
      },
    });

    expect(await screen.findByText('Resilient Site')).toBeInTheDocument();
    expect(screen.getByText(/Real-time updates temporarily unavailable/i)).toBeInTheDocument();

    // REST load error shows accessible Retry banner
    projectService.listProjects.mockRejectedValueOnce({
      response: { status: 500, data: { message: 'An unexpected error occurred.' } },
    });
    rerenderWithSocket({ connectionStatus: 'error', socketError: 'Unavailable', reconnectCount: 2 });
    expect(await screen.findByRole('alert')).toHaveTextContent('An unexpected error occurred.');
  });
});
