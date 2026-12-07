const BADGE_STYLES = {
  up: {
    label: 'UP',
    classes: 'border-[#34c759]/25 bg-[#34c759]/12 text-[#167930]',
    dot: 'bg-[#34c759]',
  },
  down: {
    label: 'DOWN',
    classes: 'border-[#ff3b30]/25 bg-[#ff3b30]/10 text-[#c9231b]',
    dot: 'bg-[#ff3b30]',
  },
  unknown: {
    label: 'NOT CHECKED',
    classes: 'border-black/[0.08] bg-black/[0.045] text-[#636366]',
    dot: 'bg-[#8e8e93]',
  },
  open: {
    label: 'OPEN',
    classes: 'border-[#ff3b30]/25 bg-[#ff3b30]/10 text-[#c9231b]',
    dot: 'bg-[#ff3b30]',
  },
  resolved: {
    label: 'RESOLVED',
    classes: 'border-[#34c759]/25 bg-[#34c759]/12 text-[#167930]',
    dot: 'bg-[#34c759]',
  },
  succeeded: {
    label: 'SUCCEEDED',
    classes: 'border-[#34c759]/25 bg-[#34c759]/12 text-[#167930]',
    dot: 'bg-[#34c759]',
  },
  failed: {
    label: 'FAILED',
    classes: 'border-[#ff3b30]/25 bg-[#ff3b30]/10 text-[#c9231b]',
    dot: 'bg-[#ff3b30]',
  },
  in_progress: {
    label: 'IN PROGRESS',
    classes: 'border-[#ff9500]/25 bg-[#ff9500]/12 text-[#a15c00]',
    dot: 'bg-[#ff9500]',
  },
  queued: {
    label: 'QUEUED',
    classes: 'border-black/[0.08] bg-black/[0.045] text-[#636366]',
    dot: 'bg-[#8e8e93]',
  },
  canceled: {
    label: 'CANCELED',
    classes: 'border-black/[0.08] bg-black/[0.035] text-[#8e8e93]',
    dot: 'bg-[#aeaeb2]',
  },
};

export default function StatusBadge({ status }) {
  const normalized = typeof status === 'string' ? status.toLowerCase() : 'unknown';
  const style = BADGE_STYLES[normalized] || BADGE_STYLES.unknown;

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tracking-[0.02em] ${style.classes}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} aria-hidden="true" />
      {style.label}
    </span>
  );
}
