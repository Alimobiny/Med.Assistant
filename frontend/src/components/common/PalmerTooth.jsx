import { palmerOf, palmerText } from '../../utils/palmer.js';

// Renders a tooth in Palmer notation: the per-quadrant position (1–8 / A–E) with
// an L-bracket on the two sides that mark its quadrant. Non-FDI values (e.g.
// «فک») render as-is.
export default function PalmerTooth({ fdi, className = '' }) {
  const p = palmerOf(fdi);
  if (!p) return <span className={className}>{fdi ?? '—'}</span>;
  return (
    <span
      className={`dc-palmer dc-palmer--${p.h}-${p.v === 'left' ? 'l' : 'r'} ${className}`}
      title={palmerText(fdi)}
    >
      {p.label}
    </span>
  );
}
