export default function ErrorMessage({ message, onRetry, onDismiss }) {
  if (!message) {
    return null;
  }

  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
    >
      <span>{message}</span>
      <div className="flex items-center gap-2">
        {typeof onRetry === 'function' && (
          <button
            type="button"
            onClick={onRetry}
            className="rounded border border-red-300 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-100"
          >
            Retry
          </button>
        )}
        {typeof onDismiss === 'function' && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss error"
            className="text-xs font-medium text-red-700 underline underline-offset-2"
          >
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
}
