import Icon from '../common/Icon.jsx';
import { useAssistantStatus } from './useAssistantStatus.js';

// بنر شفافیت دستیار — کنار هر ورودی دستیار می‌نشیند و سه چیز را صادقانه
// می‌گوید: فعال/غیرفعال، با چه مدلی، و اینکه هویت بیمار قبل از ارسال حذف
// می‌شود. غیرفعال بودن عیب نیست — حالت local-first بدون کلید است و بقیهٔ
// برنامه کاملاً کار می‌کند.

export default function AssistantStatusBanner() {
  const status = useAssistantStatus();
  if (status.loading) return null;

  if (!status.enabled) {
    return (
      <p className="dc-visits-hint">
        <Icon name="cloud_off" /> دستیار هوشمند فعال نیست
        {status.configError ? ' (پیکربندی ارائه‌دهنده نادرست است)' : ' (کلید/مدل ارائه‌دهنده تنظیم نشده است)'}.
        سایر بخش‌های برنامه بدون دستیار کامل کار می‌کنند. برای فعال‌سازی، در تنظیمات استقرار
        ASSISTANT_LLM_BASE_URL و ASSISTANT_LLM_MODEL و ASSISTANT_LLM_API_KEY را تعیین کنید.
      </p>
    );
  }
  return (
    <p className="dc-visits-hint">
      <Icon name="auto_awesome" /> دستیار فعال است (مدل {status.model} · {status.providerHost}).
      پیش از ارسال، شماره‌های تماس/کد ملی/ایمیل و نام بیمارِ انتخاب‌شده به‌صورت خودکار حذف می‌شود؛
      نشانی و دیگر جزئیات سند ممکن است ارسال شود.
      پاسخ‌ها «پیشنهاد» هستند و تصمیم نهایی با شماست.
    </p>
  );
}
