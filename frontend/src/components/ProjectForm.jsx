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
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1d1d1f]/35 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="project-form-title"
    >
      <div className="apple-sheet w-full max-w-lg rounded-[24px] p-6 sm:p-7">
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h2
              id="project-form-title"
              className="text-lg font-semibold tracking-[-0.02em] text-[#1d1d1f]"
            >
              {isEdit ? 'Edit project' : 'Add monitored project'}
            </h2>
            <p className="mt-1 text-sm text-[#6e6e73]">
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
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/[0.05] text-sm font-medium text-[#6e6e73] transition-colors hover:bg-black/[0.1] hover:text-[#1d1d1f]"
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
            <label htmlFor="project-name" className="block text-[13px] font-medium text-[#1d1d1f]">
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
              className="apple-input mt-1.5 block w-full rounded-xl px-3.5 py-2.5 text-sm"
            />
            {fieldErrors.name && (
              <p className="mt-1 text-xs font-medium text-[#c9231b]">{fieldErrors.name}</p>
            )}
          </div>

          <div>
            <label htmlFor="project-url" className="block text-[13px] font-medium text-[#1d1d1f]">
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
              className="apple-input mt-1.5 block w-full rounded-xl px-3.5 py-2.5 text-sm"
            />
            {fieldErrors.url && (
              <p className="mt-1 text-xs font-medium text-[#c9231b]">{fieldErrors.url}</p>
            )}
          </div>

          <div>
            <label
              htmlFor="project-description"
              className="block text-[13px] font-medium text-[#1d1d1f]"
            >
              Description <span className="font-normal text-[#86868b]">(optional)</span>
            </label>
            <textarea
              id="project-description"
              name="description"
              rows={3}
              value={formData.description}
              onChange={handleChange}
              placeholder="Primary customer-facing web application"
              aria-invalid={Boolean(fieldErrors.description)}
              className="apple-input mt-1.5 block w-full rounded-xl px-3.5 py-2.5 text-sm"
            />
            {fieldErrors.description && (
              <p className="mt-1 text-xs font-medium text-[#c9231b]">{fieldErrors.description}</p>
            )}
          </div>

          <div className="flex justify-end gap-2.5 pt-3">
            <button
              type="button"
              onClick={onCancel}
              disabled={isSubmitting}
              className="rounded-full border border-black/[0.1] bg-white px-4 py-2 text-sm font-medium text-[#1d1d1f] transition-colors hover:bg-[#f5f5f7] disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="rounded-full bg-[#007aff] px-5 py-2 text-sm font-semibold text-white shadow-[0_1px_2px_rgba(0,122,255,0.28)] transition-all hover:bg-[#0066d6] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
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
