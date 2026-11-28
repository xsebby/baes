interface PlayerIconProps {
  size?: number;
}

function IconFrame({ size = 20, children }: PlayerIconProps & { children: React.ReactNode }) {
  return (
    <svg
      className="transport-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function ShuffleIcon(props: PlayerIconProps) {
  return (
    <IconFrame {...props}>
      <path
        d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </IconFrame>
  );
}

export function PreviousIcon(props: PlayerIconProps) {
  return (
    <IconFrame {...props}>
      <path d="M6 5h2v14H6V5Zm12 1.25v11.5L9 12l9-5.75Z" fill="currentColor" />
    </IconFrame>
  );
}

export function PlayIcon(props: PlayerIconProps) {
  return (
    <IconFrame {...props}>
      <path d="M8.5 5.75v12.5L18 12 8.5 5.75Z" fill="currentColor" />
    </IconFrame>
  );
}

export function PauseIcon(props: PlayerIconProps) {
  return (
    <IconFrame {...props}>
      <path d="M7.5 6h3v12h-3V6Zm6 0h3v12h-3V6Z" fill="currentColor" />
    </IconFrame>
  );
}

export function NextIcon(props: PlayerIconProps) {
  return (
    <IconFrame {...props}>
      <path d="M16 5h2v14h-2V5ZM6 6.25v11.5L15 12 6 6.25Z" fill="currentColor" />
    </IconFrame>
  );
}

/** A speaker next to a screen: your other devices. */
export function DevicesIcon(props: PlayerIconProps) {
  return (
    <IconFrame {...props}>
      <rect x="3" y="4" width="11" height="16" rx="2" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="8.5" cy="14" r="2.6" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="8.5" cy="8" r="0.9" fill="currentColor" />
      <path
        d="M17.5 7.5a6 6 0 0 1 0 9M20 5a9.5 9.5 0 0 1 0 14"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </IconFrame>
  );
}

/** Lyrics: a microphone. */
export function LyricsIcon(props: PlayerIconProps) {
  return (
    <IconFrame {...props}>
      <rect x="9" y="3" width="6" height="11" rx="3" stroke="currentColor" strokeWidth="1.8" />
      <path
        d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </IconFrame>
  );
}
