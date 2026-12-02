// src/controllers/projectController.js
// Controllers for protected Project CRUD operations.
//
// Security rules enforced here:
//   - Owner identity is ALWAYS taken from req.user.id (set by authMiddleware),
//     never from req.body or req.query.
//   - Every single-item read, update, and delete filters by BOTH _id and owner.
//   - Missing projects and projects owned by another user both return HTTP 404,
//     avoiding leaking whether another user's resource ID exists.
//   - ObjectIds and request bodies are validated before touching MongoDB.

const mongoose = require('mongoose');
const Project = require('../models/Project');
const MonitorCheck = require('../models/MonitorCheck');
const Incident = require('../models/Incident');
const Deployment = require('../models/Deployment');
const {
  ALLOWED_ENVIRONMENTS,
  ALLOWED_STATUSES,
} = require('../config/deploymentConstants');
const { isValidHttpUrl } = require('../utils/urlValidator');
const { SsrfBlockedError, checkWebsiteHealth } = require('../services/monitoringService');
const { parseStatsPeriod, getProjectMonitoringStats } = require('../services/statsService');
const { safeProcessCheckForIncident } = require('../services/incidentService');
const { toSafeDeployment } = require('../services/deploymentService');
const realtimeService = require('../services/realtimeService');

// ─── Validation & Formatting Helpers ─────────────────────────────────────────

function isValidProjectId(id) {
  return typeof id === 'string' && /^[a-fA-F0-9]{24}$/.test(id) && mongoose.isValidObjectId(id);
}

function validateName(name) {
  if (typeof name !== 'string' || name.trim().length === 0) {
    return { error: 'Project name is required and must be a non-empty string.' };
  }

  const trimmed = name.trim();
  if (trimmed.length < 2) {
    return { error: 'Project name must be at least 2 characters long.' };
  }
  if (trimmed.length > 100) {
    return { error: 'Project name must not exceed 100 characters.' };
  }

  return { value: trimmed };
}

function validateDescription(description) {
  if (typeof description !== 'string') {
    return { error: 'Project description must be a string.' };
  }

  const trimmed = description.trim();
  if (trimmed.length > 500) {
    return { error: 'Project description must not exceed 500 characters.' };
  }

  return { value: trimmed };
}

function validateUrl(url) {
  if (typeof url !== 'string' || url.trim().length === 0) {
    return { error: 'Project URL is required and must be a non-empty string.' };
  }

  const trimmed = url.trim();
  if (trimmed.length > 2048) {
    return { error: 'Project URL must not exceed 2048 characters.' };
  }

  if (!isValidHttpUrl(trimmed)) {
    return { error: 'Project URL must be a valid HTTP or HTTPS URL.' };
  }

  return { value: trimmed };
}

