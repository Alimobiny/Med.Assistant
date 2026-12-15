import { useEffect, useState } from 'react';
import { patientsApi } from '../../../api/resources.js';
import { useToast } from '../../../context/ToastContext.jsx';
import { TOOTH_STATUS } from '../../../utils/constants.js';
import { palmerText } from '../../../utils/palmer.js';

// Anatomical chart: two jaws, each split at the midline into its two FDI
// quadrants. On each jaw the left group reads outer→midline and the right group
// midline→outer, mirroring how you look into a patient's mouth.
const JAWS = [
  { label: 'فک بالا', left: [28, 27, 26, 25, 24, 23, 22, 21], right: [11, 12, 13, 14, 15, 16, 17, 18] },
  { label: 'فک پایین', left: [38, 37, 36, 35, 34, 33, 32, 31], right: [48, 47, 46, 45, 44, 43, 42, 41] },
];

export default function ChartTab({ patientId, canEdit }) {
  const { showError } = useToast();
  const [map, setMap] = useState({});
  const [tool, setTool] = useState('caries');

  useEffect(() => {
    // A late response for the previous patient must not paint their chart onto
    // the one now on screen (paint() would then write to the wrong record).
    let stale = false;
    patientsApi
      .toothChart(patientId)
      .then((m) => {
        if (!stale) setMap(m);
      })
      .catch(showError);
    return () => {
      stale = true;
    };
  }, [patientId]);

  const paint = async (tooth) => {
    if (!canEdit) return;
    const current = map[tooth] || 'healthy';
    const next = current === tool ? 'healthy' : tool;
    try {
      const updated = await patientsApi.setTooth(patientId, tooth, next);
      setMap(updated);
    } catch (err) {
      showError(err);
    }
  };

  const renderTooth = (num) => {
    const status = map[num] || 'healthy';
    const cfg = TOOTH_STATUS[status] || TOOTH_STATUS.healthy;
    return (
      <button
        key={num}
        className="dc-tooth"
        title={`${palmerText(num)} — ${cfg.label}`}
        onClick={() => paint(num)}
        style={{
          background: cfg.color,
          color: cfg.fg,
          border: status === 'healthy' ? '1.5px solid var(--border)' : `1.5px solid ${cfg.color}`,
          textDecoration: status === 'extracted' ? 'line-through' : 'none',
        }}
      >
        {num}
      </button>
    );
  };

  return (
    <div className="dc-chart-tab">
      <div className="dc-tooth-tools">
        {Object.entries(TOOTH_STATUS).map(([key, cfg]) => (
          <button
            key={key}
            className={`dc-tooth-tool${tool === key ? ' active' : ''}`}
            onClick={() => setTool(key)}
          >
            <span className="dc-tooth-dot" style={{ background: cfg.color, borderColor: cfg.color === '#ffffff' ? 'var(--border)' : cfg.color }} />
            {cfg.label}
          </button>
        ))}
      </div>

      <div className="dc-odontogram">
        <span className="dc-jaw-label">{JAWS[0].label}</span>
        <div className="dc-arch-scroll">
          <div className="dc-arch">
            <div className="dc-jaw">
              <div className="dc-quadrant">{JAWS[0].left.map(renderTooth)}</div>
              <span className="dc-arch-mid" aria-hidden="true" />
              <div className="dc-quadrant">{JAWS[0].right.map(renderTooth)}</div>
            </div>
            <div className="dc-arch-line" aria-hidden="true" />
            <div className="dc-jaw">
              <div className="dc-quadrant">{JAWS[1].left.map(renderTooth)}</div>
              <span className="dc-arch-mid" aria-hidden="true" />
              <div className="dc-quadrant">{JAWS[1].right.map(renderTooth)}</div>
            </div>
          </div>
        </div>
        <span className="dc-jaw-label">{JAWS[1].label}</span>
      </div>
    </div>
  );
}
