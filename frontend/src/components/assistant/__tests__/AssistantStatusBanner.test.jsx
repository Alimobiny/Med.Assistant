import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import AssistantStatusBanner from '../AssistantStatusBanner.jsx';
import { resetAssistantStatus } from '../useAssistantStatus.js';

// بنر شفافیت دستیار — سه حالت صادقانه: در حال بررسی (هیچ)، غیرفعال (راهنمای
// فعال‌سازی + اطمینان اینکه بقیهٔ برنامه کار می‌کند)، فعال (مدل/میزبان +
// تعهد حذف هویت پیش از ارسال). هوک واقعی با assistantApi ساختگی اجرا می‌شود؛
// کش/inflight ماژول‌سطحی هوک با ریست کردن و بستن وعده‌ها بین تست‌ها خنثی می‌شود.

const { assistantApi } = vi.hoisted(() => ({
  assistantApi: { status: vi.fn() },
}));

vi.mock('../../../api/resources.js', () => ({ assistantApi }));

beforeEach(() => {
  resetAssistantStatus();
  assistantApi.status.mockReset();
});

afterEach(cleanup);

describe('AssistantStatusBanner', () => {
  it('renders nothing while the status request is still in flight, then flips once it lands', async () => {
    let resolveStatus;
    assistantApi.status.mockReturnValue(new Promise((r) => { resolveStatus = r; }));
    const { container } = render(<AssistantStatusBanner />);
    expect(container.innerHTML).toBe('');
    // Resolve (so the hook's module-level inflight promise settles before the
    // next test) and watch the banner appear.
    resolveStatus({ enabled: true, model: 'gpt-4o-mini', providerHost: 'api.openai.com', configError: '' });
    expect(await screen.findByText(/دستیار فعال است/)).toBeTruthy();
  });

  it('unconfigured provider → guidance, env var names, and the local-first reassurance', async () => {
    assistantApi.status.mockResolvedValue({ enabled: false, model: '', providerHost: '', configError: '' });
    render(<AssistantStatusBanner />);
    expect(await screen.findByText(/دستیار هوشمند فعال نیست/)).toBeTruthy();
    // The fix is named, not vague: the three deployment env vars.
    expect(screen.getByText(/ASSISTANT_LLM_BASE_URL و ASSISTANT_LLM_MODEL و ASSISTANT_LLM_API_KEY/)).toBeTruthy();
    // Not-configured (vs broken config) is the honest default reason.
    expect(screen.getByText(/کلید\/مدل ارائه‌دهنده تنظیم نشده است/)).toBeTruthy();
    expect(screen.getByText(/سایر بخش‌های برنامه بدون دستیار کامل کار می‌کنند/)).toBeTruthy();
  });

  it('a malformed provider URL is reported as a config error, not a missing key', async () => {
    assistantApi.status.mockResolvedValue({ enabled: false, model: 'm', providerHost: '', configError: 'invalid_url' });
    render(<AssistantStatusBanner />);
    expect(await screen.findByText(/پیکربندی ارائه‌دهنده نادرست است/)).toBeTruthy();
    expect(screen.queryByText(/کلید\/مدل ارائه‌دهنده تنظیم نشده است/)).toBeNull();
  });

  it('a failed status request fails safe: the banner reports the assistant as off', async () => {
    assistantApi.status.mockRejectedValue(new Error('network down'));
    render(<AssistantStatusBanner />);
    expect(await screen.findByText(/دستیار هوشمند فعال نیست/)).toBeTruthy();
    expect(screen.getByText(/سایر بخش‌های برنامه بدون دستیار کامل کار می‌کنند/)).toBeTruthy();
  });

  it('enabled → names the model and host and promises deidentification before sending', async () => {
    assistantApi.status.mockResolvedValue({ enabled: true, model: 'gpt-4o-mini', providerHost: 'api.openai.com', configError: '' });
    render(<AssistantStatusBanner />);
    expect(await screen.findByText(/دستیار فعال است \(مدل gpt-4o-mini · api\.openai\.com\)/)).toBeTruthy();
    // The privacy promise (honest, post-audit 2026-11-01): what IS stripped
    // (phones/national codes/emails/the chosen patient's name) and what may
    // still leave (addresses, other document details).
    expect(screen.getByText(/پیش از ارسال، شماره‌های تماس\/کد ملی\/ایمیل و نام بیمارِ انتخاب‌شده به‌صورت خودکار حذف می‌شود/)).toBeTruthy();
    expect(screen.getByText(/نشانی و دیگر جزئیات سند ممکن است ارسال شود/)).toBeTruthy();
    // And the answers stay suggestions, not decisions.
    expect(screen.getByText(/پاسخ‌ها «پیشنهاد» هستند و تصمیم نهایی با شماست/)).toBeTruthy();
  });
});
