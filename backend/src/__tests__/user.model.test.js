// user.model.test.js
// Unit tests for the User Mongoose schema and model.
//
// Important: These tests run completely offline without connecting to MongoDB Atlas.
// Mongoose's validate() checks all schema validation rules and setters
// (trim, lowercase, required, minlength) in memory.

const User = require('../models/User');

describe('User Model Schema', () => {
  // Helper to construct a valid user document for tests.
  const createValidUserData = () => ({
    name: 'Alice',
    email: 'alice@example.com',
    passwordHash: 'hashed_password_placeholder',
  });

  // Helper to capture Mongoose's ValidationError cleanly without connecting to MongoDB.
  const getValidationError = async (user) => {
    try {
      await user.validate();
      return null;
    } catch (error) {
      return error;
    }
  };

  describe('Valid document', () => {
    it('should pass validation with valid name, email, and passwordHash', async () => {
      const user = new User(createValidUserData());
      const validationError = await getValidationError(user);

      expect(validationError).toBeNull();
    });
  });

  describe('Required fields', () => {
    it('should require name', async () => {
      const data = createValidUserData();
      delete data.name;

      const user = new User(data);
      const validationError = await getValidationError(user);

      expect(validationError).not.toBeNull();
      expect(validationError.errors.name).toBeDefined();
    });

    it('should require email', async () => {
      const data = createValidUserData();
      delete data.email;

      const user = new User(data);
      const validationError = await getValidationError(user);

      expect(validationError).not.toBeNull();
      expect(validationError.errors.email).toBeDefined();
    });

    it('should require passwordHash', async () => {
      const data = createValidUserData();
      delete data.passwordHash;

      const user = new User(data);
      const validationError = await getValidationError(user);

      expect(validationError).not.toBeNull();
      expect(validationError.errors.passwordHash).toBeDefined();
    });
  });

  describe('Name validation and normalization', () => {
    it('should trim leading and trailing whitespace from name', async () => {
      const user = new User({
        ...createValidUserData(),
        name: '   Alice Johnson   ',
      });

      expect(user.name).toBe('Alice Johnson');
      expect(await getValidationError(user)).toBeNull();
    });

    it('should fail validation when name has fewer than 2 characters', async () => {
      const user = new User({
        ...createValidUserData(),
        name: 'A',
      });
      const validationError = await getValidationError(user);

      expect(validationError).not.toBeNull();
      expect(validationError.errors.name).toBeDefined();
      expect(validationError.errors.name.kind).toBe('minlength');
    });

    it('should fail validation when trimmed name has fewer than 2 characters', async () => {
      const user = new User({
        ...createValidUserData(),
        name: '   A   ',
      });
      const validationError = await getValidationError(user);

      expect(validationError).not.toBeNull();
      expect(validationError.errors.name).toBeDefined();
    });

    it('should fail validation when name is only whitespace', async () => {
      const user = new User({
        ...createValidUserData(),
        name: '     ',
      });
      const validationError = await getValidationError(user);

      expect(validationError).not.toBeNull();
      expect(validationError.errors.name).toBeDefined();
      expect(validationError.errors.name.kind).toBe('required');
    });

    it('should pass validation when name is exactly 2 characters', async () => {
      const user = new User({
        ...createValidUserData(),
        name: 'Jo',
      });

      expect(await getValidationError(user)).toBeNull();
    });
  });

  describe('Email normalization and indexing', () => {
    it('should trim whitespace and convert email to lowercase', async () => {
      const user = new User({
        ...createValidUserData(),
        email: '  Alice.Smith@Example.COM  ',
      });

      expect(user.email).toBe('alice.smith@example.com');
      expect(await getValidationError(user)).toBeNull();
    });

    it('should configure a unique index on email', () => {
      const emailPath = User.schema.path('email');
      expect(emailPath.options.unique).toBe(true);
    });
  });

  describe('Timestamps', () => {
    it('should enable timestamps option on the schema', () => {
      expect(User.schema.options.timestamps).toBe(true);
    });

    it('should define createdAt and updatedAt Date fields', () => {
      const createdAtPath = User.schema.path('createdAt');
      const updatedAtPath = User.schema.path('updatedAt');

      expect(createdAtPath).toBeDefined();
      expect(createdAtPath.instance).toBe('Date');
      expect(updatedAtPath).toBeDefined();
      expect(updatedAtPath.instance).toBe('Date');
    });
  });

  describe('Security: passwordHash selection', () => {
    it('should set select: false on passwordHash in the schema', () => {
      const passwordPath = User.schema.path('passwordHash');

      expect(passwordPath.options.select).toBe(false);
      expect(passwordPath.selected).toBe(false);
    });

    it('should exclude passwordHash from default Mongoose query projection', () => {
      const defaultQuery = User.find();
      // Compile query path selection in memory without executing against MongoDB
      defaultQuery._applyPaths();

      expect(defaultQuery._fields).toEqual({ passwordHash: 0 });
    });

    it('should allow opting in to passwordHash with .select("+passwordHash")', () => {
      const authQuery = User.findOne().select('+passwordHash');
      authQuery._applyPaths();

      expect(authQuery._fields).not.toHaveProperty('passwordHash', 0);
    });
  });
});