function toSafeProject(project) {
  return {
    _id: project._id,
    name: project.name,
    description: project.description,
    url: project.url,
    owner: project.owner,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

function toSafeMonitorCheck(check) {
  return {
    _id: check._id,
    project: check.project,
    checkedAt: check.checkedAt,
    status: check.status,
    statusCode: check.statusCode,
    responseTimeMs: check.responseTimeMs,
    isReachable: check.isReachable,
    errorType: check.errorType,
  };
}

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function parsePositiveInteger(rawValue, fieldName) {
  if (typeof rawValue !== 'string' || !/^\d+$/.test(rawValue.trim())) {
    return { error: `Invalid ${fieldName}: must be a positive integer.` };
  }

  const parsed = Number(rawValue.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return { error: `Invalid ${fieldName}: must be at least 1.` };
  }

  return { value: parsed };
}

function parsePaginationParams(query = {}) {
  let page = DEFAULT_PAGE;
  if (query.page !== undefined) {
    const pageResult = parsePositiveInteger(query.page, 'page');
    if (pageResult.error) {
      return { error: pageResult.error };
    }
    page = pageResult.value;
  }

  let limit = DEFAULT_LIMIT;
  if (query.limit !== undefined) {
    const limitResult = parsePositiveInteger(query.limit, 'limit');
    if (limitResult.error) {
      return { error: limitResult.error };
    }
    if (limitResult.value > MAX_LIMIT) {
      return { error: `Invalid limit: must not exceed ${MAX_LIMIT}.` };
    }
    limit = limitResult.value;
  }

  return { page, limit };
}

function handleProjectError(res, action, error) {
  if (error.name === 'CastError') {
    return res.status(400).json({
      success: false,
      message: 'Invalid project ID.',
    });
  }

  if (error.name === 'ValidationError') {
    return res.status(400).json({
      success: false,
      message: 'Invalid project data.',
    });
  }

  console.error(`Project ${action} error:`, error.message);
  return res.status(500).json({
    success: false,
    message: 'An unexpected error occurred. Please try again later.',
  });
}

// ─── POST /api/projects ──────────────────────────────────────────────────────

/**
 * Creates a new project owned by the authenticated user.
 */
async function createProject(req, res) {
  const ownerId = req.user && req.user.id;
  if (!ownerId) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required.',
    });
  }

  // Whitelist only name, description, and url; ignore any client-supplied owner.
  const { name, description, url } = req.body || {};

  const nameResult = validateName(name);
  if (nameResult.error) {
    return res.status(400).json({
      success: false,
      message: nameResult.error,
    });
  }

  const urlResult = validateUrl(url);
  if (urlResult.error) {
    return res.status(400).json({
      success: false,
      message: urlResult.error,
    });
  }

  let normalizedDescription = '';
  if (description !== undefined) {
    const descriptionResult = validateDescription(description);
    if (descriptionResult.error) {
      return res.status(400).json({
        success: false,
        message: descriptionResult.error,
      });
    }
    normalizedDescription = descriptionResult.value;
  }

  try {
    const project = await Project.create({
      name: nameResult.value,
      description: normalizedDescription,
      url: urlResult.value,
      owner: ownerId,
    });

    return res.status(201).json({
      success: true,
      message: 'Project created successfully.',
      data: {
        project: toSafeProject(project),
      },
    });
  } catch (error) {
    return handleProjectError(res, 'create', error);
  }
}

// ─── GET /api/projects ───────────────────────────────────────────────────────

/**
 * Lists all projects owned by the authenticated user.
 */
async function getProjects(req, res) {
  const ownerId = req.user && req.user.id;
  if (!ownerId) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required.',
    });
  }

  try {
    const projects = await Project.find({ owner: ownerId });

    return res.status(200).json({
      success: true,
      data: {
        projects: projects.map(toSafeProject),
      },
    });
  } catch (error) {
    return handleProjectError(res, 'list', error);
  }
}

// ─── GET /api/projects/:id ───────────────────────────────────────────────────

/**
 * Retrieves a single project only if it exists AND belongs to req.user.id.
 */
async function getProjectById(req, res) {
  const ownerId = req.user && req.user.id;
  if (!ownerId) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required.',
    });
  }

  const { id } = req.params;
  if (!isValidProjectId(id)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid project ID.',
    });
  }

  try {
    const project = await Project.findOne({ _id: id, owner: ownerId });
    if (!project) {
      return res.status(404).json({
        success: false,
        message: 'Project not found.',
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        project: toSafeProject(project),
      },
    });
  } catch (error) {
    return handleProjectError(res, 'get', error);
  }
}

// ─── PUT /api/projects/:id ───────────────────────────────────────────────────

/**
 * Updates name, description, and/or url of a project owned by req.user.id.
 * Never allows updating owner, _id, or timestamps from req.body.
 */
async function updateProject(req, res) {
  const ownerId = req.user && req.user.id;
  if (!ownerId) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required.',
    });
  }

  const { id } = req.params;
  if (!isValidProjectId(id)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid project ID.',
    });
  }

  const { name, description, url } = req.body || {};
  if (name === undefined && description === undefined && url === undefined) {
    return res.status(400).json({
      success: false,
      message: 'Please provide at least name, description, or url to update.',
    });
  }

  const updates = {};

  if (name !== undefined) {
    const nameResult = validateName(name);
    if (nameResult.error) {
      return res.status(400).json({
        success: false,
        message: nameResult.error,
      });
    }
    updates.name = nameResult.value;
  }

  if (description !== undefined) {
    const descriptionResult = validateDescription(description);
    if (descriptionResult.error) {
      return res.status(400).json({
        success: false,
        message: descriptionResult.error,
      });
    }
    updates.description = descriptionResult.value;
  }

  if (url !== undefined) {
    const urlResult = validateUrl(url);
    if (urlResult.error) {
      return res.status(400).json({
        success: false,
        message: urlResult.error,
      });
    }
    updates.url = urlResult.value;
  }

  try {
    const updatedProject = await Project.findOneAndUpdate(
      { _id: id, owner: ownerId },
      { $set: updates },
      { returnDocument: 'after', runValidators: true }
    );

    if (!updatedProject) {
      return res.status(404).json({
        success: false,
        message: 'Project not found.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Project updated successfully.',
      data: {
        project: toSafeProject(updatedProject),
      },
    });
  } catch (error) {
    return handleProjectError(res, 'update', error);
  }
}

