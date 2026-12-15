import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { cleanup } from '@testing-library/react';
import FlowchartNavigator from '../FlowchartNavigator.jsx';

// The navigator must walk ONLY stored edges: the current card, the labeled
// choice buttons, the breadcrumb path, step-back, restart, and the distinct
// end/referral states — nothing invented along the way. Node labels appear in
// several places at once (current card, breadcrumb, overview), so matching
// queries are deliberately plural.

afterEach(cleanup);

const SECTION = {
  kind: 'flowchart',
  title: 'مسیر ارزیابی',
  nodes: [
    { id: 'start', type: 'start', label: 'شروع مسیر' },
    { id: 'ask', type: 'action', label: 'پرسش غربالگری' },
    { id: 'risk', type: 'decision', label: 'ریسک بالا؟' },
    { id: 'send', type: 'referral', label: 'ارجاع فوری' },
    { id: 'watch', type: 'action', label: 'پیگیری سرپایی' },
    { id: 'finish', type: 'end', label: 'پایان' },
  ],
  edges: [
    { from: 'start', to: 'ask' },
    { from: 'ask', to: 'risk' },
    { from: 'risk', to: 'send', label: 'بله' },
    { from: 'risk', to: 'watch', label: 'خیر' },
    { from: 'send', to: 'finish' },
    { from: 'watch', to: 'finish' },
  ],
};

const walk = (...labels) => {
  for (const label of labels) fireEvent.click(screen.getByRole('button', { name: label }));
};

describe('FlowchartNavigator', () => {
  it('opens on the start node offering only its stored outgoing edge', () => {
    render(<FlowchartNavigator section={SECTION} />);
    expect(screen.getAllByText('شروع مسیر').length).toBeGreaterThan(0);
    // One choice: the start node's single outgoing edge to «پرسش غربالگری».
    expect(screen.getByRole('button', { name: /پرسش غربالگری/ })).toBeTruthy();
    // No other node's edges leak into the choices yet.
    expect(screen.queryByRole('button', { name: /ارجاع فوری/ })).toBeNull();
  });

  it('advances along the clicked edge only', () => {
    render(<FlowchartNavigator section={SECTION} />);
    walk(/پرسش غربالگری/);
    expect(screen.getAllByText('پرسش غربالگری').length).toBeGreaterThan(0);
    // The action node continues to the decision — and only to it.
    expect(screen.queryByRole('button', { name: /پایان/ })).toBeNull();
    walk(/ریسک بالا؟/);
    expect(screen.getAllByText('ریسک بالا؟').length).toBeGreaterThan(0);
  });

  it('a decision shows every labeled outcome', () => {
    render(<FlowchartNavigator section={SECTION} />);
    walk(/پرسش غربالگری/, /ریسک بالا؟/);
    expect(screen.getAllByText('بله').length).toBeGreaterThan(0);
    expect(screen.getAllByText('خیر').length).toBeGreaterThan(0);
    walk(/ارجاع فوری/);
    expect(screen.getAllByText('ارجاع فوری').length).toBeGreaterThan(0);
  });

  it('the breadcrumb records the walked path and «قدم قبل» steps back', () => {
    render(<FlowchartNavigator section={SECTION} />);
    walk(/پرسش غربالگری/);
    // Path chips: previous node (شروع مسیر) + current (پرسش غربالگری).
    expect(screen.getAllByText('پرسش غربالگری').length).toBeGreaterThanOrEqual(2);
    walkBack();
    expect(screen.getAllByText('شروع مسیر').length).toBeGreaterThan(0);
    // Back at the start, step-back is disabled.
    expect(screen.getByRole('button', { name: /قدم قبل/ }).disabled).toBe(true);
  });

  it('restart returns to the start node', () => {
    render(<FlowchartNavigator section={SECTION} />);
    walk(/پرسش غربالگری/);
    fireEvent.click(screen.getByRole('button', { name: /شروع مجدد/ }));
    expect(screen.getAllByText('شروع مسیر').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /شروع مجدد/ }).disabled).toBe(true);
  });

  it('an end node is a completion state with no choices', () => {
    render(<FlowchartNavigator section={SECTION} />);
    walk(/پرسش غربالگری/, /ریسک بالا؟/, /خیر/); // → پیگیری سرپایی
    walk(/پایان/); // → پایان
    expect(screen.getByText(/مسیر به پایان رسید/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /شروع مسیر|ارجاع فوری/ })).toBeNull();
  });

  it('a referral node carries the distinct referral state note', () => {
    render(<FlowchartNavigator section={SECTION} />);
    walk(/پرسش غربالگری/, /ریسک بالا؟/, /بله/);
    expect(screen.getByText(/گام ارجاع/)).toBeTruthy();
    // This referral continues (modeled): its outgoing edge to پایان is offered.
    expect(screen.getByRole('button', { name: /پایان/ })).toBeTruthy();
  });

  it('the compact overview lists every node with its stored ways out', () => {
    render(<FlowchartNavigator section={SECTION} />);
    expect(screen.getByText(/نمای کلی گراف/)).toBeTruthy();
    expect(screen.getAllByText(/ریسک بالا؟/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/بله|خیر/).length).toBeGreaterThan(0);
  });

  it('renders a guarded note instead of crashing on a malformed section', () => {
    render(<FlowchartNavigator section={{ kind: 'flowchart', nodes: [], edges: [] }} />);
    expect(screen.getByText(/گراف معتبری ندارد/)).toBeTruthy();
  });
});

function walkBack() {
  fireEvent.click(screen.getByRole('button', { name: /قدم قبل/ }));
}
