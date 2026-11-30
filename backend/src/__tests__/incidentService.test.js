// src/__tests__/incidentService.test.js
// Offline unit tests for incident detection, updating, race handling, and recovery.

const {
  processCheckForIncident,
  safeProcessCheckForIncident,
} = require('../services/incidentService');

function createInMemoryIncidentModel() {
  const docs = [];

  const matchesFilter = (doc, filter) =>
    Object.entries(filter).every(([key, value]) => doc[key] === value);

  return {
    docs,
    findOne: jest.fn(async (filter) => {
      const found = docs.find((doc) => matchesFilter(doc, filter));
      return found ? { ...found } : null;
    }),
    findOneAndUpdate: jest.fn(async (filter, update) => {
      const target = docs.find((doc) => matchesFilter(doc, filter));
      if (!target) {
        return null;
      }

      if (update.$inc && typeof update.$inc.failureCount === 'number') {
        target.failureCount += update.$inc.failureCount;
      }
      if (update.$set) {
        Object.assign(target, update.$set);
      }
      return { ...target };
    }),
    create: jest.fn(async (payload) => {
      const hasOpenDuplicate =
        payload.status === 'open' &&
        docs.some((doc) => doc.project === payload.project && doc.status === 'open');

      if (hasOpenDuplicate) {
        const dupError = new Error('E11000 duplicate key error');
        dupError.code = 11000;
        throw dupError;
      }

      const created = {
        _id: `inc-${docs.length + 1}`,
        ...payload,
      };
      docs.push(created);
      return { ...created };
    }),
  };
}

