import { useMemo, useState } from 'react';
import Icon from '../common/Icon.jsx';
import { FLOWCHART_NODE_TYPES } from '../../utils/constants.js';

// Interactive step-through navigation over a SAVED graph. The current node is
// shown as a card and the ONLY choices offered are the stored outgoing edges
// (with their condition labels) — the navigator never invents an edge or a
// node. The walked path is kept as a history stack (so «قدم قبل» restores the
// previous node) and «شروع مجدد» returns to the start. A compact overview of
// the whole graph sits below for at-a-glance scanning.

export default function FlowchartNavigator({ section }) {
  const nodes = Array.isArray(section?.nodes) ? section.nodes : [];
  const edges = Array.isArray(section?.edges) ? section.edges : [];

  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const outgoingOf = useMemo(() => {
    const map = new Map(nodes.map((n) => [n.id, []]));
    for (const edge of edges) {
      if (map.has(edge.from)) map.get(edge.from).push(edge);
    }
    return map;
  }, [nodes, edges]);

  const startId = nodes.find((n) => n.type === 'start')?.id;
  const [current, setCurrent] = useState(startId);
  // Each history entry: { nodeId, via } — the node we LEFT and the edge label
  // we followed out of it.
  const [history, setHistory] = useState([]);

  // Server-validated content always has a start; guard anyway so a malformed
  // payload can never crash the page.
  if (!startId || !nodeById.has(current)) {
    return <p className="dc-know-fc-empty">این بخش فلوچارت گراف معتبری ندارد.</p>;
  }

  const node = nodeById.get(current);
  const out = outgoingOf.get(current) || [];
  const typeCfg = FLOWCHART_NODE_TYPES[node.type] || FLOWCHART_NODE_TYPES.action;
  const isEnd = node.type === 'end';
  const isReferral = node.type === 'referral';

  const choose = (edge) => {
    setHistory((h) => [...h, { nodeId: current, via: edge.label || null }]);
    setCurrent(edge.to);
  };
  const back = () => {
    const last = history[history.length - 1];
    if (!last) return;
    setHistory((h) => h.slice(0, -1));
    setCurrent(last.nodeId);
  };
  const restart = () => {
    setHistory([]);
    setCurrent(startId);
  };

  const labelOf = (id) => nodeById.get(id)?.label || id;

  return (
    <div className="dc-know-fc-nav">
      <div className="dc-know-fc-crumbs">
        {history.length > 0 && <span className="dc-know-fc-crumb">{labelOf(startId)}</span>}
        {history.map((step, i) => (
          <span key={i} className="dc-know-fc-crumb-wrap">
            {step.via && <span className="dc-know-fc-crumb-via">{step.via}</span>}
            <span className="dc-know-fc-crumb">{labelOf(step.nodeId)}</span>
          </span>
        ))}
        <span className="dc-know-fc-crumb current">{node.label}</span>
      </div>

      <div className={`dc-card dc-know-fc-current${isEnd ? ' is-end' : ''}${isReferral ? ' is-referral' : ''}`}>
        <div className="dc-know-fc-current-head">
          <span className={`dc-badge dc-badge--${typeCfg.tone}`}>{typeCfg.label}</span>
          <strong className="dc-know-fc-current-label">{node.label}</strong>
        </div>
        {node.detail && <p className="dc-know-fc-current-detail">{node.detail}</p>}
        {isEnd && (
          <p className="dc-know-fc-state-note">
            <Icon name="check_circle" /> مسیر به پایان رسید.
          </p>
        )}
        {isReferral && !isEnd && (
          <p className="dc-know-fc-state-note">
            <Icon name="output" /> گام ارجاع — ادامهٔ مسیر در صورت مدل‌شدن توسط نویسنده.
          </p>
        )}
        {out.length > 0 && (
          <div className="dc-know-fc-choices">
            {out.map((edge, i) => (
              <button key={i} type="button" className="dc-btn dc-know-fc-choice" onClick={() => choose(edge)}>
                {edge.label && <span className="dc-know-fc-choice-cond">{edge.label}</span>}
                <span className="dc-know-fc-choice-target">{labelOf(edge.to)}</span>
                <Icon name="arrow_back" />
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="dc-know-fc-controls">
        <button type="button" className="dc-btn" onClick={back} disabled={history.length === 0}>
          <Icon name="undo" /> قدم قبل
        </button>
        <button type="button" className="dc-btn" onClick={restart} disabled={current === startId && history.length === 0}>
          <Icon name="restart_alt" /> شروع مجدد
        </button>
      </div>

      <details className="dc-know-fc-overview">
        <summary>نمای کلی گراف ({nodes.length} گره، {edges.length} یال)</summary>
        <ul className="dc-know-fc-overview-list">
          {nodes.map((n) => {
            const cfg = FLOWCHART_NODE_TYPES[n.type] || FLOWCHART_NODE_TYPES.action;
            const outN = outgoingOf.get(n.id) || [];
            return (
              <li key={n.id} className={n.id === current ? ' current' : ''}>
                <span className={`dc-badge dc-badge--${cfg.tone}`}>{cfg.label}</span>
                <strong>{n.label}</strong>
                {outN.length > 0 ? (
                  <span className="dc-know-fc-overview-ways">
                    {outN.map((e, i) => (
                      <span key={i}>
                        {e.label ? `${e.label} ← ` : '← '}
                        {labelOf(e.to)}
                      </span>
                    ))}
                  </span>
                ) : (
                  <span className="dc-know-fc-overview-ways muted">پایان مسیر</span>
                )}
              </li>
            );
          })}
        </ul>
      </details>
    </div>
  );
}
