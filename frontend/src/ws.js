// WebSocket helper with automatic reconnect.

export function openEventStream(onEvent, onStatus) {
  let socket = null;
  let stopped = false;
  let backoff = 500;

  function connect() {
    if (stopped) return;
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/ws`;
    socket = new WebSocket(url);

    socket.onopen = () => {
      backoff = 500;
      onStatus?.("online");
    };
    socket.onmessage = (ev) => {
      try {
        onEvent(JSON.parse(ev.data));
      } catch (e) {
        console.error("Bad WS payload", e);
      }
    };
    socket.onclose = () => {
      onStatus?.("offline");
      if (stopped) return;
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 5000);
    };
    socket.onerror = () => { try { socket.close(); } catch { /* ignore */ } };
  }

  connect();
  return () => {
    stopped = true;
    try { socket?.close(); } catch { /* ignore */ }
  };
}
