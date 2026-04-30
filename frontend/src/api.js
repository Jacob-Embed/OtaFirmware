// Lightweight wrapper around fetch() that throws on non-2xx and returns JSON.
const TOKEN_KEY = "ota.auth.token";

export const authToken = {
  get:   () => localStorage.getItem(TOKEN_KEY) || "",
  set:   (t) => localStorage.setItem(TOKEN_KEY, t),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

async function call(method, url, body, isForm = false) {
  const opts = { method, headers: {} };
  const tok = authToken.get();
  if (tok) opts.headers["Authorization"] = `Bearer ${tok}`;
  if (body !== undefined) {
    if (isForm) {
      opts.body = body;
    } else {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
  }
  const res = await fetch(url, opts);
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = { detail: text }; }
  }
  if (!res.ok) {
    const detail = data?.detail || `${res.status} ${res.statusText}`;
    throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
  return data;
}

export const api = {
  // auth
  signup:           (body)        => call("POST", "/api/auth/signup", body),
  login:            (body)        => call("POST", "/api/auth/login", body),
  logout:           ()            => call("POST", "/api/auth/logout"),
  me:               ()            => call("GET",  "/api/auth/me"),
  checkConnectPwd:  (password)    => call("POST", "/api/auth/connect-password", { password }),
  // session
  state:           ()  => call("GET", "/api/state"),
  canInterfaces:   ()  => call("GET", "/api/can/interfaces"),
  // firmware
  uploadFirmware: (file, allowAnyFlash = false) => {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("allow_any_flash", allowAnyFlash ? "true" : "false");
    return call("POST", "/api/firmware/upload", fd, true);
  },
  convert:    (out_path)    => call("POST", "/api/firmware/convert", { out_path }),
  // ota lifecycle
  connect:    (kind, opts)  => call("POST", "/api/connect", { kind, options: opts }),
  disconnect: ()            => call("POST", "/api/disconnect"),
  start:      (force)       => call("POST", "/api/start", { force_downgrade: !!force }),
  abort:      ()            => call("POST", "/api/abort"),
  saveLog:    (path, content) => call("POST", "/api/log/save", { path, content }),
  // devices
  listDevices:   ()          => call("GET",    "/api/devices"),
  saveDevice:    (profile)   => call("POST",   "/api/devices", profile),
  deleteDevice:  (id)        => call("DELETE", `/api/devices/${id}`),
  // history
  listHistory:   ()          => call("GET",    "/api/history"),
  clearHistory:  ()          => call("DELETE", "/api/history"),
  // settings
  getSettings:   ()          => call("GET",    "/api/settings"),
  putSettings:   (patch)     => call("PUT",    "/api/settings", patch),
  // diagnostics
  diagStatus:    ()          => call("POST",   "/api/diagnostics/status"),
  // tools
  crcOf:         (file)      => {
    const fd = new FormData();
    fd.append("file", file);
    return call("POST", "/api/tools/crc", fd, true);
  },
};
