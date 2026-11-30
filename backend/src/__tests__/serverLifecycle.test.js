// src/__tests__/serverLifecycle.test.js
// Verifies server startup ordering (DB -> HTTP -> Socket.IO -> Scheduler),
// graceful idempotent shutdown on stop, and that importing app.js does NOT
// start MongoDB, Socket.IO, or background jobs.

describe('Server startup, shutdown, and app.js isolation', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
  });

  it('should keep app.js importable without starting MongoDB, Socket.IO, or monitoringScheduler', () => {
    jest.doMock('../services/monitoringScheduler', () => ({
      startMonitoringScheduler: jest.fn(),
      stopMonitoringScheduler: jest.fn(),
    }));
    jest.doMock('../config/socket', () => ({
      initializeSocketServer: jest.fn(),
      closeSocketServer: jest.fn(),
    }));

    const app = require('../app');
    const scheduler = require('../services/monitoringScheduler');
    const socketConfig = require('../config/socket');

    expect(typeof app).toBe('function');
    expect(scheduler.startMonitoringScheduler).not.toHaveBeenCalled();
    expect(socketConfig.initializeSocketServer).not.toHaveBeenCalled();
  });

  it('should start Socket.IO and scheduler after DB + HTTP, and shut down idempotently in order', async () => {
    const events = [];
    const mockHttpServer = {
      close: jest.fn((cb) => {
        events.push('http:close');
        cb();
      }),
      once: jest.fn(),
    };

    jest.doMock('../app', () => ({
      listen: jest.fn((_port, cb) => {
        events.push('http:listen');
        cb();
        return mockHttpServer;
      }),
    }));

    jest.doMock('../config/database', () => ({
      connectDatabase: jest.fn(async () => {
        events.push('db:connect');
      }),
      disconnectDatabase: jest.fn(async () => {
        events.push('db:disconnect');
      }),
    }));

    jest.doMock('../config/socket', () => ({
      initializeSocketServer: jest.fn((server) => {
        expect(server).toBe(mockHttpServer);
        events.push('socket:init');
      }),
      closeSocketServer: jest.fn(async () => {
        events.push('socket:close');
      }),
    }));

    jest.doMock('../services/monitoringScheduler', () => ({
      startMonitoringScheduler: jest.fn(() => {
        events.push('scheduler:start');
      }),
      stopMonitoringScheduler: jest.fn(async () => {
        events.push('scheduler:stop');
      }),
    }));

    const { startServer, shutdown } = require('../server');

    await startServer();
    expect(events).toEqual([
      'db:connect',
      'http:listen',
      'socket:init',
      'scheduler:start',
    ]);

    // Invoke shutdown concurrently to verify idempotency.
    const [exitCode1, exitCode2] = await Promise.all([
      shutdown('SIGTERM', { exitProcess: false }),
      shutdown('SIGINT', { exitProcess: false }),
    ]);

    expect(exitCode1).toBe(0);
    expect(exitCode2).toBe(0);
    expect(mockHttpServer.close).toHaveBeenCalledTimes(1);
    expect(events).toEqual([
      'db:connect',
      'http:listen',
      'socket:init',
      'scheduler:start',
      'scheduler:stop',
      'socket:close',
      'http:close',
      'db:disconnect',
    ]);
  });

  it('should wait for active monitoring cycles before disconnecting MongoDB', async () => {
    const events = [];
    let resolveSchedulerStop;
    const schedulerStopGate = new Promise((resolve) => {
      resolveSchedulerStop = resolve;
    });

    const mockHttpServer = {
      listening: false,
      close: jest.fn(),
      once: jest.fn(),
    };

    jest.doMock('../app', () => ({
      listen: jest.fn((_port, cb) => {
        cb();
        return mockHttpServer;
      }),
    }));

    const disconnectDatabase = jest.fn(async () => {
      events.push('db:disconnect');
    });
    jest.doMock('../config/database', () => ({
      connectDatabase: jest.fn(async () => {}),
      disconnectDatabase,
    }));

    jest.doMock('../config/socket', () => ({
      initializeSocketServer: jest.fn(),
      closeSocketServer: jest.fn(async () => {
        events.push('socket:close');
      }),
    }));

    jest.doMock('../services/monitoringScheduler', () => ({
      startMonitoringScheduler: jest.fn(),
      stopMonitoringScheduler: jest.fn(async () => {
        events.push('scheduler:stop:begin');
        await schedulerStopGate;
        events.push('scheduler:stop:done');
      }),
    }));

    const { startServer, shutdown } = require('../server');
    await startServer();

    const shutdownPromise = shutdown('SIGTERM', { exitProcess: false });
    await new Promise((resolve) => setTimeout(resolve, 15));

    // HTTP already closed listening=false -> skipped redundant close; DB must still be open!
    expect(mockHttpServer.close).not.toHaveBeenCalled();
    expect(disconnectDatabase).not.toHaveBeenCalled();
    expect(events).toEqual(['scheduler:stop:begin', 'socket:close']);

    resolveSchedulerStop();
    const exitCode = await shutdownPromise;

    expect(exitCode).toBe(0);
    expect(events).toEqual([
      'scheduler:stop:begin',
      'socket:close',
      'scheduler:stop:done',
      'db:disconnect',
    ]);
  });

  it('should not start HTTP server, Socket.IO, or scheduler if MongoDB connection fails', async () => {
    const listenMock = jest.fn();
    const initSocketMock = jest.fn();
    const startSchedulerMock = jest.fn();

    jest.doMock('../app', () => ({
      listen: listenMock,
    }));

    jest.doMock('../config/database', () => ({
      connectDatabase: jest.fn().mockRejectedValueOnce(new Error('Atlas unavailable')),
      disconnectDatabase: jest.fn(),
    }));

    jest.doMock('../config/socket', () => ({
      initializeSocketServer: initSocketMock,
      closeSocketServer: jest.fn(),
    }));

    jest.doMock('../services/monitoringScheduler', () => ({
      startMonitoringScheduler: startSchedulerMock,
      stopMonitoringScheduler: jest.fn(),
    }));

    const { startServer } = require('../server');

    await expect(startServer()).rejects.toThrow('Atlas unavailable');
    expect(listenMock).not.toHaveBeenCalled();
    expect(initSocketMock).not.toHaveBeenCalled();
    expect(startSchedulerMock).not.toHaveBeenCalled();
  });
});
