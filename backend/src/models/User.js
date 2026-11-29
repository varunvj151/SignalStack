// src/models/User.js
// Mongoose schema and model for SignalStack users.
//
// A Schema defines the shape, data types, defaults, and validation rules
// for documents in a MongoDB collection.
// A Model wraps the Schema and provides the interface to create, query,
// update, and delete documents in the 'users' collection.

const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
      minlength: [2, 'Name must be at least 2 characters long'],
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      lowercase: true,
      trim: true,
      unique: true,
    },
    passwordHash: {
      type: String,
      required: [true, 'Password hash is required'],
      // Exclude passwordHash from query results by default for security.
      // Queries that need it (like login) must opt in with .select('+passwordHash').
      select: false,
    },
  },
  {
    // Automatically adds and updates createdAt and updatedAt Date fields.
    timestamps: true,
  }
);

// Reuse existing compiled model if already registered (safe across test reloads).
const User = mongoose.models.User || mongoose.model('User', userSchema);

module.exports = User;
