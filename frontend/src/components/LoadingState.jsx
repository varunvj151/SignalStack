export default function LoadingState({ message = 'Loading...' }) {
  return (
    <div
      role="status"
      className="flex items-center justify-center rounded-lg border border-slate-200 bg-white px-4 py-8 text-sm text-slate-600"
    >
      <span>{message}</span>
    </div>
  );
}
