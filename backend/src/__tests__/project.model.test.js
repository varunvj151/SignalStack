// src/__tests__/project.model.test.js
// Offline unit tests for the Project Mongoose schema and model.

const mongoose = require('mongoose');
const Project = require('../models/Project');

describe('Project Model Schema', () => {
  const validOwnerId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439011');

  const createValidProjectData = () => ({
    name: 'Musify',
    description: 'My music application',
    url: 'https://musifyq.netlify.app',
    owner: validOwnerId,
  });

  const getValidationError = async (project) => {
    try {
      await project.validate();
      return null;
    } catch (error) {
      return error;
    }
  };

  describe('Valid documents', () => {
    it('should pass validation with valid name, description, url, and owner', async () => {
      const project = new Project(createValidProjectData());
      expect(await getValidationError(project)).toBeNull();
    });

    it('should make description optional and default it to an empty string', async () => {
      const project = new Project({
        name: 'Auth Service',
        url: 'https://auth.example.com',
        owner: validOwnerId,
      });

      expect(project.description).toBe('');
      expect(await getValidationError(project)).toBeNull();
    });
  });

  describe('Required fields', () => {
    it('should require name', async () => {
      const data = createValidProjectData();
      delete data.name;

      const error = await getValidationError(new Project(data));
      expect(error).not.toBeNull();
      expect(error.errors.name).toBeDefined();
    });

    it('should require url', async () => {
      const data = createValidProjectData();
      delete data.url;

      const error = await getValidationError(new Project(data));
      expect(error).not.toBeNull();
      expect(error.errors.url).toBeDefined();
    });

    it('should require owner', async () => {
      const data = createValidProjectData();
      delete data.owner;

      const error = await getValidationError(new Project(data));
      expect(error).not.toBeNull();
      expect(error.errors.owner).toBeDefined();
    });
  });

  describe('Name rules and non-uniqueness', () => {
    it('should trim whitespace from name', async () => {
      const project = new Project({
        ...createValidProjectData(),
        name: '   Billing API   ',
      });

      expect(project.name).toBe('Billing API');
      expect(await getValidationError(project)).toBeNull();
    });

    it('should enforce minimum name length of 2 characters', async () => {
      const shortError = await getValidationError(
        new Project({ ...createValidProjectData(), name: 'A' })
      );
      const trimmedShortError = await getValidationError(
        new Project({ ...createValidProjectData(), name: '   A   ' })
      );

      expect(shortError.errors.name.kind).toBe('minlength');
      expect(trimmedShortError.errors.name.kind).toBe('minlength');
      expect(
        await getValidationError(new Project({ ...createValidProjectData(), name: 'AB' }))
      ).toBeNull();
    });

    it('should enforce maximum name length of 100 characters', async () => {
      expect(
        await getValidationError(
          new Project({ ...createValidProjectData(), name: 'a'.repeat(100) })
        )
      ).toBeNull();

      const tooLongError = await getValidationError(
        new Project({ ...createValidProjectData(), name: 'a'.repeat(101) })
      );
      expect(tooLongError).not.toBeNull();
      expect(tooLongError.errors.name.kind).toBe('maxlength');
    });

    it('should NOT mark project name as globally unique', () => {
      const namePath = Project.schema.path('name');
      expect(namePath.options.unique).not.toBe(true);
    });
  });

  describe('Description rules', () => {
    it('should trim whitespace from description', async () => {
      const project = new Project({
        ...createValidProjectData(),
        description: '   Core production API   ',
      });

      expect(project.description).toBe('Core production API');
      expect(await getValidationError(project)).toBeNull();
    });

    it('should enforce maximum description length of 500 characters', async () => {
      expect(
        await getValidationError(
          new Project({ ...createValidProjectData(), description: 'd'.repeat(500) })
        )
      ).toBeNull();

      const tooLongError = await getValidationError(
        new Project({ ...createValidProjectData(), description: 'd'.repeat(501) })
      );
      expect(tooLongError).not.toBeNull();
      expect(tooLongError.errors.description.kind).toBe('maxlength');
    });
  });

  describe('URL rules', () => {
    it('should trim whitespace from url and accept valid http/https URLs', async () => {
      const httpsProject = new Project({
        ...createValidProjectData(),
        url: '   https://musifyq.netlify.app   ',
      });
      const httpProject = new Project({
        ...createValidProjectData(),
        url: 'http://localhost:3000/health',
      });

      expect(httpsProject.url).toBe('https://musifyq.netlify.app');
      expect(await getValidationError(httpsProject)).toBeNull();
      expect(await getValidationError(httpProject)).toBeNull();
    });

    it('should reject empty or whitespace-only URLs', async () => {
      for (const emptyUrl of ['', '   ']) {
        const error = await getValidationError(
          new Project({ ...createValidProjectData(), url: emptyUrl })
        );
        expect(error).not.toBeNull();
        expect(error.errors.url).toBeDefined();
      }
    });

    it('should reject invalid URLs and non-HTTP/HTTPS protocols', async () => {
      const badUrls = [
        'musifyq.netlify.app',
        'not-a-url',
        'ftp://files.example.com',
        'javascript:alert(1)',
        'file:///etc/passwd',
        'https://',
        'https://invalid url.com',
      ];

      for (const badUrl of badUrls) {
        const error = await getValidationError(
          new Project({ ...createValidProjectData(), url: badUrl })
        );
        expect(error).not.toBeNull();
        expect(error.errors.url).toBeDefined();
      }
    });
  });

  describe('Owner reference and timestamps', () => {
    it('should configure owner as an ObjectId referencing User', () => {
      const ownerPath = Project.schema.path('owner');
      expect(ownerPath.instance).toBe('ObjectId');
      expect(ownerPath.options.ref).toBe('User');
    });

    it('should enable timestamps option with createdAt and updatedAt Date fields', () => {
      expect(Project.schema.options.timestamps).toBe(true);
      expect(Project.schema.path('createdAt').instance).toBe('Date');
      expect(Project.schema.path('updatedAt').instance).toBe('Date');
    });
  });
});
