import { useId } from 'react';

export function BrandMark({ size = 32 }: { size?: number }) {
  const gradId = useId();
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={gradId} x1="8" y1="8" x2="56" y2="56" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0F4C5C" />
          <stop offset="100%" stopColor="#0B3844" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="14" fill={`url(#${gradId})`} />
      <path d="M14 23L32 13L50 23V43L32 53L14 43V23Z" fill="#D97706" stroke="#FFFBF5" strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M14 23L32 33L50 23" stroke="#FFFBF5" strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M32 33V53" stroke="#FFFBF5" strokeWidth="2.5" strokeLinecap="round" />
      <path d="M23 18L41 28" stroke="#0F4C5C" strokeWidth="3" strokeLinecap="round" />
      <rect x="37" y="36" width="8" height="8" rx="1.5" fill="#FFFBF5" />
    </svg>
  );
}
