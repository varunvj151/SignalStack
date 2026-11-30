// src/routes/projectRoutes.js
// Defines protected CRUD routes for monitored projects under /api/projects.
//
// Applying router.use(authMiddleware) ensures EVERY route in this router
// requires a valid JWT Bearer token before reaching any controller.

const express = require('express');
const authMiddleware = require('../middleware/authMiddleware');
const {
  createProject,
  getProjects,
  getProjectById,
  updateProject,
  deleteProject,
  checkProjectHealth,
  getProjectChecks,
  getProjectStats,
  getProjectIncidents,
} = require('../controllers/projectController');

const router = express.Router();

// Protect all project routes with JWT authentication.
router.use(authMiddleware);

router.post('/', createProject);
router.get('/', getProjects);
router.get('/:id', getProjectById);
router.put('/:id', updateProject);
router.delete('/:id', deleteProject);
router.post('/:id/check', checkProjectHealth);
router.get('/:id/checks', getProjectChecks);
router.get('/:id/stats', getProjectStats);
router.get('/:id/incidents', getProjectIncidents);

module.exports = router;
