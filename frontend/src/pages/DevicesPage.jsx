import { useEffect, useState } from "react";
import PageHeader from "../components/PageHeader.jsx";
import { api } from "../api.js";

const EMPTY_PROFILE = {
  id: null,
  name: "",
  kind: "ethernet",
  host: "192.168.2.10",
  port: 5001,
  interface: "",
  channel: "",
  bitrate: 500000,
  fd: false,
  notes: "",
};

export default function DevicesPage({ showError, busy, goTo }) {
  const [devices, setDevices] = useState([]);
  const [editing, setEditing] = useState(null);

  async function load() {
    try {
      const r = await api.listDevices();
      setDevices(r.devices || []);
    } catch (err) { showError(err); }
  }
  useEffect(() => { load(); /* eslint-disable-line */ }, []);

  async function save(profile) {
    try {
      await api.saveDevice(profile);
      setEditing(null);
      await load();
    } catch (err) { showError(err); }
  }

  async function remove(id) {
    if (!confirm("Delete this profile?")) return;
    try {
      await api.deleteDevice(id);
      await load();
    } catch (err) { showError(err); }
  }

  async function connectTo(d) {
    try {
      const opts = d.kind === "ethernet"
        ? { host: d.host, port: d.port }
        : { interface: d.interface, channel: d.channel,
            bitrate: d.bitrate, fd: d.fd };
      await api.connect(d.kind, opts);
      goTo("update");
    } catch (err) { showError(err); }
  }

  return (
    <div className="page">
      <PageHeader
        title="Devices"
        subtitle="Saved connection profiles. Click Connect to load a profile and switch to the Update page."
        actions={
          <button className="primary" onClick={() => setEditing({ ...EMPTY_PROFILE })}>
            + New profile
          </button>
        }
      />

      {!devices.length && !editing && (
        <div className="panel empty-state">
          <p>No saved devices yet. Click <b>+ New profile</b> to add one.</p>
        </div>
      )}

      {devices.map((d) => (
        <section key={d.id} className="panel">
          <div className="row" style={{ alignItems: "flex-start" }}>
            <div style={{ flex: 1 }}>
              <h3 style={{ margin: "0 0 4px" }}>{d.name || "(unnamed)"}</h3>
              <div className="hint" style={{ marginBottom: 8 }}>
                {d.kind === "ethernet"
                  ? `Ethernet · ${d.host}:${d.port}`
                  : `CAN · ${d.interface}${d.channel ? "/" + d.channel : ""} @ ${d.bitrate} bps${d.fd ? " (FD)" : ""}`}
              </div>
              {d.notes && <div className="mono" style={{ fontSize: 12 }}>{d.notes}</div>}
            </div>
            <button className="primary" onClick={() => connectTo(d)} disabled={busy}>
              Connect
            </button>
            <button onClick={() => setEditing({ ...d })}>Edit</button>
            <button className="danger" onClick={() => remove(d.id)}>Delete</button>
          </div>
        </section>
      ))}

      {editing && (
        <ProfileEditor
          profile={editing}
          onCancel={() => setEditing(null)}
          onSave={save}
        />
      )}
    </div>
  );
}

function ProfileEditor({ profile, onCancel, onSave }) {
  const [p, setP] = useState(profile);
  const update = (k, v) => setP((prev) => ({ ...prev, [k]: v }));

  return (
    <section className="panel">
      <h2>{profile.id ? "Edit profile" : "New profile"}</h2>

      <div className="row">
        <div className="col" style={{ flex: 1 }}>
          <label>Name</label>
          <input type="text" value={p.name}
                 onChange={(e) => update("name", e.target.value)} />
        </div>
        <div className="col">
          <label>Transport</label>
          <select value={p.kind} onChange={(e) => update("kind", e.target.value)}>
            <option value="ethernet">Ethernet</option>
            <option value="can">USB-CAN</option>
          </select>
        </div>
      </div>

      {p.kind === "ethernet" ? (
        <div className="row" style={{ marginTop: 10 }}>
          <div className="col"><label>Host</label>
            <input type="text" value={p.host || ""}
                   onChange={(e) => update("host", e.target.value)} />
          </div>
          <div className="col"><label>Port</label>
            <input type="number" value={p.port || 0}
                   onChange={(e) => update("port", Number(e.target.value))} />
          </div>
        </div>
      ) : (
        <div className="row" style={{ marginTop: 10 }}>
          <div className="col"><label>Interface</label>
            <input type="text" value={p.interface || ""} placeholder="pcan / kvaser / ..."
                   onChange={(e) => update("interface", e.target.value)} />
          </div>
          <div className="col"><label>Channel</label>
            <input type="text" value={p.channel || ""}
                   onChange={(e) => update("channel", e.target.value)} />
          </div>
          <div className="col"><label>Bit-rate</label>
            <select value={p.bitrate} onChange={(e) => update("bitrate", Number(e.target.value))}>
              <option value={125000}>125 kbit/s</option>
              <option value={250000}>250 kbit/s</option>
              <option value={500000}>500 kbit/s</option>
              <option value={1000000}>1 Mbit/s</option>
            </select>
          </div>
          <div className="col"><label>FDCAN</label>
            <select value={p.fd ? "fd" : "classic"}
                    onChange={(e) => update("fd", e.target.value === "fd")}>
              <option value="classic">CAN 2.0B</option>
              <option value="fd">FDCAN</option>
            </select>
          </div>
        </div>
      )}

      <div className="row" style={{ marginTop: 10 }}>
        <div className="col" style={{ flex: 1 }}>
          <label>Notes</label>
          <input type="text" value={p.notes || ""}
                 onChange={(e) => update("notes", e.target.value)} />
        </div>
      </div>

      <div className="row" style={{ marginTop: 14 }}>
        <div className="spacer" />
        <button onClick={onCancel}>Cancel</button>
        <button className="primary" onClick={() => onSave(p)} disabled={!p.name}>
          Save profile
        </button>
      </div>
    </section>
  );
}
