/** Kikoa robot mascot from the brand artwork, drawn as SVG so it stays sharp and light. */
export default function Mascot({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 400 470" className={className} role="img" aria-label="Kikoa AI robot">
      <defs>
        <linearGradient id="m-shell" x1="0" y1="0" x2="0.3" y2="1">
          <stop offset="0" stopColor="#FFFFFF" />
          <stop offset="0.6" stopColor="#E4EBFA" />
          <stop offset="1" stopColor="#AFC0E8" />
        </linearGradient>
        <linearGradient id="m-visor" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#111A45" />
          <stop offset="1" stopColor="#02061A" />
        </linearGradient>
        <radialGradient id="m-ear" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#7FD3FF" />
          <stop offset="0.55" stopColor="#1F6BFF" />
          <stop offset="1" stopColor="#0B2A8A" />
        </radialGradient>
        <linearGradient id="m-k" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#4FB4FF" />
          <stop offset="1" stopColor="#1F5BFF" />
        </linearGradient>
        <filter id="m-glow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="5" result="b" />
          <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
        <filter id="m-soft" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="18" stdDeviation="18" floodColor="#020A33" floodOpacity="0.55" />
        </filter>
      </defs>

      <g filter="url(#m-soft)">
        {/* body */}
        <path d="M62 470 C62 382 118 330 200 330 C282 330 338 382 338 470 Z" fill="url(#m-shell)" />
        <path d="M110 470 C114 404 150 368 200 366 C250 368 286 404 290 470" fill="none" stroke="#C9D5F1" strokeWidth="3" />
        <g transform="translate(176 388) scale(0.75)">
          <path d="M8 6h14v52H8z" fill="#1F5BFF" />
          <path d="M22 30 42 6h16L36 33z" fill="url(#m-k)" />
          <path d="M30 37l9-8 20 29H43z" fill="url(#m-k)" />
        </g>
        {/* neck */}
        <rect x="160" y="292" width="80" height="44" rx="14" fill="#18235A" />
        <rect x="160" y="306" width="80" height="6" fill="#2A3A82" />

        {/* ear pods */}
        <circle cx="52" cy="178" r="40" fill="url(#m-shell)" />
        <circle cx="52" cy="178" r="26" fill="url(#m-ear)" filter="url(#m-glow)" />
        <circle cx="348" cy="178" r="40" fill="url(#m-shell)" />
        <circle cx="348" cy="178" r="26" fill="url(#m-ear)" filter="url(#m-glow)" />

        {/* helmet */}
        <ellipse cx="200" cy="168" rx="150" ry="140" fill="url(#m-shell)" />
        <path d="M120 52 C150 36 250 36 280 52" fill="none" stroke="#C9D5F1" strokeWidth="4" strokeLinecap="round" />
        <rect x="180" y="26" width="40" height="16" rx="8" fill="#DCE5F8" />
        <path d="M92 110 C110 70 160 48 210 46" fill="none" stroke="#FFFFFF" strokeWidth="10" strokeLinecap="round" opacity="0.9" />

        {/* visor */}
        <rect x="78" y="104" width="244" height="160" rx="76" fill="url(#m-visor)" stroke="#8FA3D6" strokeWidth="3" />
        <path d="M112 132 C130 118 160 112 190 112" fill="none" stroke="#FFFFFF" strokeOpacity="0.18" strokeWidth="8" strokeLinecap="round" />

        {/* face */}
        <g stroke="#45C8FF" strokeWidth="11" strokeLinecap="round" fill="none" filter="url(#m-glow)">
          <path d="M132 196 q24 -32 48 0" />
          <path d="M220 196 q24 -32 48 0" />
          <path d="M168 226 q32 26 64 0" />
        </g>
      </g>
    </svg>
  );
}
