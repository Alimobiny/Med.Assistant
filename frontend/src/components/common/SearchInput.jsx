import Icon from './Icon.jsx';

export default function SearchInput({ value, onChange, placeholder = 'جستجو…' }) {
  return (
    <div className="dc-search-bar">
      <Icon name="search" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </div>
  );
}
