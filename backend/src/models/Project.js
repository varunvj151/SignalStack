// src/models/Project.js
// Mongoose schema and model for SignalStack monitored projects.
//
// Each project belongs to a single User (via the `owner` ObjectId reference).
// Project names are intentionally NOT globally unique so different users
// (or even the same user) can organize projects with any name.

const mongoose = require('mongoose');
const { isValidHttpUrl } = require('../utils/urlValidator');

const projectSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Project name is required'],
      trim: true,
      minlength: [2, 'Project name must be at least 2 characters long'],
      maxlength: [100, 'Project name must not exceed 100 characters'],
    },
    description: {
      type: String,
      trim: true,
      maxlength: [500, 'Project description must not exceed 500 characters'],
      default: '',
    },
    url: {
      type: String,
      required: [true, 'Project URL is required'],
      trim: true,
      maxlength: [2048, 'Project URL must not exceed 2048 characters'],
      validate: {
        validator: isValidHttpUrl,
        message: 'Project URL must be a valid HTTP or HTTPS URL',
      },
    },
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Project owner is required'],
      index: true,
    },
  },
  {
    // Automatically maintains createdAt and updatedAt Date fields.
    timestamps: true,
  }
);

const Project = mongoose.models.Project || mongoose.model('Project', projectSchema);

module.exports = Project;
