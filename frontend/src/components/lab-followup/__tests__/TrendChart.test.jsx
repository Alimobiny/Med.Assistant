import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import TrendChart from '../TrendChart.jsx';

// «روند آزمایش‌ها» — نمودار روند یک آنالیت عددی. jsdom نه ResizeObserver
// دارد نه ابعاد واقعی؛ ResponsiveContainer واقعی در عرض/ارتفاع صفر هیچ
// چیزی رندر نمی‌کند. فقط همین پوشش با یک جایگزین سادهٔ هم‌قرارداد (همان
// کاری که نسخهٔ واقعی با cloneElement می‌کند) عوض می‌شود تا LineChart واقعی
// با ابعاد ثابت رندر شود؛ بقیهٔ recharts کاملاً واقعی است.

vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal();
  const { cloneElement, createElement } = await import('react');
  return {
    ...actual,
    ResponsiveContainer: ({ children }) =>
      createElement(
        'div',
        { className: 'recharts-responsive-container' },
        cloneElement(children, { width: 400, height: 220 })
      ),
  };
});

afterEach(cleanup);

const TREND = {
  title: 'FBS',
  unit: 'mg/dL',
  points: [
    { date: '2026-10-01', valueNum: 102, isAbnormal: false, refLow: 70, refHigh: 110 },
    { date: '2026-10-08', valueNum: 131, isAbnormal: true, refLow: 70, refHigh: 110 },
    { date: '2026-10-15', valueNum: 118, isAbnormal: true, refLow: 70, refHigh: 110 },
  ],
};

describe('TrendChart', () => {
  it('renders nothing when the trend has no points', () => {
    const { container } = render(<TrendChart trend={{ title: 'FBS', points: [] }} />);
    expect(container.innerHTML).toBe('');
  });

  it('renders nothing when no point carries a finite numeric value (text-only results)', () => {
    const { container } = render(
      <TrendChart
        trend={{
          title: 'کشت خون',
          points: [
            { date: '2026-10-01', valueNum: null, valueText: 'بدون رشد' },
            { date: '2026-10-08', valueNum: 'N/A', valueText: 'نامشخص' },
          ],
        }}
      />
    );
    expect(container.innerHTML).toBe('');
  });

  it('renders a real LineChart — svg surface, one series line, one dot per point', () => {
    const { container } = render(<TrendChart trend={TREND} />);
    expect(container.querySelector('.recharts-responsive-container')).toBeTruthy();
    expect(container.querySelector('svg.recharts-surface')).toBeTruthy();
    // A drawn line exists for the series…
    expect(container.querySelector('.recharts-line')).toBeTruthy();
    // …with one dot per recorded point (the custom dot renderer draws circles).
    expect(container.querySelectorAll('.recharts-line circle').length).toBe(3);
    // The reference band of the recorded range is drawn.
    expect(container.querySelector('.recharts-reference-area')).toBeTruthy();
  });
});
