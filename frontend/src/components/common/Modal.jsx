import Icon from './Icon.jsx';
import './Modal.css';

export default function Modal({ title, onClose, children, width = 480, footer }) {
  return (
    <div className="dc-modal-overlay" onMouseDown={onClose}>
      <div className="dc-modal" style={{ maxWidth: width }} onMouseDown={(e) => e.stopPropagation()}>
        <div className="dc-modal-head">
          <h3>{title}</h3>
          <button className="dc-modal-close" onClick={onClose} type="button" aria-label="بستن">
            <Icon name="close" />
          </button>
        </div>
        <div className="dc-modal-body">{children}</div>
        {footer && <div className="dc-modal-foot">{footer}</div>}
      </div>
    </div>
  );
}
