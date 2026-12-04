import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { ErrorNote, Field, Header, Pill } from '../ui.jsx';

export default function Profile({ user }) {
  const [profile, setProfile] = useState(undefined);
  const [form, setForm] = useState({ fullName: '', phone: '', dateOfBirth: '', address: '' });
  const [pan, setPan] = useState('');
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState('');

  useEffect(() => {
    api('/customers/me').then(({ data }) => { setProfile(data); setForm({ fullName: data.fullName, phone: data.phone, dateOfBirth: data.dateOfBirth, address: data.address || '' }); })
      .catch(() => setProfile(null));
  }, []);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function save(e) {
    e.preventDefault(); setError(null); setSaved('');
    try {
      const { data } = await api(profile ? '/customers/me' : '/customers', { method: profile ? 'PUT' : 'POST', body: form });
      setProfile(data); setSaved(profile ? 'Details updated.' : 'Profile created. You can open an account now.');
    } catch (err) { setError(err); }
  }
  async function kyc(e) {
    e.preventDefault(); setError(null); setSaved('');
    try { const { data } = await api('/customers/me/kyc', { method: 'POST', body: { pan } }); setProfile(data); setPan(''); setSaved('KYC verified.'); } catch (err) { setError(err); }
  }

  return (
    <>
      <Header title="Profile & KYC" sub={user.email} />
      <div className="split">
        <form className="card" onSubmit={save}>
          <h3>{profile ? 'Your details' : 'Tell us about you'}</h3>
          <Field label="Full name"><input required value={form.fullName} onChange={set('fullName')} autoComplete="name" /></Field>
          <Field label="Mobile number" hint="10-digit Indian mobile number."><input required inputMode="tel" value={form.phone} onChange={set('phone')} autoComplete="tel" /></Field>
          <Field label="Date of birth" hint="You must be 18 or older."><input required type="date" value={form.dateOfBirth} onChange={set('dateOfBirth')} /></Field>
          <Field label="Address"><textarea required rows="3" value={form.address} onChange={set('address')} autoComplete="street-address" /></Field>
          <button className="btn primary">{profile ? 'Save changes' : 'Create profile'}</button>
        </form>
        <div className="stack">
          <form className="card" onSubmit={kyc}>
            <div className="row between"><h3>KYC</h3>{profile && <Pill tone={profile.kycStatus === 'VERIFIED' ? 'ok' : 'warn'}>{profile.kycStatus.toLowerCase()}</Pill>}</div>
            {profile?.kycStatus === 'VERIFIED' ? (
              <p className="muted">Verified with PAN {profile.panMasked}. We only keep the masked number.</p>
            ) : (
              <>
                <p className="muted">Verify with your PAN to complete KYC. This demo uses a simulated check.</p>
                <Field label="PAN"><input required disabled={!profile} value={pan} onChange={(e) => setPan(e.target.value.toUpperCase())} placeholder="ABCDE1234F" maxLength={10} /></Field>
                <button className="btn" disabled={!profile}>Verify PAN</button>
              </>
            )}
          </form>
          <ErrorNote error={error} />
          {saved && <div className="note ok" role="status">{saved}</div>}
        </div>
      </div>
    </>
  );
}
