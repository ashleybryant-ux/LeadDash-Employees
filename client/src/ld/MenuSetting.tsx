import React from "react";
import { trpc } from "@/lib/trpc";
import { useTenant } from "@/contexts/TenantContext";
import { ErrorLine } from "./ui";
import { MENU_ITEMS, menuMoreOf, type MenuKey } from "./menu";

/** Settings: which items sit in the side menu and which sit under More. Read view with Edit, then Save or Cancel. */
export default function MenuSetting() {
  const { currentOrg, refetchOrgs } = useTenant();
  const [draft, setDraft] = React.useState<MenuKey[] | null>(null);
  const save = trpc.organizations.update.useMutation({ onSuccess: async () => { await refetchOrgs(); setDraft(null); } });
  if (!currentOrg) return null;
  const more = menuMoreOf(currentOrg);
  const names = (keys: readonly MenuKey[]) => keys.map((k) => MENU_ITEMS.find((m) => m.key === k)!.label).join(", ") || "Nothing";
  return (
    <section className={`ld-card ${draft ? "editing" : ""}`}>
      <div className="ld-between" style={{ marginBottom: 12 }}>
        <h2 className="ld-h2">Menu</h2>
        {draft ? (
          <span className="ld-row">
            <button type="button" className="ld-btn sm" onClick={() => setDraft(null)}>Cancel</button>
            <button type="button" className="ld-btn sm p" disabled={save.isPending} onClick={() => save.mutate({ id: currentOrg.id, menuMore: draft })}>Save</button>
          </span>
        ) : (
          <button type="button" className="ld-btn sm" onClick={() => setDraft(more)}>Edit</button>
        )}
      </div>
      <ErrorLine error={save.error} />
      {draft ? (
        <div className="ld-kv">
          {MENU_ITEMS.map((m) => (
            <React.Fragment key={m.key}>
              <label htmlFor={`menu-${m.key}`} className="ld-k">{m.label}</label>
              <select id={`menu-${m.key}`} className="ld-in" style={{ maxWidth: 220 }} value={draft.includes(m.key) ? "more" : "menu"} onChange={(e) => setDraft(e.target.value === "more" ? [...draft.filter((k) => k !== m.key), m.key] : draft.filter((k) => k !== m.key))}>
                <option value="menu">In the Menu</option>
                <option value="more">Under More</option>
              </select>
            </React.Fragment>
          ))}
        </div>
      ) : (
        <div className="ld-kv" style={{ alignItems: "start" }}>
          <span className="ld-k">In the Menu</span>
          <span className="ld-v">{`Chat, ${names(MENU_ITEMS.map((m) => m.key).filter((k) => !more.includes(k)))}`}</span>
          <span className="ld-k">Under More</span>
          <span className="ld-v">{names(more)}</span>
        </div>
      )}
    </section>
  );
}
