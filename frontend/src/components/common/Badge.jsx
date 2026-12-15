export default function Badge({ label, bg, fg }) {
  return (
    <span className="dc-badge" style={{ background: bg, color: fg }}>
      {label}
    </span>
  );
}
