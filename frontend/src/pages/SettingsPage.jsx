import { useEffect, useState } from "react";
import PageHeader from "../components/PageHeader.jsx";
import { api } from "../api.js";

export default function SettingsPage({ settings, setSettings, showError }) {
  const [form, setForm] = useState(settings || {});
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState(null);

  useEffect(() => { if (settings) setForm(settings); }, [settings]);

  function update(k, v) { setForm((prev) => ({ ...prev, [k]: v })); }

  async function save() {
    setSaving(true);
    try {
      const next = await api.putSettings(form);
      setSettings(next);
      setSavedAt(new Date().toLocaleTimeString());
    } catch (err) { showError(err); }
    finally { setSaving(false); }
  }

  return (
    <div className="page">
      <PageHeader
        title="Settings"
        subtitle="Defaults applied to new connections and uploads. Stored in data/settings.json."
        actions={
          <button className="primary" onClick={save} disabled={saving}>
            {saving ? "Saving..." : "Save changes"}
          </button>
        }
      />

      <section className="panel">
        <h2>Ethernet defaults</h2>
        <div className="row">
          <div className="col"><label>Default host</label>
            <input type="text" value={form.default_eth_host || ""}
                   onChange={(e) => update("default_eth_host", e.target.value)} />
          </div>
          <div className="col"><label>Default port</label>
            <input type="number" value={form.default_eth_port || 0}
                   onChange={(e) => update("default_eth_port", Number(e.target.value))} />
          </div>
        </div>
      </section>

      <section className="panel">
        <h2>CAN defaults</h2>
        <div className="row">
          <div className="col"><label>Default bit-rate</label>
            <select value={form.default_can_bitrate || 500000}
                    onChange={(e) => update("default_can_bitrate", Number(e.target.value))}>
              <option value={125000}>125 kbit/s</option>
              <option value={250000}>250 kbit/s</option>
              <option value={500000}>500 kbit/s</option>
              <option value={1000000}>1 Mbit/s</option>
            </select>
          </div>
          <div className="col" style={{ justifyContent: "flex-end" }}>
            <label className="checkbox" style={{ marginTop: 18 }}>
              <input type="checkbox"
                     checked={!!form.default_can_fd}
                     onChange={(e) => update("default_can_fd", e.target.checked)} />
              <span>Use FDCAN by default</span>
            </label>
          </div>
        </div>
      </section>

      <section className="panel">
        <h2>Firmware loading</h2>
        <label className="checkbox">
          <input type="checkbox"
                 checked={!!form.default_allow_any_flash}
                 onChange={(e) => update("default_allow_any_flash", e.target.checked)} />
          <span>Allow any flash region by default
            <span className="hint" style={{ textTransform: "none" }}> (skip Slot A enforcement)</span>
          </span>
        </label>
      </section>

      <section className="panel">
        <h2>History</h2>
        <div className="row">
          <div className="col"><label>Retention (entries)</label>
            <input type="number" min="10" max="10000"
                   value={form.history_retention || 200}
                   onChange={(e) => update("history_retention", Number(e.target.value))} />
          </div>
        </div>
        <p className="hint" style={{ marginTop: 8 }}>
          Older entries are dropped when the table reaches this size.
        </p>
      </section>

      {savedAt && (
        <p className="hint">Saved at {savedAt}.</p>
      )}
    </div>
  );
}
