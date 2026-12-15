import { useRef, useState } from 'react';
import { authApi } from '../../api/resources.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import Avatar from '../common/Avatar.jsx';
import Icon from '../common/Icon.jsx';
import './ProfileScreen.css';

// A dedicated, centered "hero" profile page: nothing but the user's identity —
// a large avatar and their display name — laid out for visual appeal.
export default function ProfileScreen() {
  const { user, updateUser } = useAuth();
  const { showToast, showError } = useToast();
  const [name, setName] = useState(user?.name || '');
  const [editing, setEditing] = useState(false);
  const [savingName, setSavingName] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef(null);

  const nameChanged = name.trim() && name.trim() !== user?.name;
  const role = user?.roleLabel || user?.role;

  const saveName = async (e) => {
    e.preventDefault();
    if (!nameChanged) { setEditing(false); return; }
    setSavingName(true);
    try {
      const data = await authApi.updateProfile(name.trim());
      updateUser(data.user);
      showToast('نام نمایشی به‌روزرسانی شد');
      setEditing(false);
    } catch (err) {
      showError(err);
    } finally {
      setSavingName(false);
    }
  };

  const pickAvatar = () => fileInputRef.current?.click();

  const onAvatarSelected = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      showError({ message: 'حجم تصویر باید کمتر از ۲ مگابایت باشد.' });
      return;
    }
    setUploading(true);
    try {
      const data = await authApi.uploadAvatar(file);
      updateUser(data.user);
      showToast('تصویر پروفایل به‌روزرسانی شد');
    } catch (err) {
      showError(err);
    } finally {
      setUploading(false);
    }
  };

  const removeAvatar = async () => {
    setUploading(true);
    try {
      const data = await authApi.removeAvatar();
      updateUser(data.user);
      showToast('تصویر پروفایل حذف شد');
    } catch (err) {
      showError(err);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="dc-profile-page">
      <section className="dc-card dc-profile-hero">
        <div className="dc-profile-banner" aria-hidden="true">
          <span className="dc-profile-orb o1" />
          <span className="dc-profile-orb o2" />
        </div>

        <div className="dc-profile-avatar-wrap">
          <div className="dc-profile-avatar-ring">
            <Avatar name={user?.name} seed={user?.colorId} src={user?.avatarUrl} size={140} />
          </div>
          <button
            type="button"
            className="dc-profile-avatar-edit"
            onClick={pickAvatar}
            disabled={uploading}
            aria-label={user?.avatarUrl ? 'تغییر تصویر پروفایل' : 'افزودن تصویر پروفایل'}
            title={user?.avatarUrl ? 'تغییر تصویر' : 'افزودن تصویر'}
          >
            <Icon name="photo_camera" />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            onChange={onAvatarSelected}
          />
        </div>

        {!editing ? (
          <div className="dc-profile-identity">
            <div className="dc-profile-name-row">
              <h2>{user?.name}</h2>
              <button
                type="button"
                className="dc-btn-icon dc-btn-icon--sm"
                onClick={() => { setName(user?.name || ''); setEditing(true); }}
                aria-label="ویرایش نام نمایشی"
                title="ویرایش نام نمایشی"
              >
                <Icon name="edit" />
              </button>
            </div>
            <span className="dc-profile-role"><Icon name="badge" />{role}</span>
          </div>
        ) : (
          <form className="dc-profile-edit" onSubmit={saveName}>
            <input
              className="dc-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="نام نمایشی"
              autoFocus
            />
            <div className="dc-profile-edit-actions">
              <button type="submit" className="dc-btn dc-btn--primary" disabled={!nameChanged || savingName}>
                ذخیره
              </button>
              <button type="button" className="dc-btn" onClick={() => { setName(user?.name || ''); setEditing(false); }}>
                انصراف
              </button>
            </div>
          </form>
        )}

        <div className="dc-profile-info">
          {user?.username && (
            <div className="dc-profile-info-item">
              <span className="dc-profile-info-icon"><Icon name="alternate_email" /></span>
              <div className="dc-profile-info-text">
                <span>نام کاربری</span>
                <strong dir="ltr">{user.username}</strong>
              </div>
            </div>
          )}
          <div className="dc-profile-info-item">
            <span className="dc-profile-info-icon"><Icon name="verified_user" /></span>
            <div className="dc-profile-info-text">
              <span>وضعیت حساب</span>
              <strong className="dc-profile-status">فعال</strong>
            </div>
          </div>
        </div>

        {user?.levelLabel && (
          <p className="dc-profile-level">
            <Icon name="shield_person" /> {user.levelLabel}
          </p>
        )}

        {user?.avatarUrl && (
          <button type="button" className="dc-profile-remove" onClick={removeAvatar} disabled={uploading}>
            <Icon name="delete" /> حذف تصویر پروفایل
          </button>
        )}
      </section>
    </div>
  );
}
