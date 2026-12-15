export default function FormField({ label, error, children }) {
  return (
    <div className="dc-field">
      {label && <label>{label}</label>}
      {children}
      {error && <span className="dc-error">{error}</span>}
    </div>
  );
}