// ─── DELETE /api/projects/:id ────────────────────────────────────────────────

/**
 * Deletes a project only if it exists AND belongs to req.user.id.
 */
async function deleteProject(req, res) {
  const ownerId = req.user && req.user.id;
  if (!ownerId) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required.',
    });
  }

  const { id } = req.params;
  if (!isValidProjectId(id)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid project ID.',
    });
  }

  try {
    const deletedProject = await Project.findOneAndDelete({
      _id: id,
      owner: ownerId,
    });

    if (!deletedProject) {
      return res.status(404).json({
        success: false,
        message: 'Project not found.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Project deleted successfully.',
    });
  } catch (error) {
    return handleProjectError(res, 'delete', error);
  }
}

// ─── POST /api/projects/:id/check ────────────────────────────────────────────

/**
 * Triggers an on-demand health check for a project owned by req.user.id,
 * saves the resulting MonitorCheck in MongoDB, and returns it.
 */
async function checkProjectHealth(req, res) {
  const ownerId = req.user && req.user.id;
  if (!ownerId) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required.',
    });
  }

  const { id } = req.params;
  if (!isValidProjectId(id)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid project ID.',
    });
  }

  try {
    const project = await Project.findOne({ _id: id, owner: ownerId });
    if (!project) {
      return res.status(404).json({
        success: false,
        message: 'Project not found.',
      });
    }

    const result = await checkWebsiteHealth(project.url);

    const checkPayload = {
      project: project._id,
      checkedAt: result.checkedAt,
      status: result.status,
      statusCode: result.statusCode,
      responseTimeMs: result.responseTimeMs,
      isReachable: result.isReachable,
      errorType: result.errorType,
    };

    const savedCheck = await MonitorCheck.create(checkPayload);
    const persistedCheck =
      savedCheck && savedCheck.project && savedCheck.status
        ? savedCheck
        : checkPayload;

    const projectOwnerId = project.owner || ownerId;
    realtimeService.emitCheckCompleted(projectOwnerId, persistedCheck);

    // Never fail the manual health check response if incident tracking encounters a DB error.
    const incidentResult = await safeProcessCheckForIncident(persistedCheck);
    realtimeService.emitIncidentLifecycleEvent(projectOwnerId, incidentResult);

    return res.status(200).json({
      success: true,
      message: 'Health check completed.',
      data: {
        check: toSafeMonitorCheck(savedCheck),
      },
    });
  } catch (error) {
    if (error instanceof SsrfBlockedError) {
      return res.status(400).json({
        success: false,
        message: 'Target URL is not permitted for monitoring checks.',
      });
    }

    return handleProjectError(res, 'check', error);
  }
}

// ─── GET /api/projects/:id/checks ────────────────────────────────────────────

/**
 * Retrieves paginated monitoring history (newest first) for a project owned
 * by req.user.id. On page 1, includes latestCheck without an extra DB query.
 */
