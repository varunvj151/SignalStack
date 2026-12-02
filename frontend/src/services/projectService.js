import { apiClient, extractApiErrorMessage } from './apiClient';

/**
 * Lists all projects owned by the authenticated user.
 * GET /api/projects -> { success: true, data: { projects } }
 */
export async function listProjects(client = apiClient) {
  const response = await client.get('/api/projects');
  return response.data?.data?.projects || [];
}

/**
 * Retrieves a single project by ID (must be owned by authenticated user).
 * GET /api/projects/:id -> { success: true, data: { project } }
 */
export async function getProjectById(projectId, client = apiClient) {
  const response = await client.get(`/api/projects/${projectId}`);
  return response.data?.data?.project || null;
}

/**
 * Creates a new monitored project (owner is derived server-side from JWT).
 * POST /api/projects -> { success: true, message, data: { project } }
 */
export async function createProject({ name, description, url }, client = apiClient) {
  const response = await client.post('/api/projects', {
    name: name.trim(),
    description: typeof description === 'string' ? description.trim() : '',
    url: url.trim(),
  });
  return response.data?.data?.project;
}

/**
 * Updates project name, description, and/or URL (never sends owner).
 * PUT /api/projects/:id -> { success: true, message, data: { project } }
 */
export async function updateProject(projectId, { name, description, url }, client = apiClient) {
  const payload = {};
  if (name !== undefined) payload.name = name.trim();
  if (description !== undefined) payload.description = description.trim();
  if (url !== undefined) payload.url = url.trim();

  const response = await client.put(`/api/projects/${projectId}`, payload);
  return response.data?.data?.project;
}

/**
 * Deletes a monitored project by ID.
 * DELETE /api/projects/:id -> { success: true, message }
 */
export async function deleteProject(projectId, client = apiClient) {
  const response = await client.delete(`/api/projects/${projectId}`);
  return response.data;
}

/**
 * Triggers a manual website health check.
 * POST /api/projects/:id/check -> { success: true, message, data: { check } }
 */
export async function triggerProjectCheck(projectId, client = apiClient) {
  const response = await client.post(`/api/projects/${projectId}/check`);
  return response.data?.data?.check || null;
}

/**
 * Retrieves paginated check history (newest first). On page 1, includes latestCheck.
 * GET /api/projects/:id/checks?page=1&limit=20
 */
export async function getProjectChecks(
  projectId,
  { page = 1, limit = 20 } = {},
  client = apiClient
) {
  const response = await client.get(`/api/projects/${projectId}/checks`, {
    params: { page, limit },
  });
  return response.data?.data || { checks: [], pagination: { page, limit, totalRecords: 0, totalPages: 0 }, latestCheck: null };
}

/**
 * Retrieves rolling monitoring statistics over '24h', '7d', or '30d'.
 * GET /api/projects/:id/stats?period=24h
 */
export async function getProjectStats(projectId, period = '24h', client = apiClient) {
  const response = await client.get(`/api/projects/${projectId}/stats`, {
    params: { period },
  });
  return response.data?.data || null;
}

/**
 * Retrieves paginated incidents (open and resolved, newest first).
 * GET /api/projects/:id/incidents?page=1&limit=20
 */
export async function getProjectIncidents(
  projectId,
  { page = 1, limit = 20 } = {},
  client = apiClient
) {
  const response = await client.get(`/api/projects/${projectId}/incidents`, {
    params: { page, limit },
  });
  return response.data?.data || { incidents: [], pagination: { page, limit, totalRecords: 0, totalPages: 0 } };
}

/**
 * Retrieves paginated deployment webhook events (newest first) with optional filtering.
 * GET /api/projects/:id/deployments?page=1&limit=10&status=...&environment=...
 */
export async function getProjectDeployments(
  projectId,
  { page = 1, limit = 10, status = '', environment = '' } = {},
  client = apiClient
) {
  const params = { page, limit };
  if (typeof status === 'string' && status.trim().length > 0) {
    params.status = status.trim();
  }
  if (typeof environment === 'string' && environment.trim().length > 0) {
    params.environment = environment.trim();
  }

  const response = await client.get(`/api/projects/${projectId}/deployments`, { params });
  return (
    response.data?.data || {
      deployments: [],
      pagination: { page, limit, totalRecords: 0, totalPages: 0 },
    }
  );
}

/**
 * Retrieves a single deployment event for a project.
 * GET /api/projects/:id/deployments/:deploymentId
 */
export async function getProjectDeploymentById(projectId, deploymentId, client = apiClient) {
  const response = await client.get(`/api/projects/${projectId}/deployments/${deploymentId}`);
  return response.data?.data?.deployment || null;
}

/**
 * Fetches initial monitoring snapshot (latest check + active incidents) for a
 * project on the dashboard overview while isolating partial API failures.
 */
export async function fetchProjectOverviewSnapshot(projectId, client = apiClient) {
  const [checksOutcome, incidentsOutcome, deploymentsOutcome] = await Promise.allSettled([
    getProjectChecks(projectId, { page: 1, limit: 1 }, client),
    getProjectIncidents(projectId, { page: 1, limit: 20 }, client),
    getProjectDeployments(projectId, { page: 1, limit: 1 }, client),
  ]);

  const partialErrors = [];
  let latestCheck = null;
  let openIncident = null;
  let latestDeployment = null;

  if (checksOutcome.status === 'fulfilled') {
    latestCheck = checksOutcome.value.latestCheck || checksOutcome.value.checks?.[0] || null;
  } else {
    partialErrors.push(extractApiErrorMessage(checksOutcome.reason, 'Failed to load latest check.'));
  }

  if (incidentsOutcome.status === 'fulfilled') {
    const incidents = incidentsOutcome.value.incidents || [];
    openIncident = incidents.find((item) => item.status === 'open') || null;
  } else {
    partialErrors.push(extractApiErrorMessage(incidentsOutcome.reason, 'Failed to load incident status.'));
  }

  if (deploymentsOutcome.status === 'fulfilled') {
    latestDeployment = deploymentsOutcome.value.deployments?.[0] || null;
  } else {
    partialErrors.push(
      extractApiErrorMessage(deploymentsOutcome.reason, 'Failed to load latest deployment.')
    );
  }

  return {
    latestCheck,
    openIncident,
    latestDeployment,
    partialError: partialErrors.length > 0 ? partialErrors.join(' ') : null,
  };
}
