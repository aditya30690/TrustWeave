import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTheme } from '../theme/theme';
import { useAuth } from '../auth/authContextValue.js';
import { updateProfile, changePassword } from '../api/auth.js';
import {
  getAvatar,
  saveAvatar,
  removeAvatar,
} from '../utils/avatarStorage.js';
import './Verify.css'; // shared page shell, tokens and buttons
import './Profile.css';
import AppTopbar from '../features/AppTopbar.jsx';
import '../features/features.css';

// My Profile (/profile): a read-only view of the signed-in user's account.
//
// Everything shown comes from the shared sign-in state (useAuth), which is filled by GET /api/auth/me. That response
// carries name, email and created_at, so those are the only details shown. The name can be edited here (PATCH
// /api/auth/me through updateProfile); the email stays read-only.

// Inline because Profile.css is not changed by this feature. The --pc-* colours come from .profile__card.
const EDIT_FIELD_STYLE = {
  display: 'block',
  width: '100%',
  marginTop: '0.4rem',
  padding: '0.65rem 0.85rem',
  border: '1px solid var(--pc-line)',
  borderRadius: '0.7rem',
  background: 'rgba(255, 255, 255, 0.05)',
  color: 'inherit',
  font: 'inherit',
};

function formatJoined(iso) {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}




