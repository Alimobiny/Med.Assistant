import { describe, it, expect } from 'vitest';
import { validateFlowchartClient } from '../flowchartValidation.js';

// Client mirror of the backend's R1–R9. The exhaustive matrix lives in the
// backend suite; here we pin the rule families the editor surfaces.

function graph(overrides = {}) {
  return {
    kind: 'flowchart',
    title: 'مسیر',
    nodes: [
      { id: 'start', type: 'start', label: 'شروع' },
      { id: 'risk', type: 'decision', label: 'ریسک؟' },
      { id: 'send', type: 'referral', label: 'ارجاع' },
      { id: 'watch', type: 'action', label: 'پیگیری' },
      { id: 'finish', type: 'end', label: 'پایان' },
    ],
    edges: [
      { from: 'start', to: 'risk' },
      { from: 'risk', to: 'send', label: 'بله' },
      { from: 'risk', to: 'watch', label: 'خیر' },
      { from: 'send', to: 'finish' },
      { from: 'watch', to: 'finish' },
    ],
    ...overrides,
  };
}

describe('validateFlowchartClient', () => {
  it('accepts a fully valid graph', () => {
    expect(validateFlowchartClient(graph())).toEqual({ ok: true });
  });

  it('accepts a terminal referral (no continuation modeled)', () => {
    const res = validateFlowchartClient({
      nodes: [
        { id: 'start', type: 'start', label: 'شروع' },
        { id: 'send', type: 'referral', label: 'ارجاع فوری' },
      ],
      edges: [{ from: 'start', to: 'send' }],
    });
    expect(res.ok).toBe(true);
  });

  it('R1: rejects non-array nodes/edges', () => {
    expect(validateFlowchartClient({ nodes: 'x', edges: [] }).ok).toBe(false);
    expect(validateFlowchartClient({ nodes: [], edges: 'x' }).ok).toBe(false);
  });

  it('R2: rejects malformed or duplicate ids', () => {
    const badFormat = graph({ nodes: [...graph().nodes.slice(1), { id: 'بد شناسه', type: 'start', label: 'شروع' }] });
    expect(validateFlowchartClient(badFormat).ok).toBe(false);
    const dup = graph({ nodes: [...graph().nodes, { id: 'start', type: 'action', label: 'تکراری' }] });
    expect(validateFlowchartClient(dup).ok).toBe(false);
  });

  it('R4: demands exactly one start', () => {
    const none = graph({ nodes: graph().nodes.filter((n) => n.type !== 'start'), edges: [{ from: 'risk', to: 'watch', label: 'بله' }] });
    expect(validateFlowchartClient(none).ok).toBe(false);
  });

  it('R5: rejects edges pointing at missing nodes', () => {
    const missing = graph({ edges: [...graph().edges.slice(0, -1), { from: 'watch', to: 'ghost' }] });
    expect(validateFlowchartClient(missing).ok).toBe(false);
  });

  it('R6: rejects a dead-end action and an end with outgoing edges', () => {
    const deadEnd = graph({
      nodes: [...graph().nodes],
      edges: [
        { from: 'start', to: 'risk' },
        { from: 'risk', to: 'send', label: 'بله' },
        { from: 'risk', to: 'watch', label: 'خیر' },
        { from: 'send', to: 'finish' },
      ],
    });
    expect(validateFlowchartClient(deadEnd).ok).toBe(false);

    const endOut = graph({ edges: [...graph().edges, { from: 'finish', to: 'start' }] });
    expect(validateFlowchartClient(endOut).ok).toBe(false);
  });

  it('R7: decision needs ≥2 labeled outcomes', () => {
    const oneWay = graph({
      edges: [
        { from: 'start', to: 'risk' },
        { from: 'risk', to: 'send', label: 'بله' },
        { from: 'send', to: 'finish' },
        { from: 'watch', to: 'finish' },
      ],
    });
    expect(validateFlowchartClient(oneWay).ok).toBe(false);

    const unlabeled = graph({
      edges: [
        { from: 'start', to: 'risk' },
        { from: 'risk', to: 'send' },
        { from: 'risk', to: 'watch', label: 'خیر' },
        { from: 'send', to: 'finish' },
        { from: 'watch', to: 'finish' },
      ],
    });
    expect(validateFlowchartClient(unlabeled).ok).toBe(false);
  });

  it('R8: rejects unreachable nodes', () => {
    const island = graph({ nodes: [...graph().nodes, { id: 'island', type: 'end', label: 'جزیره' }] });
    expect(validateFlowchartClient(island).ok).toBe(false);
  });

  it('R9: rejects self-loops and multi-node cycles outright', () => {
    const selfLoop = graph({
      edges: [...graph().edges, { from: 'watch', to: 'watch', label: 'تکرار' }],
    });
    expect(validateFlowchartClient(selfLoop).ok).toBe(false);

    const cycle = graph({
      edges: [
        ...graph().edges.filter((e) => e.from !== 'start'),
        { from: 'start', to: 'risk' },
        { from: 'watch', to: 'risk', label: 'بازارزیابی' },
      ],
    });
    expect(validateFlowchartClient(cycle).ok).toBe(false);
  });
});
