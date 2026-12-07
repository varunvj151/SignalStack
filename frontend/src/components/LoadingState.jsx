export default function LoadingState({ message = 'Loading...' }) {
  return (
    <div
      role="status"
      className="apple-card flex flex-col items-center justify-center gap-3 rounded-2xl px-6 py-10 text-sm text-[#6e6e73]"
    >
      <span
        aria-hidden="true"
        className="h-5 w-5 animate-spin rounded-full border-2 border-[#d1d1d6] border-t-[#007aff]"
      />
      <span className="font-medium tracking-[-0.01em]">{message}</span>
    </div>
  );
}