function Avatar({ url, onPhotoChange, onPhotoRemove }) {
  const [failedUrl, setFailedUrl] = useState(null); // a new photo address clears the failure by itself
  const failed = failedUrl !== null && failedUrl === url;
  const [menuOpen, setMenuOpen] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState('');

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const fileInput = useRef(null);

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;

    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  };

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const openCamera = async () => {
    setMenuOpen(false);
    setCameraError('');

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera is not supported. Use HTTPS or localhost.');
      setCameraOpen(true);
      return;
    }

    setCameraOpen(true);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user' },
        audio: false,
      });

      streamRef.current = stream;

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
    } catch (error) {
      console.error('Camera access failed:', error);
      setCameraError(
        error.name === 'NotAllowedError'
          ? 'Please allow camera permission in your browser.'
          : 'Unable to open the camera. Check that your camera is connected.'
      );
    }
  };

  const closeCamera = () => {
    stopCamera();
    setCameraOpen(false);
    setCameraError('');
  };

  const capturePhoto = () => {
    const video = videoRef.current;

    if (!video || !video.videoWidth) {
      setCameraError('Camera is not ready yet. Please wait.');
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;

    const context = canvas.getContext('2d');
    context.drawImage(video, 0, 0);

    canvas.toBlob((blob) => {
      if (!blob) {
        setCameraError('Unable to capture photo. Please try again.');
        return;
      }

      const file = new File(
        [blob],
        'trustweave-profile.jpg',
        { type: 'image/jpeg' }
      );

      onPhotoChange(file);
      closeCamera();
    }, 'image/jpeg', 0.9);
  };

  return (
    <div className="profile__avatar-wrap">
      <span className="profile__avatar" aria-hidden="true">
        {url && !failed ? (
          <img src={url} alt="" onError={() => setFailedUrl(url)} />
        ) : (
          <svg viewBox="0 0 24 24" width="44" height="44"
            fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="12" cy="8" r="3.5" />
            <path d="M5 20c0-3.6 3.1-6 7-6s7 2.4 7 6" />
          </svg>
        )}
      </span>

<button
  type="button"
  className="profile__photo-edit"
  aria-label="Edit profile photo"
  title="Edit profile photo"
  onClick={() => setMenuOpen((open) => !open)}
>
  <svg
    viewBox="0 0 24 24"
    width="17"
    height="17"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4Z" />
  </svg>
</button>

      {menuOpen && (
        <div className="profile__photo-menu">
          <button type="button" onClick={openCamera}>
            Take a photo
          </button>

          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              fileInput.current?.click();
            }}
          >
            Choose photo
          </button>

          {url && (
            <button
              type="button"
              className="profile__photo-remove"
              onClick={() => {
                setMenuOpen(false);
                onPhotoRemove();
              }}
            >
              Remove photo
            </button>
          )}
        </div>
      )}

      <input
        ref={fileInput}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        hidden
        onChange={(event) => {
          onPhotoChange(event.target.files?.[0]);
          event.target.value = '';
        }}
      />

      {cameraOpen && (
        <div
          style={{
  position: 'fixed',
  inset: 0,
  zIndex: 999999,
  background: '#000',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '16px',
  boxSizing: 'border-box',
}}
        >
          <div style={{
  width: '100%',
  height: '100%',
  maxWidth: '900px',
  display: 'flex',
  flexDirection: 'column',
  justifyContent: 'space-between',
  padding: '16px',
  boxSizing: 'border-box',
  color: 'white',
  textAlign: 'center',
}}>
            <h3>Take Profile Photo</h3>

            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              style={{
  width: '100%',
  flex: 1,
  minHeight: 0,
  objectFit: 'contain',
  borderRadius: '12px',
  background: '#111',
}}
            />

            {cameraError && (
              <p role="alert" style={{ color: '#ff9999' }}>
                {cameraError}
              </p>
            )}

            <div style={{
  display: 'flex',
  justifyContent: 'center',
  alignItems: 'center',
  gap: '15px',
  padding: '16px 0',
  flexShrink: 0,
}}>
<button
  type="button"
  onClick={capturePhoto}
  disabled={!!cameraError}
  style={{
    padding: '12px 20px',
    borderRadius: '8px',
    border: 'none',
    background: '#10b981',
    color: '#ffffff',
    fontWeight: '600',
    cursor: 'pointer',
  }}
>
  Capture Photo
</button>

<button
  type="button"
  onClick={closeCamera}
  style={{
    padding: '12px 20px',
    borderRadius: '8px',
    border: '1px solid #64748b',
    background: '#374151',
    color: '#ffffff',
    fontWeight: '600',
    cursor: 'pointer',
  }}
>
  Cancel
</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


// Preview of a photo that has been chosen but not saved yet. One object URL per file, released again when the file
// changes or the preview closes (creating it inline in the markup made a new, never-released URL on every render).
function PendingPhotoPreview({ file, alt, style }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    // Syncing with a browser resource (the object URL), which must be created and released in the effect.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  return url ? <img src={url} alt={alt} style={style} /> : null;
}

function Header() {
  return <AppTopbar />;
}

export default function Profile() {
  const { theme } = useTheme();
  const { status, user, error, refresh } = useAuth();

  const name = user && typeof user.name === 'string' && user.name.trim() ? user.name.trim() : 'Not available';
  const email = user && typeof user.email === 'string' && user.email ? user.email : 'Not available';
  const joined = user ? formatJoined(user.created_at) : null;
const [photoPreview, setPhotoPreview] = useState('');
const [pendingPhoto, setPendingPhoto] = useState(null);
const [photoSaving, setPhotoSaving] = useState(false);
const [photoError, setPhotoError] = useState('');



useEffect(() => {
  let active = true;
  let objectUrl = '';

  const loadSavedPhoto = async () => {
    try {
      const file = await getAvatar();

      if (active && file) {
        objectUrl = URL.createObjectURL(file);
        setPhotoPreview(objectUrl);
      }
    } catch (error) {
      console.error('Unable to load saved profile photo:', error);
    }
  };

  loadSavedPhoto();

  return () => {
    active = false;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  };
}, []);


const handlePhotoChange = (file) => {
  if (!file) return;

  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    setPhotoError('Please select a JPG, PNG or WebP image.');
    return;
  }

  if (file.size > 5 * 1024 * 1024) {
    setPhotoError('Photo must be smaller than 5 MB.');
    return;
  }

  setPhotoError('');
  setPendingPhoto(file);
};

const handlePhotoSave = async () => {
  if (!pendingPhoto || photoSaving) return;

  setPhotoSaving(true);
  setPhotoError('');

  try {
    await saveAvatar(pendingPhoto);

    const newPreview = URL.createObjectURL(pendingPhoto);
    setPhotoPreview((previous) => {
      if (previous.startsWith('blob:')) {
        URL.revokeObjectURL(previous);
      }
      return newPreview;
    });

    setPendingPhoto(null);
  } catch (error) {
    console.error('Unable to save profile photo:', error);
    setPhotoError('Unable to save your photo. Please try again.');
  } finally {
    setPhotoSaving(false);
  }
};

const handlePhotoCancel = () => {
  setPendingPhoto(null);
  setPhotoError('');
};

const handlePhotoRemove = async () => {
  try {
    await removeAvatar();

    setPhotoPreview((previous) => {
      if (previous.startsWith('blob:')) {
        URL.revokeObjectURL(previous);
      }
      return '';
    });

    setPendingPhoto(null);
    setPhotoError('');
  } catch (error) {
    console.error('Unable to remove profile photo:', error);
    setPhotoError('Unable to remove your photo. Please try again.');
  }
};

 

  // Edit name. Only the name can be changed; the email stays read-only.
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [saved, setSaved] = useState(false);
  const nameInput = useRef(null);
  const mounted = useRef(true);

  // Change Password
const [currentPassword, setCurrentPassword] = useState('');
const [newPassword, setNewPassword] = useState('');
const [confirmPassword, setConfirmPassword] = useState('');
const [passwordSaving, setPasswordSaving] = useState(false);
const [passwordError, setPasswordError] = useState('');
const [passwordSuccess, setPasswordSuccess] = useState('');
const [showPasswordForm, setShowPasswordForm] = useState(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (editing) nameInput.current?.focus();
  }, [editing]);

  const startEditing = () => {
    setDraft(user && typeof user.name === 'string' ? user.name.trim() : '');
    setProblem('');
    setSaved(false);
    setEditing(true);
  };

  const cancelEditing = () => {
    if (saving) return;
    setEditing(false);
    setProblem('');
  };

  const saveName = async (event) => {
    event.preventDefault();
    if (saving) return;

    // The server trims and collapses spaces too; this is only to give a clear message before sending.
    const cleaned = draft.trim().replace(/\s+/g, ' ');
    if (!cleaned) {
      setProblem('Name cannot be empty.');
      return;
    }
    if (cleaned.length < 2 || cleaned.length > 80) {
      setProblem('Name must be 2 to 80 characters.');
      return;
    }
    if (cleaned === name) {
      // Nothing changed, so there is nothing to send.
      setEditing(false);
      setProblem('');
      return;
    }

    setSaving(true);
    setProblem('');
    const result = await updateProfile({ name: cleaned });
    if (!mounted.current) return;

    if (result.ok) {
      await refresh();
      if (!mounted.current) return;
      setSaving(false);
      setEditing(false);
      setSaved(true);
      return;
    }

    if (result.kind === 'unauthenticated') {
      refresh(); // the session ended: the shared state moves to signed out
    }
    setProblem((result.fieldErrors && result.fieldErrors.name) || result.message);
    setSaving(false);
  };


const handleChangePassword = async (event) => {
  event.preventDefault();

  setPasswordError('');
  setPasswordSuccess('');

  if (newPassword !== confirmPassword) {
    setPasswordError('New passwords do not match.');
    return;
  }

  if (newPassword.length < 10 || newPassword.length > 128) {
    setPasswordError('Password must be between 10 and 128 characters.');
    return;
  }

  if (!/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword)) {
    setPasswordError('Password must contain both letters and numbers.');
    return;
  }

  if (currentPassword === newPassword) {
    setPasswordError('New password must be different from your current password.');
    return;
  }

  setPasswordSaving(true);

  const result = await changePassword({
    current_password: currentPassword,
    new_password: newPassword,
  });

  setPasswordSaving(false);

  if (!result.ok) {
    setPasswordError(result.message || 'Unable to change password.');
    return;
  }

  setCurrentPassword('');
  setNewPassword('');
  setConfirmPassword('');
  setPasswordSuccess(result.message);
};


  return (
    <div className="verify" data-theme={theme}>
      <div className="verify__shell">
        <Header />

        <section className="verify__hero">
          <h1 className="verify__title">My Profile</h1>
          <p className="verify__lede">The account details TrustWeave holds for you. You can change your name; your email is read-only.</p>
        </section>

        {status === 'loading' && (
          <p className="verify__message verify__message--info" role="status">Loading your profile…</p>
        )}

        {status === 'anonymous' && (
          <div className="verify__message verify__message--info" role="status">
            <p className="profile__state-title">Log in to see your profile</p>
            <p>Your profile is private to your account.</p>
            <Link className="verify__btn verify__btn--primary" to="/login">Log in</Link>
          </div>
        )}

        {(status === 'error' || (status !== 'loading' && status !== 'anonymous' && !user)) && (
          <div className="verify__message verify__message--error" role="alert">
            <p className="profile__state-title">Your profile could not be loaded</p>
            <p>{error || 'The TrustWeave server did not answer. Check that the backend is running.'}</p>
            <button type="button" className="verify__btn" onClick={refresh}>Try again</button>
          </div>
        )}

        {status === 'authenticated' && user && (
          <>
            {error && (
              <p className="verify__message verify__message--warn" role="status">
                Your details could not be refreshed just now, so the last known details are shown. {error}
              </p>
            )}
            <section className="profile__card" aria-labelledby="profile-name">
              <div className="profile__identity">
                <Avatar
  url={photoPreview}
  onPhotoChange={handlePhotoChange}
  onPhotoRemove={handlePhotoRemove}
/>
{pendingPhoto && (
  <div style={{ marginTop: '15px' }}>
    <p>Preview your new profile photo</p>

    <PendingPhotoPreview
      file={pendingPhoto}
      alt="New profile preview"
      style={{
        width: '100px',
        height: '100px',
        borderRadius: '50%',
        objectFit: 'cover',
      }}
    />

    {photoError && <p role="alert">{photoError}</p>}

    <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
      <button
        type="button"
        className="verify__btn verify__btn--primary"
        onClick={handlePhotoSave}
        disabled={photoSaving}
      >
        {photoSaving ? 'Saving...' : 'Save Photo'}
      </button>

      <button
        type="button"
        className="verify__btn"
        onClick={handlePhotoCancel}
        disabled={photoSaving}
      >
        Cancel
      </button>
    </div>
  </div>
)}
                <div className="profile__who">
                  <h2 className="profile__name" id="profile-name">{name}</h2>
                  <p className="profile__email">{email}</p>
                  {user.is_email_verified ? (
  <span className="profile__verified">
    ✓ Email verified
  </span>
) : (
  <span className="profile__unverified">
    ⚠ Email not verified
  </span>
)}
                </div>
              </div>

              <dl className="profile__facts">
                <div className="profile__fact">
                  <dt>Name</dt>
                  <dd>{name}</dd>
                </div>
                <div className="profile__fact">
                  <dt>Email</dt>
                  <dd>{email}</dd>
                </div>
                <div className="profile__fact">
                  <dt>Member since</dt>
                  <dd>{joined ? <time dateTime={user.created_at}>{joined}</time> : 'Not available'}</dd>
                </div>
              </dl>

              {saved && !editing && (
                <p className="verify__message verify__message--info" role="status">Your name has been updated.</p>
              )}

              {editing ? (
                <form onSubmit={saveName} noValidate style={{ marginTop: '1.2rem' }}>
                  <label htmlFor="profile-edit-name">Name</label>
                  <input
                    id="profile-edit-name"
                    ref={nameInput}
                    type="text"
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    maxLength={80}
                    autoComplete="name"
                    disabled={saving}
                    aria-invalid={problem ? 'true' : 'false'}
                    aria-describedby={problem ? 'profile-edit-problem' : undefined}
                    style={EDIT_FIELD_STYLE}
                  />
                  {problem && (
                    <p id="profile-edit-problem" role="alert" style={{ margin: '0.5rem 0 0', color: '#ff9a9a' }}>{problem}</p>
                  )}
                  {saving && <p role="status" style={{ margin: '0.5rem 0 0' }}>Saving your changes…</p>}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', marginTop: '1rem' }}>
                    <button type="submit" className="verify__btn verify__btn--primary" disabled={saving}>
                      {saving ? 'Saving…' : 'Save Changes'}
                    </button>
                    <button type="button" className="verify__btn" onClick={cancelEditing} disabled={saving}>
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <button type="button" className="verify__btn" onClick={startEditing} style={{ marginTop: '1.2rem' }}>
                  Edit Profile
                </button>
              )}
            </section>

             

            {/* Security Center */}
            <section
              className="profile__card"
              aria-labelledby="security-center-title"
              style={{ marginTop: '1.5rem' }}
            >
              <h2 id="security-center-title">Security Center</h2>
              <p>Keep your TrustWeave account secure by updating your password regularly.</p>
              <p>
                Passkeys (Windows Hello, Android, iPhone), two-factor authentication, recovery codes and active sessions
                are managed in the Security Center.{' '}
                <Link to="/security#sc-passkeys">Add or manage passkeys &rarr;</Link>
              </p>

              <button
  type="button"
  className="verify__btn"
  onClick={() => {
    setShowPasswordForm((previous) => !previous);
    setPasswordError('');
    setPasswordSuccess('');
  }}
  style={{ marginTop: '1.2rem' }}
>
  {showPasswordForm ? 'Cancel' : 'Change Password'}
</button>
              {showPasswordForm && (
              <form onSubmit={handleChangePassword} noValidate>
                <div style={{ marginTop: '1rem' }}>
                  <label htmlFor="current-password">Current Password</label>
                  <input
                    id="current-password"
                    type="password"
                    value={currentPassword}
                    onChange={(event) => setCurrentPassword(event.target.value)}
                    autoComplete="current-password"
                    maxLength={128}
                    required
                    disabled={passwordSaving}
                    style={EDIT_FIELD_STYLE}
                  />
                </div>

                <div style={{ marginTop: '1rem' }}>
                  <label htmlFor="new-password">New Password</label>
                  <input
                    id="new-password"
                    type="password"
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                    autoComplete="new-password"
                    minLength={10}
                    maxLength={128}
                    required
                    disabled={passwordSaving}
                    style={EDIT_FIELD_STYLE}
                  />
                </div>

                <div style={{ marginTop: '1rem' }}>
                  <label htmlFor="confirm-password">Confirm New Password</label>
                  <input
                    id="confirm-password"
                    type="password"
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    autoComplete="new-password"
                    maxLength={128}
                    required
                    disabled={passwordSaving}
                    style={EDIT_FIELD_STYLE}
                  />
                </div>

                {passwordError && (
                  <p role="alert" style={{ color: '#ff9a9a', marginTop: '1rem' }}>
                    {passwordError}
                  </p>
                )}

                {passwordSuccess && (
                  <p role="status" style={{ color: '#65d6a0', marginTop: '1rem' }}>
                    {passwordSuccess}
                  </p>
                )}

                <button
                  type="submit"
                  className="verify__btn verify__btn--primary"
                  disabled={passwordSaving}
                  style={{ marginTop: '1.2rem' }}
                >
                  {passwordSaving ? 'Changing Password…' : 'Change Password'}
                </button>
              </form>
              )}

              <p style={{ marginTop: '1rem', opacity: 0.8, fontSize: '0.9rem' }}>
                After changing your password, all active sessions will be logged out.
                You will need to sign in again.
              </p>
            </section>
          </>
        )}
      </div>
    </div>
  );
}