import type { EventCategory } from './eventMeta';

const PATHS: Record<EventCategory, string> = {
  run: 'M4 3l9 5-9 5z',
  routing: 'M3 8h4m0 0l3-4m-3 4l3 4M10 4h3M10 12h3',
  model: 'M8 2l1.8 4.2L14 8l-4.2 1.8L8 14l-1.8-4.2L2 8l4.2-1.8z',
  tool: 'M10.5 2.5a3 3 0 00-2.8 4L2.5 11.7l1.8 1.8 5.2-5.2a3 3 0 004-2.8l-2 2-1.8-.2-.2-1.8z',
  handoff: 'M2 5h9m0 0L8.5 2.5M11 5L8.5 7.5M14 11H5m0 0l2.5-2.5M5 11l2.5 2.5',
  memory: 'M3 4c0-1 2.2-1.8 5-1.8S13 3 13 4s-2.2 1.8-5 1.8S3 5 3 4zm0 0v8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8V4M3 8c0 1 2.2 1.8 5 1.8S13 9 13 8',
  budget: 'M8 2v12M11 5H6.5a2 2 0 000 4h3a2 2 0 010 4H5',
  approval: 'M8 2l5 2v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4zM5.8 8.2l1.6 1.6 3-3.2',
  step: 'M3.5 8.5l3 3 6-7',
  schedule: 'M8 2.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM8 5v3.2l2 1.3',
  artifact: 'M4 2.5h5l3 3v8H4zM9 2.5v3h3',
};

export function EventIcon({ category, color, size = 14 }: { category: EventCategory; color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke={color ?? 'currentColor'} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[category]} />
    </svg>
  );
}
