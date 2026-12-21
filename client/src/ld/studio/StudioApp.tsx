/* ============================================================
 * CONTENT STUDIO: SIGN-IN AND THE CHATGPT AND CLAUDE ALLOW PAGE (2026-12-20)
 * ------------------------------------------------------------
 * /studio            sign in (email, then the emailed code), then Content Studio
 * /studio/connect    ChatGPT or Claude sent the member here: sign in if needed,
 *                    then Allow or Cancel (server/studio/connector.ts)
 * The session is kept in this browser (SESSION_KEY) and sent as a Bearer
 * token, which also works when the LeadDash platform shows the page in its menu.
 * ============================================================ */
import React, { useEffect, useState } from 'react';
import ContentStudio, { SESSION_KEY } from './ContentStudio';

const read = () => { try { return localStorage.getItem(SESSION_KEY) || ''; } catch { return ''; } };
const keep = (t: string) => { try { if (t) localStorage.setItem(SESSION_KEY, t); else localStorage.removeItem(SESSION_KEY); } catch { /* storage blocked */ } };
async function post(path: string, body: unknown, session = '') {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: `Bearer ${session}` } : {}) }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.success === false) { const e: any = new Error(d.error || 'That did not work. Try again.'); e.code = d.code; throw e; }
  return d;
}
type Me = { name: string; email: string; employees?: boolean };
/* A person signed in to the Employees app opens Content Studio with no second sign-in (2026-12-21). */
async function fromEmployees(): Promise<string> {
  try { const d = await post('/studio/api/sign-in/employees', {}); return String(d.session || ''); } catch { return ''; }
}
async function whoIs(session: string): Promise<Me | null> {
  if (!session) return null;
  const r = await fetch('/studio/api/me', { headers: { Authorization: `Bearer ${session}` } }).catch(() => null);
  if (!r || !r.ok) return null;
  return r.json().catch(() => null);
}

function SignIn({ onIn, lead }: { onIn: (session: string) => void; lead: string }) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const sendCode = async (e?: React.FormEvent) => {
    e?.preventDefault(); setBusy(true); setProblem('');
    try { await post('/studio/api/sign-in/code', { email: email.trim() }); setSent(true); } catch (er: any) { setProblem(er.message); } finally { setBusy(false); }
  };
  const verify = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setProblem('');
    try { const d = await post('/studio/api/sign-in/verify', { email: email.trim(), code: code.trim() }); keep(d.session); onIn(d.session); } catch (er: any) { setProblem(er.message); } finally { setBusy(false); }
  };
  return (
    <>
      <p className="st-lead">{lead}</p>
      {problem && <p className="st-problem" role="alert">{problem}</p>}
      {!sent ? (
        <form onSubmit={sendCode}>
          <label htmlFor="st-email">Email</label>
          <input id="st-email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <button className="st-go" type="submit" disabled={busy || !email.trim()}>{busy ? 'Sending...' : 'Send code'}</button>
        </form>
      ) : (
        <form onSubmit={verify}>
          <p className="st-small">If {email.trim()} is on a LeadDash Growth plan, a code is in that inbox now.</p>
          <label htmlFor="st-code">Code</label>
          <input id="st-code" inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} />
          <button className="st-go" type="submit" disabled={busy || !code.trim()}>{busy ? 'Checking...' : 'Sign in'}</button>
          <button className="st-line" type="button" onClick={() => { setSent(false); setCode(''); }}>Use another email</button>
        </form>
      )}
    </>
  );
}

function Box({ children }: { children: React.ReactNode }) {
  return (
    <div className="st-page">
      <style>{CSS}</style>
      <main className="st-box">
        <img className="st-logo" src="/brand/leaddash-logo.svg" alt="LeadDash" />
        {children}
      </main>
    </div>
  );
}

