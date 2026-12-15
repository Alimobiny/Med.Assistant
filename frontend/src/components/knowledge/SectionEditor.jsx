import Icon from '../common/Icon.jsx';
import FlowchartEditor from './FlowchartEditor.jsx';
import { KNOWLEDGE_SECTIONS } from '../../utils/constants.js';

// Editor for one item's structured workflow content: an ordered list of typed
// sections. The shapes match the backend contentSchema whitelist 1:1 —
// text sections (goal/notes), item lists (screening/findings/tests/…),
// when→then branches, and the flowchart node/edge graph (its own editor).
// The parent owns the array; this component only reports mutations upward.

function SectionBody({ section, onPatch }) {
  if (section.kind === 'flowchart') {
    return <FlowchartEditor section={section} onPatch={onPatch} />;
  }
  if (section.kind === 'branches') {
    const branches = section.branches || [];
    const patchBranch = (i, field, value) => {
      const next = branches.map((b, j) => (j === i ? { ...b, [field]: value } : b));
      onPatch({ branches: next });
    };
    return (
      <div className="dc-know-sec-branches">
        {branches.map((b, i) => (
          <div key={i} className="dc-know-branch">
            <input
              className="dc-input"
              placeholder="اگر… (شرط)"
              value={b.when}
              onChange={(e) => patchBranch(i, 'when', e.target.value)}
            />
            <Icon name="arrow_back" className="dc-know-branch-arrow" />
            <input
              className="dc-input"
              placeholder="آنگاه… (اقدام)"
              value={b.then}
              onChange={(e) => patchBranch(i, 'then', e.target.value)}
            />
            <button
              type="button"
              className="dc-btn-icon"
              title="حذف شاخه"
              onClick={() => onPatch({ branches: branches.filter((_, j) => j !== i) })}
            >
              <Icon name="close" />
            </button>
          </div>
        ))}
        <button type="button" className="dc-btn" onClick={() => onPatch({ branches: [...branches, { when: '', then: '' }] })}>
          <Icon name="add" /> شاخهٔ تصمیم
        </button>
      </div>
    );
  }

  const usesItems = ['screening', 'findings', 'tests', 'exceptions', 'referrals', 'checklist'].includes(section.kind);
  if (usesItems) {
    const items = section.items || [];
    const patchItem = (i, field, value) => {
      const next = items.map((it, j) => (j === i ? { ...it, [field]: value } : it));
      onPatch({ items: next });
    };
    return (
      <div className="dc-know-sec-items">
        {items.map((it, i) => (
          <div key={i} className="dc-know-item-row">
            <span className="dc-know-item-num">{i + 1}</span>
            <input
              className="dc-input"
              placeholder="عنوان مورد"
              value={it.label}
              onChange={(e) => patchItem(i, 'label', e.target.value)}
            />
            <input
              className="dc-input"
              placeholder="توضیح (اختیاری)"
              value={it.detail || ''}
              onChange={(e) => patchItem(i, 'detail', e.target.value)}
            />
            <button
              type="button"
              className="dc-btn-icon"
              title="حذف مورد"
              onClick={() => onPatch({ items: items.filter((_, j) => j !== i) })}
            >
              <Icon name="close" />
            </button>
          </div>
        ))}
        <button type="button" className="dc-btn" onClick={() => onPatch({ items: [...items, { label: '', detail: '' }] })}>
          <Icon name="add" /> مورد جدید
        </button>
      </div>
    );
  }

  return (
    <textarea
      className="dc-textarea"
      rows={section.kind === 'goal' ? 3 : 5}
      placeholder="متن این بخش…"
      value={section.text || ''}
      onChange={(e) => onPatch({ text: e.target.value })}
    />
  );
}

export default function SectionEditor({ sections, onChange }) {
  const patch = (i, data) => onChange(sections.map((s, j) => (j === i ? { ...s, ...data } : s)));
  const move = (i, dir) => {
    const j = i + dir;
    if (j < 0 || j >= sections.length) return;
    const next = [...sections];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };

  const addSection = (kind) => {
    const starter = { kind };
    if (kind === 'flowchart') {
      // Minimal valid graph: start → finish (the Phase-2.1 contract starter).
      starter.nodes = [
        { id: 'start', type: 'start', label: 'شروع' },
        { id: 'finish', type: 'end', label: 'پایان' },
      ];
      starter.edges = [{ from: 'start', to: 'finish' }];
    } else if (kind === 'branches') starter.branches = [{ when: '', then: '' }];
    else if (!['goal', 'notes'].includes(kind)) starter.items = [{ label: '', detail: '' }];
    else starter.text = '';
    onChange([...sections, starter]);
  };

  const usedKinds = new Set(sections.map((s) => s.kind));
  const available = Object.entries(KNOWLEDGE_SECTIONS).filter(([kind]) => !usedKinds.has(kind));

  return (
    <div className="dc-know-sections">
      {sections.map((section, i) => {
        const cfg = KNOWLEDGE_SECTIONS[section.kind] || { label: section.kind };
        return (
          <div key={i} className="dc-card dc-know-sec">
            <div className="dc-know-sec-head">
              <span className="dc-badge dc-badge--info">{cfg.label}</span>
              <input
                className="dc-input dc-know-sec-title"
                placeholder="عنوان این بخش (اختیاری)"
                value={section.title || ''}
                onChange={(e) => patch(i, { title: e.target.value })}
              />
              <div className="dc-know-sec-tools">
                <button type="button" className="dc-btn-icon" title="بالا" onClick={() => move(i, -1)} disabled={i === 0}>
                  <Icon name="keyboard_arrow_up" />
                </button>
                <button
                  type="button"
                  className="dc-btn-icon"
                  title="پایین"
                  onClick={() => move(i, 1)}
                  disabled={i === sections.length - 1}
                >
                  <Icon name="keyboard_arrow_down" />
                </button>
                <button
                  type="button"
                  className="dc-btn-icon"
                  title="حذف بخش"
                  onClick={() => onChange(sections.filter((_, j) => j !== i))}
                >
                  <Icon name="delete" />
                </button>
              </div>
            </div>
            <SectionBody section={section} onPatch={(data) => patch(i, data)} />
          </div>
        );
      })}

      {available.length > 0 && (
        <div className="dc-know-sec-add">
          <span>افزودن بخش:</span>
          {available.map(([kind, cfg]) => (
            <button key={kind} type="button" className="dc-btn" onClick={() => addSection(kind)}>
              <Icon name="add" /> {cfg.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
