import { useState } from 'react';
import { Link } from 'react-router-dom';
import { assistantApi } from '../../api/resources.js';
import { useToast } from '../../context/ToastContext.jsx';
import Icon from '../common/Icon.jsx';
import { useAssistantStatus } from './useAssistantStatus.js';

// «بپرس از کتابخانه‌ات» — سوال بالینی می‌گیرد، از کتابچهٔ دانشِ شخصی پزشک
// بازیابی می‌کند و پاسخ با ارجاع به همان آیتم‌ها/منابع می‌دهد. اگر پاسخ در
// منابع نباشد صادقانه می‌گوید (missing). چیزی ذخیره/تغییر نمی‌کند.

export default function KnowledgeAskBox() {
  const { showError } = useToast();
  const status = useAssistantStatus();
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState(null);
  const [busy, setBusy] = useState(false);

  const disabled = !status || status.loading || !status.enabled;

  const ask = async () => {
    const q = question.trim();
    if (q.length < 3) return;
    setBusy(true);
    setAnswer(null);
    try {
      setAnswer(await assistantApi.knowledgeAsk(q));
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dc-card" style={{ padding: 12, marginBottom: 16 }}>
      <strong><Icon name="contact_support" /> بپرس از کتابخانهٔ دانش خودت</strong>
      <p className="dc-visits-hint" style={{ marginTop: 4 }}>
        پاسخ فقط از مطالب و منابعِ ثبت‌شدهٔ خودِ شما ساخته می‌شود و با ارجاع به همان‌ها می‌آید.
        {!status.loading && !status.enabled && ' (دستیار فعال نیست — کلید ارائه‌دهنده تنظیم نشده است.)'}
      </p>
      <div style={{ display: 'flex', gap: 8 }}>
        <input
          className="dc-input"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !disabled && !busy && ask()}
          placeholder="مثلاً: معیار شروع درمان فشار خون در دیابت؟"
          disabled={disabled}
        />
        <button className="dc-btn dc-btn--primary" onClick={ask} disabled={disabled || busy}>
          {busy ? '…' : 'بپرس'}
        </button>
      </div>

      {answer && (
        <div style={{ marginTop: 10 }}>
          {answer.answer ? (
            <>
              <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{answer.answer}</p>
              {answer.citations?.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                  {answer.citations.map((c, i) => (
                    <Link key={i} className="dc-badge dc-badge--info" to={`/knowledge/${c.itemId}`} title={(c.sources || []).join('؛ ')}>
                      <Icon name="menu_book" /> {c.title}
                    </Link>
                  ))}
                </div>
              )}
            </>
          ) : (
            <p className="dc-empty">{answer.missing || 'پاسخی یافت نشد.'}</p>
          )}
          {answer.answer && answer.missing && <p className="dc-visits-hint">محدودیت: {answer.missing}</p>}
        </div>
      )}
    </div>
  );
}