function Connect() {
  const ask = new URLSearchParams(window.location.search).get('ask') || '';
  const [app, setApp] = useState('');
  const [session, setSession] = useState(read());
  const [me, setMe] = useState<{ name: string; email: string } | null>(null);
  const [checking, setChecking] = useState(true);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { post('/studio/api/connect/ask', { ask }).then((d) => setApp(d.app)).catch((e) => setProblem(e.message)); }, [ask]);
  useEffect(() => { setChecking(true); whoIs(session).then((m) => { setMe(m); setChecking(false); }); }, [session]);
  const finish = async (deny: boolean) => {
    setBusy(true); setProblem('');
    try { const d = await post('/studio/api/connect/allow', { ask, deny }, deny ? '' : session); window.location.replace(d.redirect); }
    catch (e: any) { setProblem(e.message); setBusy(false); }
  };
  if (!app && !problem) return <Box><p className="st-lead">Loading...</p></Box>;
  if (!app) return <Box><h1>This sign-in ran out</h1><p className="st-lead">{problem}</p></Box>;
  return (
    <Box>
      <h1>Connect {app} to Content Studio</h1>
      {checking ? <p className="st-lead">Loading...</p> : !me ? (
        <SignIn lead="Sign in with the email on your LeadDash Growth plan." onIn={setSession} />
      ) : (
        <>
          <p className="st-lead"><b>Signed in as {me.name || me.email}</b></p>
          {problem && <p className="st-problem" role="alert">{problem}</p>}
          <p>{app} will be able to:</p>
          <ul>
            <li>Read the LeadDash writing guide</li>
            <li>Save scripts to your Content Studio and change them</li>
            <li>Read your saved scripts</li>
            <li>Save your voice profile, which Content Studio writes your scripts from</li>
            <li>See your Content Studio video names and transcripts</li>
          </ul>
          <p className="st-small">It cannot see anything else in your LeadDash accounts, and it cannot delete anything. Keep client names and details out of what you write. You can disconnect it any time in Content Studio, Settings.</p>
          <div className="st-row">
            <button className="st-line" type="button" disabled={busy} onClick={() => finish(true)}>Cancel</button>
            <button className="st-go" type="button" disabled={busy} onClick={() => finish(false)}>Allow</button>
          </div>
        </>
      )}
    </Box>
  );
}

function Studio() {
  const [session, setSession] = useState(read());
  const [me, setMe] = useState<Me | null>(null);
  const [checking, setChecking] = useState(true);
  const tried = React.useRef(false);
  useEffect(() => {
    let off = false;
    setChecking(true);
    (async () => {
      /* A person signed in to the Employees app uses Content Studio inside that app, with its sidebar: send them there. */
      if (!tried.current) {
        tried.current = true;
        const s = await fromEmployees();
        if (off) return;
        if (s) { keep(s); window.location.replace(`/content-studio${window.location.search}`); return; }
      }
      const m = await whoIs(session);
      if (off) return;
      setMe(m); setChecking(false);
    })();
    return () => { off = true; };
  }, [session]);
  useEffect(() => {
    const out = () => { setSession(''); setMe(null); };
    window.addEventListener('ld-studio-signed-out', out);
    return () => window.removeEventListener('ld-studio-signed-out', out);
  }, []);
  if (checking) return <Box><p className="st-lead">Loading...</p></Box>;
  if (!me) return <Box><h1>Content Studio</h1><SignIn lead="Sign in with the email on your LeadDash Growth plan." onIn={setSession} /></Box>;
  return <ContentStudio member={me} onSignOut={() => { keep(''); setSession(''); setMe(null); }} />;
}

export default function StudioApp() {
  return window.location.pathname.startsWith('/studio/connect') ? <Connect /> : <Studio />;
}

const CSS = `
.st-page{min-height:100vh;background:#F8FAFB;padding:48px 16px;box-sizing:border-box;font:15px/1.5 Inter,-apple-system,"Segoe UI",Arial,sans-serif;color:#000}
.st-box{max-width:440px;margin:0 auto;background:#fff;border:1px solid #d5dcd8;border-radius:16px;padding:28px}
.st-logo{width:170px;height:auto;display:block;margin:0 0 20px}
.st-box h1{font-size:21px;margin:0 0 6px;color:#0b1f17}
.st-lead{margin:0 0 16px}.st-small{font-size:13px;margin:8px 0 14px}
.st-box label{display:block;font-weight:700;font-size:13px;margin:0 0 6px}
.st-box input{width:100%;box-sizing:border-box;height:42px;border:1px solid #b9c5bf;border-radius:10px;padding:0 12px;font:inherit;color:#000;background:#fff;margin:0 0 14px}
.st-box input:focus{outline:2px solid #14573f;outline-offset:1px}
.st-go,.st-line{height:44px;border-radius:10px;font:inherit;font-weight:700;cursor:pointer;width:100%}
.st-go{background:#14573f;border:1px solid #14573f;color:#fff}.st-go:hover{background:#0f4532}.st-go:disabled{background:#dfe5e2;border-color:#dfe5e2;color:#000;cursor:default}
.st-line{background:#fff;border:1px solid #c9d3ce;color:#000;margin-top:10px}
.st-row{display:flex;gap:10px}.st-row button{flex:1;margin-top:0}
.st-box ul{margin:0 0 10px;padding-left:20px}
.st-problem{background:#fde3e3;border:1px solid #eaa7a7;border-radius:10px;padding:10px 14px;font-weight:600;margin:0 0 14px}
`;
