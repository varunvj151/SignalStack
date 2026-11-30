// src/__tests__/incident.model.test.js
// Offline unit tests for the Incident Mongoose schema, validations, and indexes.

const mongoose = require('mongoose');
const Incident = require('../models/Incident');

describe('Incident Model Schema', () => {
  const validProjectId = new mongoose.Types.ObjectId('607f1f77bcf86cd799439099');

  const getValidationError = async (doc) => {
    try {
      await doc.validate();
      return null;
    } catch (error) {
      return error;
    }
  };

  it('should pass validation for a valid open incident with expected defaults', async () => {
    const startedAt = new Date('2026-11-30T10:00:00.000Z');
    const incident = new Incident({
      project: validProjectId,
      startedAt,
      lastCheckedAt: startedAt,
      lastErrorType: 'http_error',
    });

    expect(await getValidationError(incident)).toBeNull();
    expect(incident.status).toBe('open');
    expect(incident.resolvedAt).toBeNull();
    expect(incident.failureCount).toBe(1);
    expect(incident.durationMs).toBeNull();
  });

  it('should pass validation for a valid resolved incident with durationMs', async () => {
    const startedAt = new Date('2026-11-30T10:00:00.000Z');
    const resolvedAt = new Date('2026-11-30T10:05:00.000Z');

    const incident = new Incident({
      project: validProjectId,
      status: 'resolved',
      startedAt,
      resolvedAt,
      lastCheckedAt: resolvedAt,
      failureCount: 3,
      durationMs: 300000,
      lastErrorType: 'timeout',
    });

    expect(await getValidationError(incident)).toBeNull();
  });

  it('should require project, startedAt, and lastCheckedAt', async () => {
    const error = await getValidationError(new Incident({}));

    expect(error).not.toBeNull();
    expect(error.errors.project).toBeDefined();
    expect(error.errors.startedAt).toBeDefined();
    expect(error.errors.lastCheckedAt).toBeDefined();
  });

  it('should restrict status to open or resolved', async () => {
    const now = new Date();
    const error = await getValidationError(
      new Incident({
        project: validProjectId,
        status: 'acknowledged',
        startedAt: now,
        lastCheckedAt: now,
      })
    );

    expect(error).not.toBeNull();
    expect(error.errors.status).toBeDefined();
  });

  it('should reject failureCount below 1 and negative durationMs', async () => {
    const now = new Date();

    const badCountErr = await getValidationError(
      new Incident({
        project: validProjectId,
        startedAt: now,
        lastCheckedAt: now,
        failureCount: 0,
      })
    );

    const negativeDurationErr = await getValidationError(
      new Incident({
        project: validProjectId,
        status: 'resolved',
        startedAt: now,
        resolvedAt: now,
        lastCheckedAt: now,
        durationMs: -10,
      })
    );

    expect(badCountErr).not.toBeNull();
    expect(badCountErr.errors.failureCount).toBeDefined();
    expect(negativeDurationErr).not.toBeNull();
    expect(negativeDurationErr.errors.durationMs).toBeDefined();
  });

  it('should reject arbitrary error strings in lastErrorType', async () => {
    const now = new Date();
    const error = await getValidationError(
      new Incident({
        project: validProjectId,
        startedAt: now,
        lastCheckedAt: now,
        lastErrorType: 'Error: ECONNREFUSED internal-host:27017',
      })
    );

    expect(error).not.toBeNull();
    expect(error.errors.lastErrorType).toBeDefined();
  });

  it('should define a partial unique index for open incidents and history sort index', () => {
    const indexes = Incident.schema.indexes();

    const openUniqueIndex = indexes.find(
      ([fields, options]) =>
        fields.project === 1 &&
        options.unique === true &&
        options.partialFilterExpression &&
        options.partialFilterExpression.status === 'open'
    );

    const historyIndex = indexes.find(
      ([fields]) => fields.project === 1 && fields.startedAt === -1
    );

    expect(openUniqueIndex).toBeDefined();
    expect(historyIndex).toBeDefined();
  });
});
