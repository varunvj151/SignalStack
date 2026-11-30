// src/__tests__/monitorCheck.model.test.js
// Offline unit tests for the MonitorCheck Mongoose schema and model.

const mongoose = require('mongoose');
const MonitorCheck = require('../models/MonitorCheck');

describe('MonitorCheck Model Schema', () => {
  const validProjectId = new mongoose.Types.ObjectId('607f1f77bcf86cd799439099');

  const getValidationError = async (doc) => {
    try {
      await doc.validate();
      return null;
    } catch (error) {
      return error;
    }
  };

  it('should pass validation for a valid up check with defaults', async () => {
    const check = new MonitorCheck({
      project: validProjectId,
      status: 'up',
      statusCode: 200,
      responseTimeMs: 45,
      isReachable: true,
    });

    expect(await getValidationError(check)).toBeNull();
    expect(check.checkedAt).toBeInstanceOf(Date);
    expect(check.errorType).toBeNull();
  });

  it('should allow nullable statusCode, responseTimeMs, and bounded errorType for down checks', async () => {
    const check = new MonitorCheck({
      project: validProjectId,
      status: 'down',
      statusCode: null,
      responseTimeMs: null,
      isReachable: false,
      errorType: 'timeout',
    });

    expect(await getValidationError(check)).toBeNull();
  });

  it('should require project, status, and isReachable', async () => {
    const error = await getValidationError(new MonitorCheck({}));

    expect(error).not.toBeNull();
    expect(error.errors.project).toBeDefined();
    expect(error.errors.status).toBeDefined();
    expect(error.errors.isReachable).toBeDefined();
  });

  it('should restrict status to up or down', async () => {
    const error = await getValidationError(
      new MonitorCheck({
        project: validProjectId,
        status: 'degraded',
        isReachable: true,
      })
    );

    expect(error).not.toBeNull();
    expect(error.errors.status).toBeDefined();
  });

  it('should reject arbitrary raw network error strings in errorType', async () => {
    const error = await getValidationError(
      new MonitorCheck({
        project: validProjectId,
        status: 'down',
        isReachable: false,
        errorType: 'Error: connect ECONNREFUSED 10.0.0.12:8080',
      })
    );

    expect(error).not.toBeNull();
    expect(error.errors.errorType).toBeDefined();
  });

  it('should reject negative responseTimeMs and out-of-range statusCode', async () => {
    const negativeTimeErr = await getValidationError(
      new MonitorCheck({
        project: validProjectId,
        status: 'up',
        statusCode: 200,
        responseTimeMs: -1,
        isReachable: true,
      })
    );
    const badStatusErr = await getValidationError(
      new MonitorCheck({
        project: validProjectId,
        status: 'down',
        statusCode: 700,
        responseTimeMs: 10,
        isReachable: true,
      })
    );

    expect(negativeTimeErr.errors.responseTimeMs).toBeDefined();
    expect(badStatusErr.errors.statusCode).toBeDefined();
  });

  it('should define a compound index on { project: 1, checkedAt: -1 }', () => {
    const indexes = MonitorCheck.schema.indexes();
    const hasHistoryIndex = indexes.some(
      ([fields]) => fields.project === 1 && fields.checkedAt === -1
    );

    expect(hasHistoryIndex).toBe(true);
  });
});
