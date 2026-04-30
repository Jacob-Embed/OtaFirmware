import React, { useEffect, useState } from "react";
import { api } from "../api.js";

const BITRATES = [
  { label: "125 kbit/s",  value: 125000  },
  { label: "250 kbit/s",  value: 250000  },
  { label: "500 kbit/s",  value: 500000  },
  { label: "1 Mbit/s",    value: 1000000 },
];

export default function TransportPanel({
  kind, setKind,
  ethernet, setEthernet,
  can, setCan,
  busy,
  onError,
}) {
  const [interfaces, setInterfaces] = useState([]);
  const [refreshing, setRefreshing] = useState(false);

  async function refresh() {
    setRefreshing(true);
    try {
      const r = await api.canInterfaces();
      setInterfaces(r.interfaces);
      if (r.interfaces.length && !can.interface) {
        setCan({ ...can,
                 interface: r.interfaces[0].interface,
                 channel:   r.interfaces[0].channel });
      }
    } catch (err) {
      onError?.(err);
    } finally {
      setRefreshing(false);
    }
  }

  useEffect(() => { refresh(); /* eslint-disable-line */ }, []);

  return (
    <section className="panel">
      <h2>Transport</h2>
      <div className="row">
        <div className="transport-toggle">
          <button
            type="button"
            className={kind === "ethernet" ? "active" : ""}
            onClick={() => setKind("ethernet")}
            disabled={busy}
          >
            Ethernet
          </button>
          <button
            type="button"
            className={kind === "can" ? "active" : ""}
            onClick={() => setKind("can")}
            disabled={busy}
          >
            USB-to-CAN
          </button>
        </div>
      </div>

      {kind === "ethernet" ? (
        <div className="row" style={{ marginTop: 12 }}>
          <div className="col">
            <label>MCU IP</label>
            <input
              type="text"
              value={ethernet.host}
              onChange={(e) => setEthernet({ ...ethernet, host: e.target.value })}
              disabled={busy}
              style={{ width: 160 }}
            />
          </div>
          <div className="col">
            <label>Port</label>
            <input
              type="number"
              value={ethernet.port}
              onChange={(e) => setEthernet({ ...ethernet, port: Number(e.target.value) })}
              disabled={busy}
              style={{ width: 100 }}
            />
          </div>
        </div>
      ) : (
        <div className="row" style={{ marginTop: 12 }}>
          <div className="col">
            <label>Interface / Channel</label>
            <select
              value={`${can.interface}::${can.channel}`}
              onChange={(e) => {
                const [iface, chan] = e.target.value.split("::");
                setCan({ ...can, interface: iface, channel: chan });
              }}
              disabled={busy}
              style={{ minWidth: 240 }}
            >
              <option value="::">(select an interface)</option>
              {interfaces.map((it, i) => (
                <option key={i} value={`${it.interface}::${it.channel}`}>
                  {it.label
                    ? `${it.label} (${it.interface}${it.channel ? " / " + it.channel : ""})`
                    : `${it.interface}${it.channel ? " / " + it.channel : ""}`}
                </option>
              ))}
            </select>
          </div>
          <div className="col">
            <label>Bit-rate</label>
            <select
              value={can.bitrate}
              onChange={(e) => setCan({ ...can, bitrate: Number(e.target.value) })}
              disabled={busy}
            >
              {BITRATES.map((b) => (
                <option key={b.value} value={b.value}>{b.label}</option>
              ))}
            </select>
          </div>
          <div className="col">
            <label>Mode</label>
            <select
              value={can.fd ? "fd" : "classic"}
              onChange={(e) => setCan({ ...can, fd: e.target.value === "fd" })}
              disabled={busy}
            >
              <option value="classic">CAN 2.0B</option>
              <option value="fd">FDCAN</option>
            </select>
          </div>
          <button onClick={refresh} disabled={busy || refreshing}>
            {refreshing ? "Refreshing..." : "Refresh"}
          </button>
        </div>
      )}
    </section>
  );
}