async function getProjectChecks(req, res) {
  const ownerId = req.user && req.user.id;
  if (!ownerId) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required.',
    });
  }

  const { id } = req.params;
  if (!isValidProjectId(id)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid project ID.',
    });
  }

  const paginationResult = parsePaginationParams(req.query);
  if (paginationResult.error) {
    return res.status(400).json({
      success: false,
      message: paginationResult.error,
    });
  }

  const { page, limit } = paginationResult;
  const skip = (page - 1) * limit;

  try {
    const project = await Project.findOne({ _id: id, owner: ownerId });
    if (!project) {
      return res.status(404).json({
        success: false,
        message: 'Project not found.',
      });
    }

    const filter = { project: project._id };

    const [checks, totalRecords] = await Promise.all([
      MonitorCheck.find(filter)
        .sort({ checkedAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit),
      MonitorCheck.countDocuments(filter),
    ]);

    const safeChecks = checks.map(toSafeMonitorCheck);
    const totalPages = totalRecords === 0 ? 0 : Math.ceil(totalRecords / limit);

    const responseData = {
      checks: safeChecks,
      pagination: {
        page,
        limit,
        totalRecords,
        totalPages,
      },
    };

    // On page 1, results are already sorted newest-first, so safeChecks[0]
    // provides latestCheck without executing a duplicate query.
    if (page === 1) {
      responseData.latestCheck = safeChecks[0] || null;
    }

    return res.status(200).json({
      success: true,
      data: responseData,
    });
  } catch (error) {
    return handleProjectError(res, 'checks history', error);
  }
}

// ─── GET /api/projects/:id/stats ─────────────────────────────────────────────

/**
 * Computes rolling uptime and average response time statistics for a project
 * owned by req.user.id over the requested period (24h, 7d, or 30d).
 */
async function getProjectStats(req, res) {
  const ownerId = req.user && req.user.id;
  if (!ownerId) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required.',
    });
  }

  const { id } = req.params;
  if (!isValidProjectId(id)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid project ID.',
    });
  }

  const periodResult = parseStatsPeriod(req.query && req.query.period);
  if (periodResult.error) {
    return res.status(400).json({
      success: false,
      message: periodResult.error,
    });
  }

  try {
    const project = await Project.findOne({ _id: id, owner: ownerId });
    if (!project) {
      return res.status(404).json({
        success: false,
        message: 'Project not found.',
      });
    }

    const stats = await getProjectMonitoringStats(project._id, periodResult.period);

    return res.status(200).json({
      success: true,
      data: stats,
    });
  } catch (error) {
    return handleProjectError(res, 'stats', error);
  }
}

// ─── GET /api/projects/:id/incidents ─────────────────────────────────────────

function toSafeIncident(incident) {
  return {
    id: incident._id,
    project: incident.project,
    status: incident.status,
    startedAt: incident.startedAt,
    resolvedAt: incident.resolvedAt ?? null,
    lastCheckedAt: incident.lastCheckedAt,
    failureCount: incident.failureCount,
    durationMs: incident.durationMs ?? null,
    lastErrorType: incident.lastErrorType ?? null,
  };
}

/**
 * Retrieves paginated incidents (open and resolved, newest first) for a
 * project owned by req.user.id.
 */
async function getProjectIncidents(req, res) {
  const ownerId = req.user && req.user.id;
  if (!ownerId) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required.',
    });
  }

  const { id } = req.params;
  if (!isValidProjectId(id)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid project ID.',
    });
  }

  const paginationResult = parsePaginationParams(req.query);
  if (paginationResult.error) {
    return res.status(400).json({
      success: false,
      message: paginationResult.error,
    });
  }

  const { page, limit } = paginationResult;
  const skip = (page - 1) * limit;

  try {
    const project = await Project.findOne({ _id: id, owner: ownerId });
    if (!project) {
      return res.status(404).json({
        success: false,
        message: 'Project not found.',
      });
    }

    const filter = { project: project._id };

    const [incidents, totalRecords] = await Promise.all([
      Incident.find(filter)
        .sort({ startedAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit),
      Incident.countDocuments(filter),
    ]);

    const safeIncidents = incidents.map(toSafeIncident);
    const totalPages = totalRecords === 0 ? 0 : Math.ceil(totalRecords / limit);

    return res.status(200).json({
      success: true,
      data: {
        incidents: safeIncidents,
        pagination: {
          page,
          limit,
          totalRecords,
          totalPages,
        },
      },
    });
  } catch (error) {
    return handleProjectError(res, 'incidents history', error);
  }
}

// ─── GET /api/projects/:id/deployments ───────────────────────────────────────

