// The backend (ota.main) always listens on port 8100, on whatever host the
// page itself was loaded from — localhost when run locally, the machine's
// LAN IP when a teammate opens it over the network. Hardcoding
// "localhost"/"127.0.0.1" here would only ever resolve to the *viewer's own
// machine*, breaking every API/WS call for anyone but the host itself.
const BACKEND_PORT = 8100;

const host = typeof window !== "undefined" ? window.location.hostname : "localhost";

export const API_BASE = `${typeof window !== "undefined" ? window.location.protocol : "http:"}//${host}:${BACKEND_PORT}`;
export const WS_BASE = `${typeof window !== "undefined" && window.location.protocol === "https:" ? "wss:" : "ws:"}//${host}:${BACKEND_PORT}`;
