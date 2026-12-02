const BADGE_STYLES = {
  up: {
    label: 'UP',
    classes: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    dot: 'bg-emerald-500',
  },
  down: {
    label: 'DOWN',
    classes: 'border-red-200 bg-red-50 text-red-700',
    dot: 'bg-red-500',
  },
  unknown: {
    label: 'NOT CHECKED',
    classes: 'border-slate-200 bg-slate-100 text-slate-700',
    dot: 'bg-slate-400',
  },
  open: {
    label: 'OPEN',
    classes: 'border-red-200 bg-red-50 text-red-700',
    dot: 'bg-red-500',
  },
  resolved: {
    label: 'RESOLVED',
    classes: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    dot: 'bg-emerald-500',
  },
  succeeded: {
    label: 'SUCCEEDED',
    classes: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    dot: 'bg-emerald-500',
  },
  failed: {
    label: 'FAILED',
    classes: 'border-red-200 bg-red-50 text-red-700',
    dot: 'bg-red-500',
  },
  in_progress: {
    label: 'IN PROGRESS',
    classes: 'border-amber-200 bg-amber-50 text-amber-800',
    dot: 'bg-amber-500',
  },
  queued: {
    label: 'QUEUED',
    classes: 'border-slate-200 bg-slate-100 text-slate-700',
    dot: 'bg-slate-500',
  },
  canceled: {
    label: 'CANCELED',
    classes: 'border-slate-200 bg-slate-50 text-slate-600',
    dot: 'bg-slate-400',
  },
};

export default function StatusBadge({ status }) {
  const normalized = typeof status === 'string' ? status.toLowerCase() : 'unknown';
  const style = BADGE_STYLES[normalized] || BADGE_STYLES.unknown;

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${style.classes}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} aria-hidden="true" />
      {style.label}
    </span>
  );
}
