import { useState } from "react";
import { api } from "../api.js";
import PageHeader            from "../components/PageHeader.jsx";
import FilePanel             from "../components/FilePanel.jsx";
import TransportPanel        from "../components/TransportPanel.jsx";
import DeviceInfoPanel       from "../components/DeviceInfoPanel.jsx";
import ProgressPanel         from "../components/ProgressPanel.jsx";
import ConnectPasswordModal  from "../components/ConnectPasswordModal.jsx";

function compareVersions(a, b) {
  if (!a || !b || a === "unknown" || b === "unknown") return 0;
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const av = pa[i] ?? 0, bv = pb[i] ?? 0;
    if (av !== bv) return av < bv ? -1 : 1;
  }
  return 0;
}

export default function UpdatePage({
  state, busy, connected,
  firmware, setFirmware, device, progress,
  setModal, showError, settings,
}) {
  const [kind, setKind] = useState("ethernet");
  const [ethernet, setEthernet] = useState({
    host: settings?.default_eth_host || "192.168.2.10",
    port: settings?.default_eth_port || 5001,
  });
  const [can, setCan] = useState({
    interface: "", channel: "",
    bitrate: settings?.default_can_bitrate || 500000,
    fd:      settings?.default_can_fd || false,
  });
  const [askPassword, setAskPassword] = useState(false);

  function onConnect() {
    if (kind === "can" && !can.interface) {
      showError(new Error("Choose a CAN interface first"));
      return;
    }
    setAskPassword(true);
  }

  async function doConnect() {
    setAskPassword(false);
    try {
      if (kind === "ethernet") {
        await api.connect("ethernet",
                          { host: ethernet.host, port: ethernet.port });
      } else {
        await api.connect("can", {
          interface: can.interface,
          channel:   can.channel,
          bitrate:   can.bitrate,
          fd:        can.fd,
        });
      }
    } catch (err) { showError(err); }
  }

  async function onDisconnect() {
    try { await api.disconnect(); } catch (err) { showError(err); }
  }

  async function onStart() {
    if (!firmware) {
      showError(new Error("Load a firmware file first"));
      return;
    }
    const cmp = compareVersions(firmware.version, device.fw_version);
    if (cmp <= 0 && device.fw_version) {
      setModal({
        type: "confirm",
        title: "Downgrade / re-flash warning",
        message:
          `The firmware you loaded (${firmware.version}) is ${
            cmp === 0 ? "the same as" : "older than"
          } the one on the device (${device.fw_version}). ` +
          `Anti-rollback will block this unless you force the update. Continue?`,
        confirmLabel: "Force update",
        onConfirm: () => doStart(true),
      });
      return;
    }
    doStart(false);
  }

  async function doStart(force) {
    try { await api.start(force); } catch (err) { showError(err); }
  }

  async function onAbort() {
    try { await api.abort(); } catch (err) { showError(err); }
  }

  return (
    <div className="page">
      <PageHeader
        title="Connect"
        subtitle="Open a link to the device, review its info, pick a firmware image, and flash."
      />

      {/* 1. Transport selection */}
      <TransportPanel
        kind={kind} setKind={setKind}
        ethernet={ethernet} setEthernet={setEthernet}
        can={can} setCan={setCan}
        busy={busy || connected}
        onError={showError}
      />

      {/* 2. Connect / Disconnect controls */}
      <section className="panel">
        <div className="row">
          {!connected ? (
            <button className="primary" onClick={onConnect} disabled={busy}>
              Connect
            </button>
          ) : (
            <button onClick={onDisconnect} disabled={busy}>
              Disconnect
            </button>
          )}
          <span className="hint">
            {connected
              ? "Link is up. Pick a firmware file below to start an update."
              : "Configure the transport above, then click Connect."}
          </span>
        </div>
      </section>

      {/* 3. Device info */}
      <DeviceInfoPanel device={device} />

      {/* 4. Firmware browse / load */}
      <FilePanel
        firmware={firmware}
        busy={busy}
        onLoaded={setFirmware}
        onError={showError}
        setModal={setModal}
        defaultAllowAnyFlash={!!settings?.default_allow_any_flash}
      />

      {/* 5. Progress */}
      <ProgressPanel state={state} progress={progress} />

      {/* 6. Start / Abort */}
      <section className="panel">
        <div className="row">
          <button
            className="primary"
            onClick={onStart}
            disabled={!connected || busy || !firmware}
          >Start OTA</button>
          <button
            className="danger"
            onClick={onAbort}
            disabled={!busy && state !== "TRANSFERRING" && state !== "STARTING"}
          >Abort</button>
          <div className="spacer" />
          <span className="hint">
            MCU OTA agent must be running. USB-to-CAN drivers must be installed.
          </span>
        </div>
      </section>

      {askPassword && (
        <ConnectPasswordModal
          onPass={doConnect}
          onCancel={() => setAskPassword(false)}
        />
      )}
    </div>
  );
}
