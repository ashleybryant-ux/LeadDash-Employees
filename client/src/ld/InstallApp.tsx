import React from "react";

/**
 * Install LeadDash Employees as an app: on a computer or an Android phone the
 * browser offers its own install prompt; on an iPhone or iPad it is added from
 * the Share menu. Hidden once the app is already running as an installed app.
 */

type Prompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

let saved: Prompt | null = null;
const waiting = new Set<() => void>();
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    saved = e as Prompt;
    waiting.forEach((f) => f());
  });
  window.addEventListener("appinstalled", () => {
    saved = null;
    waiting.forEach((f) => f());
  });
}

export function InstallApp() {
  const [, bump] = React.useReducer((n: number) => n + 1, 0);
  const [note, setNote] = React.useState("");
  React.useEffect(() => {
    waiting.add(bump);
    return () => { waiting.delete(bump); };
  }, []);
  if (typeof window === "undefined") return null;
  const installed = window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (installed) return null;
  const apple = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const install = async () => {
    if (!saved) return;
    await saved.prompt();
    const r = await saved.userChoice;
    saved = null;
    setNote(r.outcome === "accepted" ? "Installed. Open it from your apps." : "");
    bump();
  };
  return (
    <section className="ld-card ld-install">
      <div>
        <h2 className="ld-hl">Install the App</h2>
        <p>{apple ? "On an iPhone or iPad: open this page in Safari, tap Share, then Add to Home Screen." : saved ? "Put LeadDash Employees on this device. It opens in its own window." : "In Chrome or Edge, open the browser menu and choose Install LeadDash Employees."}</p>
        {note && <p role="status">{note}</p>}
      </div>
      {saved && !apple && <button type="button" className="ld-btn p" style={{ width: 120 }} onClick={install}>Install</button>}
    </section>
  );
}
