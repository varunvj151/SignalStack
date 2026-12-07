import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { extractApiErrorMessage } from '../services/apiClient';
import { validateRegisterForm } from '../utils/validation';

export default function RegisterPage() {
  const { isAuthenticated, register } = useAuth();
  const navigate = useNavigate();

  const [formData, setFormData] = useState({
    name: '',
    email: '',
    password: '',
  });
  const [fieldErrors, setFieldErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (isAuthenticated) {
    return <Navigate to="/dashboard" replace />;
  }

  const handleChange = (event) => {
    const { name, value } = event.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    if (fieldErrors[name]) {
      setFieldErrors((prev) => ({ ...prev, [name]: null }));
    }
    if (serverError) {
      setServerError('');
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();

    const validation = validateRegisterForm(formData);
    if (!validation.isValid) {
      setFieldErrors(validation.errors);
      return;
    }

    setFieldErrors({});
    setServerError('');
    setIsSubmitting(true);

    try {
      await register(formData);
      navigate('/login', {
        replace: true,
        state: {
          successMessage: 'Account created successfully. Please sign in to continue.',
          email: formData.email.trim(),
        },
      });
    } catch (error) {
      setServerError(
        extractApiErrorMessage(error, 'Registration failed. Please check your details.')
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-[calc(100vh-4.5rem)] max-w-5xl items-center justify-center px-4 py-12 sm:px-6">
      <section className="apple-card w-full max-w-md rounded-[26px] p-7 sm:p-9">
        <div className="mb-7 text-center">
          <div
            aria-hidden="true"
            className="mx-auto mb-4 inline-flex h-12 w-12 items-center justify-center rounded-[15px] bg-gradient-to-b from-[#2c2c2e] to-[#1d1d1f] shadow-[0_6px_16px_rgba(0,0,0,0.16),inset_0_1px_0_rgba(255,255,255,0.18)]"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              className="h-6 w-6 text-[#34c759]"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M3 12h4l2.5-6 4 12 2.5-6H21" />
            </svg>
          </div>
          <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-[#1d1d1f]">
            Create your account
          </h1>
          <p className="mt-1.5 text-sm text-[#6e6e73]">
            Start monitoring endpoints, response latency, and incidents with SignalStack.
          </p>
        </div>

        {serverError && (
          <div
            role="alert"
            className="mb-5 rounded-2xl border border-[#ff3b30]/20 bg-[#ff3b30]/[0.07] px-4 py-3 text-[13px] font-medium text-[#b41d15]"
          >
            {serverError}
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <div>
            <label htmlFor="register-name" className="block text-[13px] font-medium text-[#1d1d1f]">
              Name
            </label>
            <input
              id="register-name"
              name="name"
              type="text"
              autoComplete="name"
              required
              value={formData.name}
              onChange={handleChange}
              placeholder="Jane Doe"
              aria-invalid={Boolean(fieldErrors.name)}
              className="apple-input mt-1.5 block w-full rounded-xl px-3.5 py-2.5 text-sm"
            />
            {fieldErrors.name && (
              <p className="mt-1 text-xs font-medium text-[#c9231b]">{fieldErrors.name}</p>
            )}
          </div>

          <div>
            <label htmlFor="register-email" className="block text-[13px] font-medium text-[#1d1d1f]">
              Email
            </label>
            <input
              id="register-email"
              name="email"
              type="email"
              autoComplete="email"
              required
              value={formData.email}
              onChange={handleChange}
              placeholder="you@example.com"
              aria-invalid={Boolean(fieldErrors.email)}
              className="apple-input mt-1.5 block w-full rounded-xl px-3.5 py-2.5 text-sm"
            />
            {fieldErrors.email && (
              <p className="mt-1 text-xs font-medium text-[#c9231b]">{fieldErrors.email}</p>
            )}
          </div>

          <div>
            <label
              htmlFor="register-password"
              className="block text-[13px] font-medium text-[#1d1d1f]"
            >
              Password
            </label>
            <input
              id="register-password"
              name="password"
              type="password"
              autoComplete="new-password"
              required
              value={formData.password}
              onChange={handleChange}
              placeholder="At least 8 characters"
              aria-invalid={Boolean(fieldErrors.password)}
              className="apple-input mt-1.5 block w-full rounded-xl px-3.5 py-2.5 text-sm"
            />
            <p className="mt-1.5 text-xs text-[#86868b]">
              Minimum 8 characters, maximum 72 UTF-8 bytes.
            </p>
            {fieldErrors.password && (
              <p className="mt-1 text-xs font-medium text-[#c9231b]">{fieldErrors.password}</p>
            )}
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="mt-2 w-full rounded-full bg-[#007aff] px-4 py-2.5 text-sm font-semibold text-white shadow-[0_2px_6px_rgba(0,122,255,0.28)] transition-all hover:bg-[#0066d6] active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isSubmitting ? 'Creating account...' : 'Create account'}
          </button>
        </form>

        <p className="mt-6 text-center text-[13px] text-[#6e6e73]">
          Already have an account?{' '}
          <Link to="/login" className="font-medium text-[#007aff] hover:underline">
            Sign in
          </Link>
        </p>
      </section>
    </main>
  );
}