describe('incidentService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should create an open incident on the first down check', async () => {
    const IncidentModel = createInMemoryIncidentModel();
    const checkedAt = new Date('2026-11-30T09:00:00.000Z');

    const result = await processCheckForIncident(
      {
        project: 'proj-1',
        status: 'down',
        checkedAt,
        errorType: 'http_error',
      },
      { IncidentModel }
    );

    expect(result.action).toBe('created');
    expect(result.incident).toMatchObject({
      project: 'proj-1',
      status: 'open',
      startedAt: checkedAt,
      resolvedAt: null,
      lastCheckedAt: checkedAt,
      failureCount: 1,
      durationMs: null,
      lastErrorType: 'http_error',
    });
    expect(IncidentModel.docs).toHaveLength(1);
  });

  it('should update an existing open incident on consecutive down checks without duplicating it', async () => {
    const IncidentModel = createInMemoryIncidentModel();
    const t0 = new Date('2026-11-30T09:00:00.000Z');
    const t1 = new Date('2026-11-30T09:05:00.000Z');
    const t2 = new Date('2026-11-30T09:10:00.000Z');

    await processCheckForIncident(
      { project: 'proj-1', status: 'down', checkedAt: t0, errorType: 'http_error' },
      { IncidentModel }
    );
    const second = await processCheckForIncident(
      { project: 'proj-1', status: 'down', checkedAt: t1, errorType: 'timeout' },
      { IncidentModel }
    );
    const third = await processCheckForIncident(
      { project: 'proj-1', status: 'down', checkedAt: t2, errorType: 'dns_error' },
      { IncidentModel }
    );

    expect(second.action).toBe('updated');
    expect(third.action).toBe('updated');
    expect(IncidentModel.docs).toHaveLength(1);
    expect(IncidentModel.docs[0]).toMatchObject({
      project: 'proj-1',
      status: 'open',
      startedAt: t0,
      lastCheckedAt: t2,
      failureCount: 3,
      resolvedAt: null,
      durationMs: null,
      lastErrorType: 'dns_error',
    });
  });

  it('should resolve an open incident and calculate durationMs on an up check', async () => {
    const IncidentModel = createInMemoryIncidentModel();
    const startedAt = new Date('2026-11-30T09:00:00.000Z');
    const resolvedAt = new Date('2026-11-30T09:15:30.000Z');

    await processCheckForIncident(
      { project: 'proj-1', status: 'down', checkedAt: startedAt, errorType: 'connection_error' },
      { IncidentModel }
    );

    const recovery = await processCheckForIncident(
      { project: 'proj-1', status: 'up', checkedAt: resolvedAt, errorType: null },
      { IncidentModel }
    );

    expect(recovery.action).toBe('resolved');
    expect(recovery.incident).toMatchObject({
      project: 'proj-1',
      status: 'resolved',
      startedAt,
      resolvedAt,
      lastCheckedAt: resolvedAt,
      failureCount: 1,
      durationMs: 930000,
    });
  });

  it('should do nothing on an up check when no open incident exists', async () => {
    const IncidentModel = createInMemoryIncidentModel();

    const result = await processCheckForIncident(
      {
        project: 'proj-1',
        status: 'up',
        checkedAt: new Date('2026-11-30T09:00:00.000Z'),
        errorType: null,
      },
      { IncidentModel }
    );

    expect(result).toEqual({ action: 'noop', incident: null });
    expect(IncidentModel.create).not.toHaveBeenCalled();
    expect(IncidentModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('should allow creating a fresh open incident after a previous one was resolved', async () => {
    const IncidentModel = createInMemoryIncidentModel();
    const t0 = new Date('2026-11-30T08:00:00.000Z');
    const t1 = new Date('2026-11-30T08:05:00.000Z');
    const t2 = new Date('2026-11-30T10:00:00.000Z');

    await processCheckForIncident(
      { project: 'proj-1', status: 'down', checkedAt: t0, errorType: 'timeout' },
      { IncidentModel }
    );
    await processCheckForIncident(
      { project: 'proj-1', status: 'up', checkedAt: t1, errorType: null },
      { IncidentModel }
    );
    const reopened = await processCheckForIncident(
      { project: 'proj-1', status: 'down', checkedAt: t2, errorType: 'http_error' },
      { IncidentModel }
    );

    expect(reopened.action).toBe('created');
    expect(IncidentModel.docs).toHaveLength(2);
    expect(IncidentModel.docs[0].status).toBe('resolved');
    expect(IncidentModel.docs[1]).toMatchObject({
      status: 'open',
      startedAt: t2,
      failureCount: 1,
      lastErrorType: 'http_error',
    });
  });

  it('should handle concurrent duplicate-key (11000) races by retrying the open incident update', async () => {
    const t0 = new Date('2026-11-30T09:00:00.000Z');
    const t1 = new Date('2026-11-30T09:00:02.000Z');
    const mergedIncident = {
      _id: 'inc-winner',
      project: 'proj-race',
      status: 'open',
      startedAt: t0,
      lastCheckedAt: t1,
      failureCount: 2,
      lastErrorType: 'timeout',
    };

    const dupError = new Error('E11000 duplicate key error collection');
    dupError.code = 11000;

    const IncidentModel = {
      // First update misses before winner inserts; retry update finds winner's open doc.
      findOneAndUpdate: jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(mergedIncident),
      create: jest.fn().mockRejectedValueOnce(dupError),
    };

    const result = await processCheckForIncident(
      { project: 'proj-race', status: 'down', checkedAt: t1, errorType: 'timeout' },
      { IncidentModel }
    );

    expect(IncidentModel.create).toHaveBeenCalledTimes(1);
    expect(IncidentModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(result).toEqual({
      action: 'updated',
      incident: mergedIncident,
    });
  });

  it('should clamp durationMs to 0 if recovery timestamp precedes startedAt', async () => {
    const IncidentModel = createInMemoryIncidentModel();
    const startedAt = new Date('2026-11-30T09:05:00.000Z');
    const skewedUpAt = new Date('2026-11-30T09:04:50.000Z');

    await processCheckForIncident(
      { project: 'proj-1', status: 'down', checkedAt: startedAt, errorType: 'http_error' },
      { IncidentModel }
    );

    const resolved = await processCheckForIncident(
      { project: 'proj-1', status: 'up', checkedAt: skewedUpAt, errorType: null },
      { IncidentModel }
    );

    expect(resolved.incident.durationMs).toBe(0);
  });

  it('should isolate DB errors in safeProcessCheckForIncident without throwing', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const failingIncidentModel = {
      findOneAndUpdate: jest.fn().mockRejectedValueOnce(new Error('MongoNetworkError')),
    };

    const result = await safeProcessCheckForIncident(
      {
        project: 'proj-1',
        status: 'down',
        checkedAt: new Date('2026-11-30T09:00:00.000Z'),
        errorType: 'http_error',
      },
      { IncidentModel: failingIncidentModel }
    );

    expect(result).toEqual({ action: 'error', incident: null });
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});
