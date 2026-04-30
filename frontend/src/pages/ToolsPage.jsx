import { useRef, useState } from "react";
import PageHeader from "../components/PageHeader.jsx";
import { api } from "../api.js";

function fmtSize(n) {
  if (!n && n !== 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(2)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export default function ToolsPage({ showError }) {
  const inputRef = useRef(null);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  async function pickFile(e) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    setBusy(true);
    try {
      const r = await api.crcOf(f);
      setResult(r);
    } catch (err) { showError(err); }
    finally { setBusy(false); }
  }

  function copyCrc() {
    if (!result) return;
    navigator.clipboard?.writeText(result.crc32_hex).catch(() => {});
  }

  return (
    <div className="page">
      <PageHeader
        title="Tools"
        subtitle="Stand-alone utilities for working with firmware files."
      />

      <section className="panel">
        <h2>CRC-32 calculator</h2>
        <p className="hint">
          Same algorithm (zlib/IEEE 802.3) used by the OTA frame and image CRC fields.
          Drop any file here to compute it without uploading firmware.
        </p>
        <div className="row">
          <input
            ref={inputRef}
            type="file"
            style={{ display: "none" }}
            onChange={pickFile}
          />
          <button
            className="primary"
            onClick={() => inputRef.current?.click()}
            disabled={busy}
          >
            {busy ? "Computing..." : "Choose a file"}
          </button>
          {result && (
            <button onClick={copyCrc}>Copy CRC</button>
          )}
        </div>

        {result && (
          <div className="kv-grid" style={{ marginTop: 14 }}>
            <div className="k">Filename</div>
            <div className="v">{result.filename}</div>
            <div className="k">Size</div>
            <div className="v">{fmtSize(result.size)} ({result.size} bytes)</div>
            <div className="k">CRC-32</div>
            <div className="v">{result.crc32_hex}</div>
            <div className="k">CRC-32 (decimal)</div>
            <div className="v">{result.crc32}</div>
          </div>
        )}
      </section>

      <section className="panel">
        <h2>Address calculator</h2>
        <p className="hint">Quick reference for the STM32H723ZG flash layout used by the OTA spec.</p>
        <div className="kv-grid">
          <div className="k">Bootloader</div>
          <div className="v">0x08000000 – 0x0801FFFF (128 KB)</div>
          <div className="k">Slot A (OTA target)</div>
          <div className="v">0x08020000 – 0x0808FFFF (448 KB region, 384 KB max payload)</div>
          <div className="k">Slot B / NVS</div>
          <div className="v">0x08090000 – 0x080FFFFF (~448 KB)</div>
          <div className="k">Frame alignment</div>
          <div className="v">32 bytes</div>
          <div className="k">Pad byte</div>
          <div className="v">0xFF</div>
        </div>
      </section>
    </div>
  );
}