async function requireOwnedProject(req, res) {
  const ownerId = req.user && req.user.id;
  if (!ownerId) {
    res.status(401).json({
      success: false,
      message: 'Authentication required.',
    });
    return null;
  }

  const { id } = req.params;
  if (!isValidProjectId(id)) {
    res.status(400).json({
      success: false,
      message: 'Invalid project ID.',
    });
    return null;
  }

  const project = await Project.findOne({ _id: id, owner: ownerId });
  if (!project) {
    res.status(404).json({
      success: false,
      message: 'Project not found.',
    });
    return null;
  }

  return project;
}

function parseDeploymentFilters(query = {}) {
  const filter = {};

  if (query.status !== undefined && query.status !== '') {
    if (typeof query.status !== 'string' || !ALLOWED_STATUSES.includes(query.status.trim().toLowerCase())) {
      return {
        error: `Invalid status filter. Supported values: ${ALLOWED_STATUSES.join(', ')}.`,
      };
    }
    filter.status = query.status.trim().toLowerCase();
  }

  if (query.environment !== undefined && query.environment !== '') {
    if (
      typeof query.environment !== 'string' ||
      !ALLOWED_ENVIRONMENTS.includes(query.environment.trim().toLowerCase())
    ) {
      return {
        error: `Invalid environment filter. Supported values: ${ALLOWED_ENVIRONMENTS.join(', ')}.`,
      };
    }
    filter.environment = query.environment.trim().toLowerCase();
  }

  return { filter };
}

/**
 * Retrieves paginated deployment webhook events (newest first) for an owned project.
 * Supports optional status and environment query filters.
 */
async function getProjectDeployments(req, res) {
  const paginationResult = parsePaginationParams(req.query);
  if (paginationResult.error) {
    return res.status(400).json({
      success: false,
      message: paginationResult.error,
    });
  }

  const filterResult = parseDeploymentFilters(req.query);
  if (filterResult.error) {
    return res.status(400).json({
      success: false,
      message: filterResult.error,
    });
  }

  const { page, limit } = paginationResult;
  const skip = (page - 1) * limit;

  try {
    const project = await requireOwnedProject(req, res);
    if (!project) {
      return undefined;
    }

    const queryFilter = {
      project: project._id,
      owner: project.owner,
      ...filterResult.filter,
    };

    const [deployments, totalRecords] = await Promise.all([
      Deployment.find(queryFilter)
        .sort({ eventReceivedAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit),
      Deployment.countDocuments(queryFilter),
    ]);

    const safeDeployments = deployments.map(toSafeDeployment);
    const totalPages = totalRecords === 0 ? 0 : Math.ceil(totalRecords / limit);

    return res.status(200).json({
      success: true,
      data: {
        deployments: safeDeployments,
        pagination: {
          page,
          limit,
          totalRecords,
          totalPages,
        },
      },
    });
  } catch (error) {
    return handleProjectError(res, 'deployments history', error);
  }
}

/**
 * Retrieves a single deployment event (by MongoDB _id or provider deploymentId)
 * strictly within a project owned by req.user.id.
 */
async function getProjectDeploymentById(req, res) {
  const rawDeploymentId = req.params?.deploymentId;
  if (
    typeof rawDeploymentId !== 'string' ||
    rawDeploymentId.trim().length === 0 ||
    rawDeploymentId.trim().length > 128 ||
    !/^[a-zA-Z0-9._:-]+$/.test(rawDeploymentId.trim())
  ) {
    return res.status(400).json({
      success: false,
      message: 'Invalid deployment identifier.',
    });
  }

  const deploymentKey = rawDeploymentId.trim();

  try {
    const project = await requireOwnedProject(req, res);
    if (!project) {
      return undefined;
    }

    const lookupFilter = isValidProjectId(deploymentKey)
      ? { _id: deploymentKey, project: project._id, owner: project.owner }
      : { deploymentId: deploymentKey, project: project._id, owner: project.owner };

    const deployment = await Deployment.findOne(lookupFilter);
    if (!deployment) {
      return res.status(404).json({
        success: false,
        message: 'Deployment not found.',
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        deployment: toSafeDeployment(deployment),
      },
    });
  } catch (error) {
    return handleProjectError(res, 'deployment retrieval', error);
  }
}

module.exports = {
  createProject,
  getProjects,
  getProjectById,
  updateProject,
  deleteProject,
  checkProjectHealth,
  getProjectChecks,
  getProjectStats,
  getProjectIncidents,
  getProjectDeployments,
  getProjectDeploymentById,
};
