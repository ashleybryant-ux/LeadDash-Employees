/* ============================================================
 * LeadDash Employees — Content Studio inside the Employees app
 * client/src/ld/studio/EmployeesStudio.tsx
 * Ashley's rule (2026-12-21): Content Studio lives inside LeadDash
 * Employees, with the Employees sidebar always there, and is not a
 * link in the LeadDash platform. A person signed in to Employees
 * opens it with no second sign-in (server: /studio/api/sign-in/employees).
 * Content Studio's own menu shows as tabs across the top, and it
 * follows the Employees Light or Dark.
 * ============================================================ */
import React, { useEffect, useState } from 'react';
import { BottomNav, Rail } from '../ui';
import { resolveTheme, useTheme } from '../theme';
import ContentStudio, { SESSION_KEY } from './ContentStudio';

export default function EmployeesStudio() {
  const theme = useTheme();
  const [me, setMe] = useState<{ name: string; email: string } | null>(null);
  const [problem, setProblem] = useState('');
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const r = await fetch('/studio/api/sign-in/employees', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.session) throw new Error(d.error || '');
        try { localStorage.setItem(SESSION_KEY, d.session); } catch { /* storage blocked */ }
        const who = await fetch('/studio/api/me', { headers: { Authorization: `Bearer ${d.session}` } }).then((x) => x.json());
        if (live) { setProblem(''); setMe({ name: who.name || '', email: who.email || '' }); }
      } catch (e: any) {
        if (live) setProblem(e.message || 'Content Studio could not open. Try again.');
      }
    })();
    return () => { live = false; };
  }, [turn]);
  /* A Content Studio session that ran out is renewed from the Employees sign-in. */
  useEffect(() => {
    const again = () => { setMe(null); setTurn((n) => n + 1); };
    window.addEventListener('ld-studio-signed-out', again);
    return () => window.removeEventListener('ld-studio-signed-out', again);
  }, []);
  return (
    <div className="ld">
      <Rail active="studio" />
      <main style={{ flex: 1, minWidth: 0 }}>
        {me ? <ContentStudio member={me} embedded dark={resolveTheme(theme) === 'dark'} />
          : <div className="ld-main">{problem ? <p className="ld-strong" role="alert">{problem}</p> : <p>Loading...</p>}</div>}
      </main>
      <BottomNav active="studio" />
    </div>
  );
}
