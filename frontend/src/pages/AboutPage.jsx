import PageHeader from "../components/PageHeader.jsx";

export default function AboutPage() {
  return (
    <div className="page">
      <PageHeader
        title="About"
        subtitle="OTA Firmware Updater for the STM32H723ZG Slot-A bootloader scheme."
      />

      <section className="panel">
        <h2>Application</h2>
        <div className="kv-grid">
          <div className="k">Name</div>
          <div className="v">OTA Firmware Updater</div>
          <div className="k">Version</div>
          <div className="v">1.0.0</div>
          <div className="k">Backend</div>
          <div className="v">FastAPI · uvicorn · python-can · pyelftools</div>
          <div className="k">Frontend</div>
          <div className="v">React 18 · Vite</div>
          <div className="k">Target MCU</div>
          <div className="v">STM32H723ZG (Cortex-M7, 1 MB flash)</div>
        </div>
      </section>

      <section className="panel">
        <h2>Protocol summary</h2>
        <div className="kv-grid">
          <div className="k">Magic</div>
          <div className="v">0x4F544155 ("OTAU")</div>
          <div className="k">Header</div>
          <div className="v">32 bytes, little-endian (Ethernet)</div>
          <div className="k">Frame CRC</div>
          <div className="v">zlib.crc32 over header[0..28] + payload</div>
          <div className="k">CAN control IDs</div>
          <div className="v">0x7E0 (TX) / 0x7E1 (RX)</div>
          <div className="k">CAN data ID</div>
          <div className="v">0x7E2</div>
          <div className="k">Max payload (CAN 2.0B)</div>
          <div className="v">4 bytes per data frame</div>
          <div className="k">Max payload (FDCAN)</div>
          <div className="v">60 bytes per data frame</div>
          <div className="k">ACK polling (CAN)</div>
          <div className="v">every 16 data frames, 5 s timeout, 3 retries</div>
          <div className="k">Max firmware size</div>
          <div className="v">384 KB (Slot A budget)</div>
        </div>
      </section>

      <section className="panel">
        <h2>Commands</h2>
        <div className="kv-grid">
          <div className="k">HELLO / HELLO_ACK</div>
          <div className="v">0x01 / 0x02</div>
          <div className="k">START / START_ACK</div>
          <div className="v">0x03 / 0x04</div>
          <div className="k">DATA / DATA_ACK</div>
          <div className="v">0x05 / 0x06</div>
          <div className="k">COMPLETE / COMPLETE_ACK</div>
          <div className="v">0x07 / 0x08</div>
          <div className="k">ABORT / ABORT_ACK</div>
          <div className="v">0x09 / 0x0A</div>
          <div className="k">STATUS_REQ / STATUS_RESP</div>
          <div className="v">0x0B / 0x0C</div>
        </div>
      </section>
    </div>
  );
}
