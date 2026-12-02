const mongoose = require('mongoose');
const Deployment = require('../models/Deployment');

describe('Deployment Model Schema', () => {
  const validProjectId = new mongoose.Types.ObjectId('607f1f77bcf86cd799439099');
  const validOwnerId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439011');

  const getValidationError = async (doc) => {
    try {
      await doc.validate();
      return null;
    } catch (error) {
      return error;
    }
  };

  it('passes validation for a complete valid deployment event', async () => {
    const deployment = new Deployment({
      project: validProjectId,
      owner: validOwnerId,
      provider: 'generic',
      deploymentId: 'dep_2026_01',
      deploymentUrl: 'https://app.example.com',
      environment: 'production',
      status: 'succeeded',
      commitSha: 'a1b2c3d4e5f6',
      startedAt: new Date('2026-12-01T10:00:00.000Z'),
      completedAt: new Date('2026-12-01T10:02:00.000Z'),
      eventReceivedAt: new Date('2026-12-01T10:02:01.000Z'),
    });

    expect(await getValidationError(deployment)).toBeNull();
    expect(deployment.provider).toBe('generic');
    expect(deployment.environment).toBe('production');
  });

  it('requires project, owner, deploymentId, and status', async () => {
    const error = await getValidationError(new Deployment({}));

    expect(error).not.toBeNull();
    expect(error.errors.project).toBeDefined();
    expect(error.errors.owner).toBeDefined();
    expect(error.errors.deploymentId).toBeDefined();
    expect(error.errors.status).toBeDefined();
  });

  it('rejects unsupported providers, environments, statuses, unsafe URLs, and bad commitSha', async () => {
    const doc = new Deployment({
      project: validProjectId,
      owner: validOwnerId,
      provider: 'unknown-provider',
      deploymentId: 'dep_1',
      deploymentUrl: 'javascript:alert(1)',
      environment: 'qa-invalid',
      status: 'exploded',
      commitSha: 'not a valid sha!@#',
    });

    const error = await getValidationError(doc);
    expect(error).not.toBeNull();
    expect(error.errors.provider).toBeDefined();
    expect(error.errors.deploymentUrl).toBeDefined();
    expect(error.errors.environment).toBeDefined();
    expect(error.errors.status).toBeDefined();
    expect(error.errors.commitSha).toBeDefined();
  });

  it('defines a unique index on { project, provider, deploymentId } and ownership history index', () => {
    const indexes = Deployment.schema.indexes();
    const uniqueDeployIdx = indexes.find(
      ([fields, opts]) =>
        fields.project === 1 &&
        fields.provider === 1 &&
        fields.deploymentId === 1 &&
        opts &&
        opts.unique === true
    );
    const historyIdx = indexes.find(
      ([fields]) => fields.project === 1 && fields.owner === 1 && fields.eventReceivedAt === -1
    );

    expect(uniqueDeployIdx).toBeDefined();
    expect(historyIdx).toBeDefined();
  });
});
