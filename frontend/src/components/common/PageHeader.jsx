export default function PageHeader({ title, subtitle, actions }) {
  return (
    <div className="dc-page-header">
      <div>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {actions && <div className="dc-page-actions">{actions}</div>}
    </div>
  );
}
