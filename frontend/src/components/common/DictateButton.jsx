import { useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import './DictateButton.css';
import { useToast } from '../../context/ToastContext.jsx';
import { assistantApi } from '../../api/resources.js';
import { useAssistantStatus } from '../assistant/useAssistantStatus.js';

// «دکمهٔ дикт» — voice dictation for any clinical text field. One mic button:
// first click starts recording (getUserMedia + MediaRecorder, opus-in-webM),
// second click stops it, the audio goes to /api/assistant/transcribe (Groq
// Whisper via the assistant provider) and the returned TEXT is handed to the
// host through onText(text) — the button itself never touches the field, so
// it mounts anywhere (HpDraftModal's source textarea today).
//
// Honest-cloud disclosure (first use only): unlike the text endpoints, the
// server cannot redact RAW AUDIO before sending it out. The caption says so
// right beside the mic until it is acknowledged once; the dismissal sticks in
// localStorage and the caption never comes back. The banner-level policy
// («کم‌هویت») lives on the server; this caption is the audio-specific caveat.
//
// Availability follows useAssistantStatus (the shared module-level cache) —
// unconfigured assistant disables the mic with a tooltip, exactly like the
// other assistant controls. Busy states: pulsing stop icon while recording,
// spinner while uploading; every failure lands in the standard showError
// toast. 60-second cap: the take auto-stops so the upload stays well under
// the server's 20MB limit.

const DISCLOSE_KEY = 'dentclinic_stt_disclosed';
const MAX_MS = 60000; // 60s — the documented cap; auto-stops the recorder.
const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm'];

function pickMime() {
  if (typeof MediaRecorder === 'undefined') return '';
  for (const m of MIME_CANDIDATES) {
    if (MediaRecorder.isTypeSupported?.(m)) return m;
  }
  return '';
}

export default function DictateButton({ onText }) {
  const { showError } = useToast();
  const status = useAssistantStatus();
  const [phase, setPhase] = useState('idle'); // idle | recording | uploading
  const [disclosed, setDisclosed] = useState(() => {
    try { return localStorage.getItem(DISCLOSE_KEY) === '1'; } catch { return false; }
  });
  const recorderRef = useRef(null);
  const timerRef = useRef(null);

  const unavailable = !status || status.loading || !status.enabled;
  // During RECORDING the button stays clickable on purpose — the second click
  // is what stops the take. Only the upload phase (nothing to interrupt) and
  // an unconfigured assistant lock it.
  const disabled = unavailable || phase === 'uploading';

  // Cleanup on unmount mid-recording: stop the tracks, never leave a live mic.
  useEffect(() => () => {
    clearTimeout(timerRef.current);
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try { rec.onstop = null; rec.stop(); } catch { /* already gone */ }
      rec.stream?.getTracks().forEach((t) => t.stop());
    }
  }, []);

  const dismissDisclosure = () => {
    try { localStorage.setItem(DISCLOSE_KEY, '1'); } catch { /* private mode */ }
    setDisclosed(true);
  };

  const start = async () => {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      showError(new Error('دسترسی به میکروفون ممکن نشد؛ مجوز مرورگر را بررسی کنید.'));
      return;
    }
    const mime = pickMime();
    let rec;
    try {
      rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    } catch {
      stream.getTracks().forEach((t) => t.stop());
      showError(new Error('ضبط صدا در این مرورگر پشتیبانی نمی‌شود.'));
      return;
    }

    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
    rec.onstop = async () => {
      clearTimeout(timerRef.current);
      stream.getTracks().forEach((t) => t.stop());
      const type = (rec.mimeType || mime || 'audio/webm').split(';')[0];
      const blob = new Blob(chunks, { type });
      if (blob.size === 0) {
        setPhase('idle');
        showError(new Error('صدایی ضبط نشد؛ دوباره تلاش کنید.'));
        return;
      }
      setPhase('uploading');
      try {
        const fd = new FormData();
        fd.append('file', blob, `dictation.${type.includes('ogg') ? 'ogg' : 'webm'}`);
        const out = await assistantApi.transcribe(fd);
        onText?.(out.text);
      } catch (err) {
        showError(err);
      } finally {
        setPhase('idle');
      }
    };

    recorderRef.current = rec;
    // سقف ۶۰ ثانیه: ضبط خودکار تمام می‌شود تا فایل از سقف آپلود بیرون نزند.
    timerRef.current = setTimeout(() => {
      if (rec.state === 'recording') rec.stop();
    }, MAX_MS);
    rec.start(250); // timeslice — chunks arrive continuously, stop is cheap.
    setPhase('recording');
  };

  const click = () => {
    const rec = recorderRef.current;
    if (phase === 'recording' && rec && rec.state === 'recording') {
      rec.stop(); // second click ends the take → onstop uploads.
      return;
    }
    if (phase === 'idle') start();
  };

  const label =
    phase === 'recording' ? 'پایان ضبط (تبدیل به متن)'
      : phase === 'uploading' ? 'در حال تبدیل گفتار به متن…'
        : 'تبدیل گفتار به متن';

  return (
    <span className="dc-dictate" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <button
        type="button"
        className="dc-btn"
        onClick={click}
        disabled={disabled}
        title={
          status?.loading ? 'در حال بررسی وضعیت دستیار…'
            : status && !status.enabled ? 'دستیار هوشمند فعال نیست (کلید/مدل ارائه‌دهنده تنظیم نشده است).'
              : label
        }
        aria-label={label}
      >
        <Icon
          name={phase === 'recording' ? 'stop_circle' : 'mic'}
          className={phase === 'recording' ? 'dc-dictate-recording' : undefined}
        />
        {phase === 'uploading' && <Icon name="progress_activity" className="dc-dictate-spin" />}
        {label}
      </button>
      {!disclosed && !unavailable && (
        <small className="dc-visits-hint dc-dictate-caption">
          <Icon name="cloud_upload" /> صوت برای تبدیل به متن به سرویس ابری می‌رود
          <button type="button" className="dc-btn" style={{ padding: '2px 8px' }} onClick={dismissDisclosure}>
            متوجه شدم
          </button>
        </small>
      )}
    </span>
  );
}
