import React, { createContext, useContext, useState, useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { useHermes } from "@/contexts/HermesContext";
import { WS_BASE } from "@/lib/backend";

export interface Interaction {
  type: 'tx' | 'rx';
  message: string;
  timestamp: string;
  raw?: string; // lowercase hex string of raw bytes (no separators), when available
}

export interface ActiveEndpoint {
  ip: string;
  port: string;
  protocol: string;
  comPort?: string;
  baudRate?: number;
  canInterface?: string;   // "canalystii" | "serial" — which real USB-CAN adapter kind
  channel?: number;        // canalystii channel index (0 = CAN1, 1 = CAN2)
}

export interface DetectedDevice {
  type: string;
  port: string;
  description: string;
  manufacturer: string;
  interface: string;
  driver_ok: boolean;
  channel?: number;
  likely_can?: boolean;
  windows_status?: string;
  error?: string;
}

// Human-readable connection label — a canalystii endpoint has no comPort
// (it's addressed by channel index, not a serial port), so that field must
// not be used here.
const USB_CAN_PROTOCOLS = ["usb-can", "usb-can-fd", "usb-can-kvaser"];

export function formatEndpoint(endpoint: ActiveEndpoint | null): string {
  if (!endpoint) return "";
  if (!USB_CAN_PROTOCOLS.includes(endpoint.protocol)) return `${endpoint.ip}:${endpoint.port}`;
  if (endpoint.canInterface === "canalystii" || endpoint.canInterface === "usbcanfd" || endpoint.canInterface === "kvaser") {
    return `CAN${(endpoint.channel ?? 0) + 1} @ ${endpoint.baudRate || 500000}bps`;
  }
  return endpoint.comPort || "USB-CAN";
}

interface TcpContextType {
  feed: Interaction[];
  status: string;
  activeEndpoint: ActiveEndpoint | null;
  isTauri: boolean;
  rxCount: number;
  txCount: number;
  rxFps: number;
  txFps: number;
  connect: (ip: string, port: string, protocol: string, comPort?: string, baudRate?: number, canInterface?: string, channel?: number) => void;
  sendMessage: (msg: string | Uint8Array, displayAs?: string) => Promise<void>;
  disconnect: () => void;
  clearFeed: () => void;
  // USB-CAN device/channel picked on the Connect page, before actually
  // connecting — lives here (always-mounted) instead of local state on that
  // page, because local state reset on every navigation away and back,
  // silently reverting the channel selection to the first device found
  // (usually CAN1) even after the operator had deliberately picked CAN2.
  usbCanDevices: DetectedDevice[];
  setUsbCanDevices: (devices: DetectedDevice[]) => void;
  usbCanSelectedDevice: DetectedDevice | null;
  setUsbCanSelectedDevice: (d: DetectedDevice | null) => void;
  usbCanChannel: number;
  setUsbCanChannel: (ch: number) => void;
}

const TcpContext = createContext<TcpContextType | undefined>(undefined);

const ENDPOINT_STORAGE_KEY = "tcp.activeEndpoint";
const USB_CAN_SELECTION_KEY = "tcp.usbCanSelection";

const readStoredEndpoint = (): ActiveEndpoint | null => {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(ENDPOINT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.protocol) return parsed as ActiveEndpoint;
  } catch {}
  return null;
};

// Restoring the picked device/channel across a full app restart (not just an
// in-app route change — see the comment above usbCanDevices) needs actual
// localStorage persistence, since a closed-and-reopened exe is a fresh page
// load where every in-memory context resets regardless of which one it lived
// in, same as activeEndpoint above.
const readStoredUsbCanSelection = (): { device: DetectedDevice | null; channel: number } => {
  if (typeof window === 'undefined') return { device: null, channel: 0 };
  try {
    const raw = window.localStorage.getItem(USB_CAN_SELECTION_KEY);
    if (!raw) return { device: null, channel: 0 };
    const parsed = JSON.parse(raw);
    return { device: parsed?.device ?? null, channel: typeof parsed?.channel === "number" ? parsed.channel : 0 };
  } catch {
    return { device: null, channel: 0 };
  }
};

