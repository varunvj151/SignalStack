export default function ErrorMessage({ message, onRetry, onDismiss }) {
  if (!message) {
    return null;
  }

  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#ff3b30]/20 bg-[#ff3b30]/[0.07] px-4 py-3 text-[13px] text-[#b41d15]"
    >
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden="true"
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#ff3b30]/15 text-xs font-semibold text-[#c9231b]"
        >
          !
        </span>
        <span className="font-medium">{message}</span>
      </div>
      <div className="flex items-center gap-2">
        {typeof onRetry === 'function' && (
          <button
            type="button"
            onClick={onRetry}
            className="rounded-full border border-[#ff3b30]/25 bg-white px-3 py-1 text-xs font-medium text-[#c9231b] shadow-2xs transition-colors hover:bg-[#ff3b30]/[0.06]"
          >
            Retry
          </button>
        )}
        {typeof onDismiss === 'function' && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss error"
            className="rounded-full px-2 py-1 text-xs font-medium text-[#b41d15] transition-colors hover:bg-[#ff3b30]/10"
          >
            Dismiss
          </button>
        )}
      </div>
    </div>
  );
}
