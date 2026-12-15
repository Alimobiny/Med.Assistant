import Icon from '../common/Icon.jsx';
import { FLOWCHART_NODE_TYPES } from '../../utils/constants.js';
import { validateFlowchartClient } from '../../utils/flowchartValidation.js';

// Form-based editor for one flowchart section: nodes and edges as structured
// rows (no canvas, no runtime dependency). The parent SectionEditor owns the
// sections array; this component only reports patches upward via onPatch.
// Renaming a node id remaps the edges that referenced it so the graph stays
// coherent; everything else is guarded by the live client mirror of R1–R9 —
// the server re-validates on save regardless.

// First unused n1…n99 id for the «افزودن گره» button.
function freshNodeId(nodes) {
  for (let i = 1; i <= 99; i++) {
    const id = `n${i}`;
    if (!nodes.some((n) => n.id === id)) return id;
  }
  return `n${Date.now()}`.slice(0, 40);
}

export default function FlowchartEditor({ section, onPatch }) {
  const nodes = Array.isArray(section.nodes) ? section.nodes : [];
  const edges = Array.isArray(section.edges) ? section.edges : [];
  const check = validateFlowchartClient({ ...section, nodes, edges });

  const setNodes = (next) => onPatch({ nodes: next });
  const setEdges = (next) => onPatch({ edges: next });

  const patchNode = (i, data) => setNodes(nodes.map((n, j) => (j === i ? { ...n, ...data } : n)));

  // Renaming an id keeps edges pointing at the renamed node.
  const renameNode = (i, nextId) => {
    const old = nodes[i].id;
    setNodes(nodes.map((n, j) => (j === i ? { ...n, id: nextId } : n)));
    setEdges(edges.map((e) => ({ ...e, from: e.from === old ? nextId : e.from, to: e.to === old ? nextId : e.to })));
  };

  const removeNode = (i) => {
    const id = nodes[i].id;
    setNodes(nodes.filter((_, j) => j !== i));
    setEdges(edges.filter((e) => e.from !== id && e.to !== id));
  };

  const addNode = () =>
    setNodes([...nodes, { id: freshNodeId(nodes), type: nodes.some((n) => n.type === 'start') ? 'action' : 'start', label: '' }]);

  const patchEdge = (i, data) => setEdges(edges.map((e, j) => (j === i ? { ...e, ...data } : e)));

  const addEdge = () => {
    const from = nodes[0]?.id || '';
    const to = nodes[1]?.id || nodes[0]?.id || '';
    setEdges([...edges, { from, to }]);
  };

  const nodeOptions = (value) =>
    nodes.map((n) => (
      <option key={n.id} value={n.id}>
        {n.label ? `${n.id} — ${n.label}` : n.id}
      </option>
    ));

  return (
    <div className="dc-know-fc-editor">
      <div className="dc-know-fc-col">
        <div className="dc-know-fc-col-head">
          <span>گره‌ها ({nodes.length})</span>
          <button type="button" className="dc-btn" onClick={addNode}>
            <Icon name="add" /> گره
          </button>
        </div>
        {nodes.map((node, i) => {
          const cfg = FLOWCHART_NODE_TYPES[node.type] || FLOWCHART_NODE_TYPES.action;
          return (
            <div key={i} className="dc-know-fc-node">
              <div className="dc-know-fc-node-row">
                <input
                  className="dc-input dc-know-fc-id"
                  value={node.id}
                  dir="ltr"
                  title="شناسهٔ گره (لاتین/عدد/خط تیره)"
                  onChange={(e) => renameNode(i, e.target.value)}
                />
                <select className="dc-select" value={node.type} onChange={(e) => patchNode(i, { type: e.target.value })}>
                  {Object.entries(FLOWCHART_NODE_TYPES).map(([key, c]) => (
                    <option key={key} value={key}>{c.label}</option>
                  ))}
                </select>
                <span className={`dc-badge dc-badge--${cfg.tone}`}>{cfg.label}</span>
                <button type="button" className="dc-btn-icon" title="حذف گره" onClick={() => removeNode(i)}>
                  <Icon name="close" />
                </button>
              </div>
              <input
                className="dc-input"
                placeholder="برچسب گره (الزامی)"
                value={node.label || ''}
                onChange={(e) => patchNode(i, { label: e.target.value })}
              />
              <textarea
                className="dc-textarea"
                rows={2}
                placeholder="توضیح (اختیاری)"
                value={node.detail || ''}
                onChange={(e) => patchNode(i, { detail: e.target.value })}
              />
            </div>
          );
        })}
        {nodes.length === 0 && <p className="dc-know-fc-empty">هنوز گرهی نیست — با «گره» شروع کنید.</p>}
      </div>

      <div className="dc-know-fc-col">
        <div className="dc-know-fc-col-head">
          <span>یال‌ها ({edges.length})</span>
          <button type="button" className="dc-btn" onClick={addEdge} disabled={nodes.length < 2}>
            <Icon name="add" /> یال
          </button>
        </div>
        {edges.map((edge, i) => (
          <div key={i} className="dc-know-fc-edge">
            <select className="dc-select" value={edge.from} onChange={(e) => patchEdge(i, { from: e.target.value })} title="از گره">
              {nodeOptions(edge.from)}
            </select>
            <Icon name="arrow_back" className="dc-know-fc-arrow" />
            <select className="dc-select" value={edge.to} onChange={(e) => patchEdge(i, { to: e.target.value })} title="به گره">
              {nodeOptions(edge.to)}
            </select>
            <input
              className="dc-input dc-know-fc-edge-label"
              placeholder="شرط/برچسب یال (الزامی برای تصمیم)"
              value={edge.label || ''}
              onChange={(e) => patchEdge(i, { label: e.target.value })}
            />
            <button type="button" className="dc-btn-icon" title="حذف یال" onClick={() => setEdges(edges.filter((_, j) => j !== i))}>
              <Icon name="close" />
            </button>
          </div>
        ))}
        {edges.length === 0 && <p className="dc-know-fc-empty">هنوز یالی نیست.</p>}
        <p className={`dc-know-fc-status${check.ok ? ' ok' : ' bad'}`}>
          {check.ok ? `گراف معتبر است — ${nodes.length} گره، ${edges.length} یال` : check.error}
        </p>
      </div>
    </div>
  );
}
