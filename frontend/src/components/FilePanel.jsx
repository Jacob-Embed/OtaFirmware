import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";

function fmtSize(n) {
  if (!n && n !== 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(2)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function fmtAddr(a) {
  if (a == null) return "—";
  return `0x${a.toString(16).toUpperCase().padStart(8, "0")}`;
}

function isSlotAError(err) {
  return /outside Slot A/i.test(String(err?.message || ""));
}

export default function FilePanel({
  firmware, busy, onLoaded, onError,
  setModal, defaultAllowAnyFlash = false,
}) {
  const inputRef = useRef(null);
  const [allowAnyFlash, setAllowAnyFlash] = useState(defaultAllowAnyFlash);
  const [converting, setConverting] = useState(false);

  // Pick up the new default once Settings has loaded.
  useEffect(() => { setAllowAnyFlash(defaultAllowAnyFlash); },
            [defaultAllowAnyFlash]);

  async function uploadFile(file, allow) {
    try {
      const fw = await api.uploadFirmware(file, allow);
      onLoaded?.(fw);
      return true;
    } catch (err) {
      // Slot A failure -> offer an inline retry instead of a dead-end modal.
      if (!allow && isSlotAError(err) && setModal) {
        setModal({
          type: "confirm",
          title: "Image is not for Slot A",
          message:
            `${err.message}\n\n` +
            `Your ELF was linked at the start of flash (0x08000000) instead of ` +
            `Slot A (0x08020000). The bytes can still be loaded for testing — ` +
            `the addresses inside the code will not match Slot A, so the device ` +
            `may fail to boot after flashing.\n\n` +
            `Load anyway?`,
          confirmLabel: "Load anyway",
          onConfirm: async () => {
            setAllowAnyFlash(true);
            await uploadFile(file, true);
          },
        });
        return false;
      }
      onError?.(err);
      return false;
    }
  }

  function handleFileChange(e) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    uploadFile(f, allowAnyFlash);
  }

  async function convert() {
    if (!firmware?.is_elf) return;
    setConverting(true);
    try {
      const r = await api.convert(null);
      onLoaded?.({ ...firmware, converted_path: r.path });
    } catch (err) {
      onError?.(err);
    } finally {
      setConverting(false);
    }
  }

  function downloadBin() {
    window.open("/api/firmware/download", "_blank");
  }

  const slotWarning = firmware && firmware.slot_a === false;

  return (
    <section className="panel">
      <h2>Firmware File</h2>
      <div className="row">
        <input
          type="text"
          readOnly
          style={{ flex: 1, minWidth: 280 }}
          value={firmware?.path || ""}
          placeholder="Choose a .elf or .bin file..."
        />
        <input
          ref={inputRef}
          type="file"
          accept=".elf,.bin"
          style={{ display: "none" }}
          onChange={handleFileChange}
        />
        <button onClick={() => inputRef.current?.click()} disabled={busy}>
          Browse...
        </button>
        {firmware?.is_elf && (
          <button onClick={convert} disabled={busy || converting}>
            {converting ? "Converting..." : "Convert to BIN"}
          </button>
        )}
        {firmware && (
          <button onClick={downloadBin} disabled={busy}>
            Download .bin
          </button>
        )}
      </div>

      <div className="row" style={{ marginTop: 10 }}>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={allowAnyFlash}
            onChange={(e) => setAllowAnyFlash(e.target.checked)}
            disabled={busy}
          />
          <span>Allow any flash region&nbsp;
            <span className="hint" style={{ textTransform: "none" }}>
              (testing — bypass Slot A check)
            </span>
          </span>
        </label>
      </div>

      <div className="kv-grid" style={{ marginTop: 12 }}>
        <div className="k">Size</div>
        <div className="v">{fmtSize(firmware?.size)}</div>
        <div className="k">CRC-32</div>
        <div className="v">{firmware?.crc32_hex || "—"}</div>
        <div className="k">Version</div>
        <div className="v">{firmware?.version || "—"}</div>
        <div className="k">Load address</div>
        <div className="v">
          {fmtAddr(firmware?.load_address)}
          {firmware && (
            <span className={`badge ${firmware.slot_a ? "ok" : "warn"}`}>
              {firmware.slot_a ? "Slot A" : "non-Slot A"}
            </span>
          )}
        </div>
      </div>

      {slotWarning && (
        <p className="hint" style={{ marginTop: 10, color: "var(--warn)" }}>
          ⚠ This image is not linked for Slot A (0x08020000–0x0808FFFF).
          The MCU OTA agent may reject it or the device may fail to boot
          after flashing. Rebuild the firmware with the linker script's
          flash origin set to 0x08020000 to fix this.
        </p>
      )}
    </section>
  );
}