export const TcpProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { token } = useHermes();
  // /ws/bus now requires auth — read via ref so connect() (a stable function,
  // not a hook) always sees the latest token without being redeclared.
  const tokenRef = useRef(token);
  tokenRef.current = token;

  const [feed, setFeed] = useState<Interaction[]>([]);
  const [status, setStatus] = useState("Disconnected");
  const [activeEndpoint, setActiveEndpoint] = useState<ActiveEndpoint | null>(() => readStoredEndpoint());
  const [usbCanDevices, setUsbCanDevices] = useState<DetectedDevice[]>([]);
  const [usbCanSelectedDevice, setUsbCanSelectedDevice] = useState<DetectedDevice | null>(() => readStoredUsbCanSelection().device);
  const [usbCanChannel, setUsbCanChannel] = useState<number>(() => readStoredUsbCanSelection().channel);

  // Persist across a full app restart, not just in-app navigation.
  useEffect(() => {
    try {
      window.localStorage.setItem(USB_CAN_SELECTION_KEY, JSON.stringify({ device: usbCanSelectedDevice, channel: usbCanChannel }));
    } catch {}
  }, [usbCanSelectedDevice, usbCanChannel]);
  const wsRef = useRef<WebSocket | null>(null);
  // Distinguishes "user clicked Go OFF Bus" from "the socket just dropped on
  // its own" — ws.onclose fires for both, but only the latter should trigger
  // an automatic reconnect. Without this, any transient WS hiccup (a missed
  // ping, a brief network blip) permanently ends the session until the user
  // manually reconnects, even though nothing about their intent changed.
  const intentionalDisconnectRef = useRef(false);
  // Exponential backoff for the auto-reconnect below. Without this, two
  // browser tabs/windows both holding the same exclusive USB-CAN hardware
  // (only one can actually have it open at a time) turn a single contention
  // event into an infinite tug-of-war — each tab's own auto-reconnect steals
  // the device back from the other within ~400ms, forever, which is exactly
  // what a rapid usbcanfd/canalystii flip-flop in the backend log turned out
  // to be. A connection that stays open for a real stretch resets the delay
  // back to fast; one that fails almost immediately backs off hard instead
  // of retrying in a tight loop.
  const reconnectDelayRef = useRef(400);
  const lastOpenAtRef = useRef(0);
  const isTauri = typeof window !== 'undefined' && !!(window as any).__TAURI_INTERNALS__;

  // Lifetime counters (not limited by feed buffer)
  const [rxCount, setRxCount] = useState(0);
  const [txCount, setTxCount] = useState(0);
  // FPS tracking
  const [rxFps, setRxFps] = useState(0);
  const [txFps, setTxFps] = useState(0);
  const rxFpsCounterRef = useRef(0);
  const txFpsCounterRef = useRef(0);

  useEffect(() => {
    const id = setInterval(() => {
      setRxFps(rxFpsCounterRef.current);
      setTxFps(txFpsCounterRef.current);
      rxFpsCounterRef.current = 0;
      txFpsCounterRef.current = 0;
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const clearFeed = () => { setFeed([]); setRxCount(0); setTxCount(0); };

  const disconnect = () => {
    intentionalDisconnectRef.current = true;
    if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
    }
    setStatus("Disconnected");
    setActiveEndpoint(null);
    try { window.localStorage.removeItem(ENDPOINT_STORAGE_KEY); } catch {}
  };

  const connect = (ip: string, port: string, protocol: string, comPort?: string, baudRate?: number, canInterface?: string, channel?: number) => {
    intentionalDisconnectRef.current = false;
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    const endpoint: ActiveEndpoint = { ip, port, protocol, comPort, baudRate, canInterface, channel };
    setActiveEndpoint(endpoint);
    try {
      window.localStorage.setItem(ENDPOINT_STORAGE_KEY, JSON.stringify(endpoint));
    } catch {}

    const isSerial = USB_CAN_PROTOCOLS.includes(protocol);

    if (isTauri && !isSerial) {
      setStatus(`Connecting (${protocol.toUpperCase()} Native)...`);
      import("@tauri-apps/api/core").then(({ invoke }) => {
        invoke<string>("connect_to_server", { ip, port, protocol })
          .then(() => setStatus(`Streaming Active (Native)`))
          .catch((err) => setStatus(`Error: ${err}`));
      });
    } else {
      // Hermes: everything routes through the same MQTT bridge on port 8100.
      // The bridge connects to the in-process amqtt broker on localhost:1883
      // and translates WS frame strings ↔ MQTT topics `hermes/board-XXX/can/*`.
      const wsUrl = tokenRef.current
        ? `${WS_BASE}/ws/bus?token=${encodeURIComponent(tokenRef.current)}`
        : `${WS_BASE}/ws/bus`;

      setStatus(protocol === "mqtt"
        ? `Bridge: Connecting MQTT broker ${ip}:${port}...`
        : isSerial
          ? `Bridge: Opening ${comPort}...`
          : `Bridge: Linking ${protocol.toUpperCase()}...`);

      const ws = new WebSocket(wsUrl);

      ws.onmessage = (event) => {
        let data: any;
        try {
          data = JSON.parse(event.data);
        } catch (err) {
          console.error("[RX] failed to parse frame:", err, event.data);
          return;
        }

        // Handle errors from serial bridge — the bus never actually opened,
        // so don't leave activeEndpoint set (it was set optimistically in
        // onopen/connect() before we knew whether this would succeed).
        if (data.error) {
          setStatus(`Error: ${data.error}`);
          setActiveEndpoint(null);
          return;
        }

        if (data.status && !(data.format === "hex")) {
          setStatus(data.status);
          return;
        }
        if (data.message) {
          const isHex = data.format === "hex";
          const raw = isHex ? data.message : undefined;
          const display = isHex
            ? (data.message.match(/.{1,2}/g)?.join(' ').toUpperCase() ?? '')
            : data.message;
          const rx: Interaction = {
            type: 'rx',
            message: display,
            raw,
            timestamp: data.timestamp || new Date().toISOString()
          };
          setFeed(prev => [...prev.slice(-99), rx]);
          setRxCount(c => c + 1);
          rxFpsCounterRef.current++;
          const label = isSerial ? `Streaming (USB-CAN ${comPort})` : `Streaming (${protocol.toUpperCase()})`;
          setStatus(label);
        }
      };

      ws.onopen = () => {
        lastOpenAtRef.current = Date.now();
        // Hermes bus bridge config. For MQTT the backend just attaches to its
        // own embedded broker; for a real USB-CAN adapter the backend opens
        // that hardware directly for the lifetime of this WS connection.
        const cfg = isSerial
          ? canInterface === "canalystii"
            ? { interface: "canalystii", channel: channel ?? 0, bitrate: baudRate || 500000 }
            : canInterface === "usbcanfd"
              ? { interface: "usbcanfd", channel: channel ?? 0, bitrate: baudRate || 500000 }
              : canInterface === "kvaser"
                ? { interface: "kvaser", channel: channel ?? 0, bitrate: baudRate || 500000 }
                : { interface: "serial", com_port: comPort, baud_rate: baudRate || 115200 }
          : {
              interface: "mqtt",
              broker_host: ip || "localhost",
              broker_port: parseInt(port, 10) || 1883,
            };
        console.log("[WS] open — sending config", cfg);
        ws.send(JSON.stringify(cfg));
      };
      ws.onerror = (e) => console.error("[WS] error", e);
      ws.onclose = (e) => {
        console.log("[WS] closed", e.code, e.reason);
        // Only give up and clear the connection if the user actually clicked
        // Go OFF Bus — a WS can drop on its own (a missed ping, a brief
        // network blip) with no change in the user's actual intent to stay
        // connected. Without this, any transient drop permanently ended the
        // session until a manual reconnect, even mid-active-use.
        if (intentionalDisconnectRef.current) {
          setStatus("Disconnected");
          setActiveEndpoint(null);
          return;
        }
        // A connection that stayed open for a real stretch failing is a
        // genuine transient blip — retry fast. One that failed almost
        // immediately (another tab/window fighting over the same exclusive
        // hardware, a device that refuses to open right now, etc.) should
        // back off instead of hammering it in a tight loop.
        const stableForMs = Date.now() - lastOpenAtRef.current;
        reconnectDelayRef.current = stableForMs > 3000 ? 400 : Math.min(reconnectDelayRef.current * 2, 8000);
        setStatus("Bridge Disconnected — reconnecting...");
        setTimeout(() => {
          if (intentionalDisconnectRef.current) return;
          connect(ip, port, protocol, comPort, baudRate, canInterface, channel);
        }, reconnectDelayRef.current);
      };
      wsRef.current = ws;
    }
  };

  const sendMessage = async (msg: string | Uint8Array, displayAs?: string) => {
    const isBinary = msg instanceof Uint8Array;
    const display = displayAs ?? (isBinary
        ? Array.from(msg as Uint8Array).map(b => b.toString(16).padStart(2, '0')).join(' ')
        : (msg as string));

    const tx: Interaction = {
        type: 'tx',
        message: display,
        timestamp: new Date().toISOString()
    };
    setFeed(prev => [...prev.slice(-99), tx]);
    setTxCount(c => c + 1);
    txFpsCounterRef.current++;

    if (isTauri) {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        if (isBinary) {
          await invoke("send_bytes_to_server", { data: Array.from(msg as Uint8Array) });
        } else {
          await invoke("send_to_server", { message: msg as string });
        }
      } catch (e) {
        console.error("Failed to send natively:", e);
      }
    } else if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      if (isBinary) {
        wsRef.current.send(msg as Uint8Array);
      } else {
        wsRef.current.send(msg as string);
      }
    }
  };

  useEffect(() => {
    if (isTauri) {
      const unlistenData = listen<any>("tcp-data", (event) => {
        const isHex = event.payload.format === "hex";
        const raw = isHex ? event.payload.message : undefined;
        const display = isHex
          ? (event.payload.message.match(/.{1,2}/g)?.join(' ').toUpperCase() ?? '')
          : event.payload.message;
        const rx: Interaction = {
            type: 'rx',
            message: display,
            raw,
            timestamp: event.payload.timestamp
        };
        setFeed(prev => [...prev.slice(-99), rx]);
        setRxCount(c => c + 1);
        rxFpsCounterRef.current++;
        setStatus("Streaming Active (Native)");
      });
      
      const unlistenStatus = listen<string>("tcp-status", (event) => {
        setStatus(event.payload);
      });

      return () => {
        unlistenData.then(f => f());
        unlistenStatus.then(f => f());
      };
    }
  }, [isTauri]);

  return (
    <TcpContext.Provider value={{
        feed,
        status,
        activeEndpoint,
        isTauri,
        rxCount,
        txCount,
        rxFps,
        txFps,
        connect,
        sendMessage,
        disconnect,
        clearFeed,
        usbCanDevices,
        setUsbCanDevices,
        usbCanSelectedDevice,
        setUsbCanSelectedDevice,
        usbCanChannel,
        setUsbCanChannel
    }}>
      {children}
    </TcpContext.Provider>
  );
};

export const useTcp = () => {
  const context = useContext(TcpContext);
  if (context === undefined) {
    throw new Error("useTcp must be used within a TcpProvider");
  }
  return context;
};
