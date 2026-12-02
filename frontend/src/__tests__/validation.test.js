import { describe, expect, it } from 'vitest';
import {
  validateLoginForm,
  validateProjectForm,
  validateRegisterForm,
} from '../utils/validation';

describe('form validation utilities', () => {
  it('validates registration fields matching backend constraints', () => {
    const valid = validateRegisterForm({
      name: 'Jane Doe',
      email: 'jane@example.com',
      password: 'Password123!',
    });
    expect(valid.isValid).toBe(true);

    const bad = validateRegisterForm({
      name: ' A ',
      email: 'invalid-email',
      password: 'short',
    });
    expect(bad.isValid).toBe(false);
    expect(bad.errors.name).toMatch(/at least 2 characters/i);
    expect(bad.errors.email).toMatch(/valid email/i);
    expect(bad.errors.password).toMatch(/at least 8 characters/i);
  });

  it('enforces the 72-byte UTF-8 bcrypt password limit during registration', () => {
    // 36 * 2 bytes = 72 bytes (allowed)
    const exactLimit = validateRegisterForm({
      name: 'Jane Doe',
      email: 'jane@example.com',
      password: 'é'.repeat(36),
    });
    expect(exactLimit.isValid).toBe(true);

    // 37 * 2 bytes = 74 bytes (rejected)
    const overLimit = validateRegisterForm({
      name: 'Jane Doe',
      email: 'jane@example.com',
      password: 'é'.repeat(37),
    });
    expect(overLimit.isValid).toBe(false);
    expect(overLimit.errors.password).toMatch(/72 bytes/i);
  });

  it('validates login fields cleanly', () => {
    expect(
      validateLoginForm({ email: 'user@example.com', password: 'secret' }).isValid
    ).toBe(true);

    const invalid = validateLoginForm({ email: '', password: '   ' });
    expect(invalid.isValid).toBe(false);
    expect(invalid.errors.email).toBe('Email is required.');
    expect(invalid.errors.password).toBe('Password is required.');
  });

  it('validates project forms and rejects non-HTTP/HTTPS URLs', () => {
    const valid = validateProjectForm({
      name: 'Musify API',
      url: 'https://musifyq.netlify.app',
      description: 'Primary endpoint',
    });
    expect(valid.isValid).toBe(true);

    const bad = validateProjectForm({
      name: 'A',
      url: 'ftp://example.com',
      description: 'x'.repeat(501),
    });
    expect(bad.isValid).toBe(false);
    expect(bad.errors.name).toMatch(/at least 2 characters/i);
    expect(bad.errors.url).toMatch(/valid http:\/\/ or https:\/\/ URL/i);
    expect(bad.errors.description).toMatch(/500 characters/i);
  });
});
