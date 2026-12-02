const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_BCRYPT_BYTES = 72;

export function getUtf8ByteLength(value) {
  if (typeof value !== 'string') {
    return 0;
  }
  return new TextEncoder().encode(value).length;
}

export function validateName(name) {
  if (typeof name !== 'string' || name.trim().length === 0) {
    return 'Name is required.';
  }
  if (name.trim().length < 2) {
    return 'Name must be at least 2 characters long.';
  }
  return null;
}

export function validateEmail(email) {
  if (typeof email !== 'string' || email.trim().length === 0) {
    return 'Email is required.';
  }
  if (!EMAIL_REGEX.test(email.trim())) {
    return 'Please enter a valid email address.';
  }
  return null;
}

export function validateRegisterPassword(password) {
  if (typeof password !== 'string' || password.trim().length === 0) {
    return 'Password is required.';
  }
  if (password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (getUtf8ByteLength(password) > MAX_BCRYPT_BYTES) {
    return 'Password must not exceed 72 bytes.';
  }
  return null;
}

export function validateLoginPassword(password) {
  if (typeof password !== 'string' || password.trim().length === 0) {
    return 'Password is required.';
  }
  return null;
}

export function validateRegisterForm({ name, email, password }) {
  const errors = {
    name: validateName(name),
    email: validateEmail(email),
    password: validateRegisterPassword(password),
  };

  return {
    isValid: !errors.name && !errors.email && !errors.password,
    errors,
  };
}

export function validateLoginForm({ email, password }) {
  const errors = {
    email: validateEmail(email),
    password: validateLoginPassword(password),
  };

  return {
    isValid: !errors.email && !errors.password,
    errors,
  };
}

export function isValidHttpUrl(value) {
  if (typeof value !== 'string') {
    return false;
  }

  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed) || trimmed.length > 2048) {
    return false;
  }

  try {
    const parsed = new URL(trimmed);
    const isHttpProtocol = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    const hasValidHostname =
      Boolean(parsed.hostname) && parsed.hostname !== '.' && parsed.hostname !== '..';
    return isHttpProtocol && hasValidHostname;
  } catch {
    return false;
  }
}

export function validateProjectName(name) {
  if (typeof name !== 'string' || name.trim().length === 0) {
    return 'Project name is required.';
  }
  const trimmed = name.trim();
  if (trimmed.length < 2) {
    return 'Project name must be at least 2 characters long.';
  }
  if (trimmed.length > 100) {
    return 'Project name must not exceed 100 characters.';
  }
  return null;
}

export function validateProjectDescription(description) {
  if (description === undefined || description === null || description === '') {
    return null;
  }
  if (typeof description !== 'string') {
    return 'Project description must be text.';
  }
  if (description.trim().length > 500) {
    return 'Project description must not exceed 500 characters.';
  }
  return null;
}

export function validateProjectUrl(url) {
  if (typeof url !== 'string' || url.trim().length === 0) {
    return 'Project URL is required.';
  }
  const trimmed = url.trim();
  if (trimmed.length > 2048) {
    return 'Project URL must not exceed 2048 characters.';
  }
  if (!isValidHttpUrl(trimmed)) {
    return 'Please enter a valid http:// or https:// URL.';
  }
  return null;
}

export function validateProjectForm({ name, description, url }) {
  const errors = {
    name: validateProjectName(name),
    description: validateProjectDescription(description),
    url: validateProjectUrl(url),
  };

  return {
    isValid: !errors.name && !errors.description && !errors.url,
    errors,
  };
}
