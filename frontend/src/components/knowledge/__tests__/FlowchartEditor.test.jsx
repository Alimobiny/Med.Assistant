import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { cleanup } from '@testing-library/react';
import FlowchartEditor from '../FlowchartEditor.jsx';

// Basic editor behavior: it renders the graph's nodes/edges, reports every
// mutation upward through onPatch, remaps edges when a node id is renamed,
// drops a deleted node's edges, and surfaces the client mirror's verdict.

afterEach(cleanup);

const SECTION = {
  kind: 'flowchart',
  title: 'مسیر',
  nodes: [
    { id: 'start', type: 'start', label: 'شروع' },
    { id: 'finish', type: 'end', label: 'پایان' },
  ],
  edges: [{ from: 'start', to: 'finish' }],
};

function renderEditor(section = SECTION) {
  const onPatch = vi.fn();
  render(<FlowchartEditor section={section} onPatch={onPatch} />);
  return { onPatch };
}

describe('FlowchartEditor', () => {
  it('renders the nodes and edges of the section', () => {
    renderEditor();
    expect(screen.getAllByDisplayValue('start').length).toBeGreaterThan(0);
    expect(screen.getAllByDisplayValue('finish').length).toBeGreaterThan(0);
    expect(screen.getAllByDisplayValue('شروع').length).toBeGreaterThan(0);
    expect(screen.getAllByDisplayValue('پایان').length).toBeGreaterThan(0);
    expect(screen.getByText(/گره‌ها \(2\)/)).toBeTruthy();
    expect(screen.getByText(/یال‌ها \(1\)/)).toBeTruthy();
  });

  it('reports a label edit upward via onPatch', () => {
    const { onPatch } = renderEditor();
    // Label inputs are identified by their placeholder (select elements share
    // the display value «شروع» with the label input).
    const labelInput = screen.getAllByPlaceholderText('برچسب گره (الزامی)')[0];
    fireEvent.change(labelInput, { target: { value: 'ورود بیمار' } });
    expect(onPatch).toHaveBeenCalledWith({
      nodes: [
        { id: 'start', type: 'start', label: 'ورود بیمار' },
        { id: 'finish', type: 'end', label: 'پایان' },
      ],
    });
  });

  it('renaming a node id remaps the edges that referenced it', () => {
    const { onPatch } = renderEditor();
    const idInput = screen.getByDisplayValue('start');
    fireEvent.change(idInput, { target: { value: 'entry' } });
    const nodesCall = onPatch.mock.calls.find((c) => c[0].nodes)[0].nodes;
    const edgesCall = onPatch.mock.calls.find((c) => c[0].edges)[0].edges;
    expect(nodesCall[0].id).toBe('entry');
    expect(edgesCall).toEqual([{ from: 'entry', to: 'finish' }]);
  });

  it('deleting a node removes its edges too', () => {
    const { onPatch } = renderEditor();
    // Delete buttons carry the title «حذف گره» — one per node; take the first.
    const del = screen.getAllByTitle('حذف گره')[0];
    fireEvent.click(del);
    const nodesCall = onPatch.mock.calls.filter((c) => c[0].nodes).at(-1)[0].nodes;
    const edgesCall = onPatch.mock.calls.filter((c) => c[0].edges).at(-1)[0].edges;
    expect(nodesCall).toEqual([{ id: 'finish', type: 'end', label: 'پایان' }]);
    expect(edgesCall).toEqual([]);
  });

  it('shows the valid-graph status for a sound graph', () => {
    renderEditor();
    expect(screen.getByText(/گراف معتبر است/)).toBeTruthy();
  });

  it('surfaces the client mirror error for an invalid graph', () => {
    renderEditor({
      kind: 'flowchart',
      nodes: [
        { id: 'start', type: 'start', label: 'شروع' },
        { id: 'other', type: 'action', label: 'بد یال' },
      ],
      edges: [], // action with no outgoing edge → R6 error
    });
    expect(screen.getByText(/یال خروجی ندارد/)).toBeTruthy();
  });
});
