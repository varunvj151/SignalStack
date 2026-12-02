// src/__tests__/realtimeService.test.js
// Offline unit tests for realtimeService room routing, payload sanitization, and fault isolation.

const mongoose = require('mongoose');
const realtimeService = require('../services/realtimeService');

describe('realtimeService', () => {
  afterEach(() => {
    realtimeService.clearSocketServer();
    jest.restoreAllMocks();
  });

  it('should safely return false when Socket.IO is unavailable', () => {
    realtimeService.clearSocketServer();

    const emittedCheck = realtimeService.emitCheckCompleted('user-1', {
      project: 'proj-1',
      status: 'up',
      statusCode: 200,
      responseTimeMs: 42,
      isReachable: true,
      errorType: null,
      checkedAt: new Date('2026-11-30T12:00:00.000Z'),
    });

    const emittedIncident = realtimeService.emitIncidentLifecycleEvent('user-1', {
      action: 'created',
      incident: {
        _id: 'inc-1',
        project: 'proj-1',
        startedAt: new Date('2026-11-30T12:00:00.000Z'),
        status: 'open',
        failureCount: 1,
        lastErrorType: 'http_error',
      },
    });

    expect(emittedCheck).toBe(false);
    expect(emittedIncident).toBe(false);
  });

  it('should emit monitor:check-completed to the owner private room with strictly whitelisted fields', () => {
    const emitMock = jest.fn();
    const toMock = jest.fn(() => ({ emit: emitMock }));
    const globalEmitMock = jest.fn();

    realtimeService.setSocketServer({ to: toMock, emit: globalEmitMock });

    const ownerObjectId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439011');
    const projectObjectId = new mongoose.Types.ObjectId('607f1f77bcf86cd799439099');
    const checkedAt = new Date('2026-11-30T12:00:00.000Z');

    const ok = realtimeService.emitCheckCompleted(ownerObjectId, {
      _id: 'chk-1',
      project: projectObjectId,
      status: 'down',
      statusCode: 502,
      responseTimeMs: 185,
      isReachable: true,
      errorType: 'http_error',
      checkedAt,
      // Sensitive fields that MUST be stripped:
      passwordHash: '$2b$10$secret',
      token: 'jwt-secret-token',
      rawError: 'ECONNREFUSED 10.0.0.4:443',
      stack: 'Error: secret stack',
      __v: 0,
    });

    expect(ok).toBe(true);
    expect(globalEmitMock).not.toHaveBeenCalled();
    expect(toMock).toHaveBeenCalledWith('user:507f1f77bcf86cd799439011');
    expect(emitMock).toHaveBeenCalledWith('monitor:check-completed', {
      projectId: '607f1f77bcf86cd799439099',
      status: 'down',
      statusCode: 502,
      responseTimeMs: 185,
      isReachable: true,
      errorType: 'http_error',
      checkedAt: '2026-11-30T12:00:00.000Z',
    });

    const emittedPayload = emitMock.mock.calls[0][1];
    expect(Object.keys(emittedPayload)).toEqual([
      'projectId',
      'status',
      'statusCode',
      'responseTimeMs',
      'isReachable',
      'errorType',
      'checkedAt',
    ]);
  });

  it('should emit incident:opened for created, incident:resolved for resolved, and nothing for repeated updates', () => {
    const emitMock = jest.fn();
    const toMock = jest.fn(() => ({ emit: emitMock }));

    realtimeService.setSocketServer({ to: toMock });

    const startedAt = new Date('2026-11-30T12:00:00.000Z');
    const resolvedAt = new Date('2026-11-30T12:06:00.000Z');

    // 1. Newly created incident -> emits incident:opened
    const openedResult = realtimeService.emitIncidentLifecycleEvent('user-123', {
      action: 'created',
      incident: {
        _id: 'inc-1',
        project: 'proj-1',
        startedAt,
        status: 'open',
        failureCount: 1,
        lastErrorType: 'timeout',
        internalNote: 'sensitive db trace',
      },
    });

    expect(openedResult).toBe(true);
    expect(toMock).toHaveBeenCalledWith('user:user-123');
    expect(emitMock).toHaveBeenCalledWith('incident:opened', {
      incidentId: 'inc-1',
      projectId: 'proj-1',
      startedAt: '2026-11-30T12:00:00.000Z',
      status: 'open',
      failureCount: 1,
      lastErrorType: 'timeout',
    });

    emitMock.mockClear();

    // 2. Repeated failure updating existing incident -> must NOT emit incident:opened again
    const repeatedResult = realtimeService.emitIncidentLifecycleEvent('user-123', {
      action: 'updated',
      incident: {
        _id: 'inc-1',
        project: 'proj-1',
        startedAt,
        status: 'open',
        failureCount: 2,
        lastErrorType: 'timeout',
      },
    });

    expect(repeatedResult).toBe(false);
    expect(emitMock).not.toHaveBeenCalled();

    // 3. Recovery -> emits incident:resolved
    const resolvedResult = realtimeService.emitIncidentLifecycleEvent('user-123', {
      action: 'resolved',
      incident: {
        _id: 'inc-1',
        project: 'proj-1',
        startedAt,
        resolvedAt,
        durationMs: 360000,
        status: 'resolved',
        failureCount: 2,
        lastErrorType: 'timeout',
      },
    });

    expect(resolvedResult).toBe(true);
    expect(emitMock).toHaveBeenCalledWith('incident:resolved', {
      incidentId: 'inc-1',
      projectId: 'proj-1',
      startedAt: '2026-11-30T12:00:00.000Z',
      resolvedAt: '2026-11-30T12:06:00.000Z',
      durationMs: 360000,
      status: 'resolved',
      failureCount: 2,
    });
  });

  it('should catch Socket.IO emit errors safely and never broadcast on missing ownerId', () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const toMock = jest.fn(() => {
      throw new Error('Socket adapter exploded');
    });

    realtimeService.setSocketServer({ to: toMock });

    const invalidOwnerOk = realtimeService.emitCheckCompleted(null, {
      project: 'proj-1',
      status: 'up',
      isReachable: true,
      checkedAt: new Date(),
    });
    expect(invalidOwnerOk).toBe(false);
    expect(toMock).not.toHaveBeenCalled();

    const failingEmitOk = realtimeService.emitCheckCompleted('user-1', {
      project: 'proj-1',
      status: 'up',
      isReachable: true,
      checkedAt: new Date(),
    });
    expect(failingEmitOk).toBe(false);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it('should emit deployment:updated strictly to the owner room and strip secrets/raw payloads', () => {
    const emitMock = jest.fn();
    const toMock = jest.fn(() => ({ emit: emitMock }));

    realtimeService.setSocketServer({ to: toMock });

    const ok = realtimeService.emitDeploymentUpdated('user-1', {
      _id: 'dep-rec-1',
      project: 'proj-1',
      provider: 'generic',
      deploymentId: 'dep_999',
      environment: 'production',
      status: 'failed',
      deploymentUrl: 'https://fail.example.com',
      commitSha: '12345678',
      startedAt: new Date('2026-12-02T10:00:00.000Z'),
      completedAt: new Date('2026-12-02T10:01:00.000Z'),
      failureMessage: 'Health check failed after deploy',
      eventReceivedAt: new Date('2026-12-02T10:01:02.000Z'),
      webhookSecret: 'should-not-leak',
      rawPayload: { secret: 'nope' },
    });

    expect(ok).toBe(true);
    expect(toMock).toHaveBeenCalledWith('user:user-1');
    expect(emitMock).toHaveBeenCalledWith('deployment:updated', {
      id: 'dep-rec-1',
      projectId: 'proj-1',
      provider: 'generic',
      deploymentId: 'dep_999',
      environment: 'production',
      status: 'failed',
      deploymentUrl: 'https://fail.example.com',
      commitSha: '12345678',
      startedAt: '2026-12-02T10:00:00.000Z',
      completedAt: '2026-12-02T10:01:00.000Z',
      failureMessage: 'Health check failed after deploy',
      eventReceivedAt: '2026-12-02T10:01:02.000Z',
    });
  });
});
