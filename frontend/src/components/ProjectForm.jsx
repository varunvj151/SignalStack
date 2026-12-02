import { useEffect, useState } from 'react';
import { validateProjectForm } from '../utils/validation';
import ErrorMessage from './ErrorMessage';

export default function ProjectForm({
  mode = 'create',
  initialValues = { name: '', url: '', description: '' },
  isSubmitting = false,
  serverError = '',
  onSubmit,
  onCancel,
}) {
  const [formData, setFormData] = useState({
    name: initialValues?.name || '',
    url: initialValues?.url || '',
    description: initialValues?.description || '',
  });
  const [fieldErrors, setFieldErrors] = useState({});

  useEffect(() => {
    setFormData({
      name: initialValues?.name || '',
      url: initialValues?.url || '',
      description: initialValues?.description || '',
    });
    setFieldErrors({});
  }, [initialValues?.description, initialValues?.name, initialValues?.url, mode]);

  const handleChange = (event) => {
    const { name, value } = event.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    if (fieldErrors[name]) {
      setFieldErrors((prev) => ({ ...prev, [name]: null }));
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    const validation = validateProjectForm(formData);
    if (!validation.isValid) {
      setFieldErrors(validation.errors);
      return;
    }
    setFieldErrors({});
    await onSubmit({
      name: formData.name.trim(),
      url: formData.url.trim(),
      description: formData.description.trim(),
    });
  };

  const isEdit = mode === 'edit';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="project-form-title"
    >
      <div className="w-full max-w-lg rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-4 flex items-start justify-between">
          <div>
            <h2 id="project-form-title" className="text-lg font-semibold text-slate-900">
              {isEdit ? 'Edit project' : 'Add monitored project'}
            </h2>
            <p className="mt-0.5 text-sm text-slate-600">
              {isEdit
                ? 'Update project details or target website URL.'
                : 'Register an HTTP or HTTPS endpoint to monitor its availability and response time.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isSubmitting}
            aria-label="Close project form"
            className="rounded px-2 py-1 text-sm text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            ✕
          </button>
        </div>

        {serverError && (
          <div className="mb-4">
            <ErrorMessage message={serverError} />
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <div>
            <label htmlFor="project-name" className="block text-sm font-medium text-slate-700">
              Project name
            </label>
            <input
              id="project-name"
              name="name"
              type="text"
              required
              value={formData.name}
              onChange={handleChange}
              placeholder="Musify Production API"
              aria-invalid={Boolean(fieldErrors.name)}
              className="mt-1.5 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
            />
            {fieldErrors.name && (
              <p className="mt-1 text-xs text-red-600">{fieldErrors.name}</p>
            )}
          </div>

          <div>
            <label htmlFor="project-url" className="block text-sm font-medium text-slate-700">
              Website URL
            </label>
            <input
              id="project-url"
              name="url"
              type="url"
              required
              value={formData.url}
              onChange={handleChange}
              placeholder="https://example.com"
              aria-invalid={Boolean(fieldErrors.url)}
              className="mt-1.5 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
            />
            {fieldErrors.url && (
              <p className="mt-1 text-xs text-red-600">{fieldErrors.url}</p>
            )}
          </div>

          <div>
            <label
              htmlFor="project-description"
              className="block text-sm font-medium text-slate-700"
            >
              Description <span className="font-normal text-slate-500">(optional)</span>
            </label>
            <textarea
              id="project-description"
              name="description"
              rows={3}
              value={formData.description}
              onChange={handleChange}
              placeholder="Primary customer-facing web application"
              aria-invalid={Boolean(fieldErrors.description)}
              className="mt-1.5 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none focus:ring-1 focus:ring-slate-900"
            />
            {fieldErrors.description && (
              <p className="mt-1 text-xs text-red-600">{fieldErrors.description}</p>
            )}
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={isSubmitting}
              className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting
                ? isEdit
                  ? 'Saving changes...'
                  : 'Creating project...'
                : isEdit
                  ? 'Save changes'
                  : 'Create project'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
