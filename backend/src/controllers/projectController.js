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
const { isValidHttpUrl } = require('../utils/urlValidator');
const { SsrfBlockedError, checkWebsiteHealth } = require('../services/monitoringService');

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

    const savedCheck = await MonitorCheck.create({
      project: project._id,
      checkedAt: result.checkedAt,
      status: result.status,
      statusCode: result.statusCode,
      responseTimeMs: result.responseTimeMs,
      isReachable: result.isReachable,
      errorType: result.errorType,
    });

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

module.exports = {
  createProject,
  getProjects,
  getProjectById,
  updateProject,
  deleteProject,
  checkProjectHealth,
};
