const TOKEN_KEY = "lockin_auth_token";

export function getToken() {
  const hash = window.location.hash.slice(1);
  if (hash && hash.includes(".")) {
    try {
      localStorage.setItem(TOKEN_KEY, hash);
    } catch {}
    return hash;
  }
  try {
    return localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

export function setStoredToken(token) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {}
  try {
    window.history.replaceState(null, "", window.location.pathname);
  } catch {}
}

export function clearStoredToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {}
  try {
    window.history.replaceState(null, "", window.location.pathname);
  } catch {}
}

export async function api(path, method = "GET", body, isForm = false) {
  const token = getToken();
  const headers = {};
  if (token) headers.Authorization = "Bearer " + token;
  if (!isForm && body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(path, {
    method,
    headers,
    body: isForm ? body : body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let detail = "";
    try {
      detail = (await res.json()).detail || "";
    } catch {}
    if (res.status === 401) {
      if (!path.startsWith("/api/auth/")) {
        clearStoredToken();
        window.dispatchEvent(new Event("lockin:auth-expired"));
      }
      throw new Error(detail || "Session expired — please log in again.");
    }
    if (res.status === 422) {
      throw new Error(detail || "Please check your input and try again.");
    }
    throw new Error(detail || "Couldn't reach the server. Try again.");
  }
  return res.json();
}

export function fmtHour(h) {
  const hr = ((Number(h) % 24) + 24) % 24;
  return `${hr % 12 || 12}:00 ${hr < 12 ? "AM" : "PM"}`;
}

export function fmtDue(iso) {
  try {
    return new Date(iso).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function toISTIso(localVal) {
  return localVal ? `${localVal}:00+05:30` : null;
}

export function plusMinutesIST(mins) {
  const later = new Date(Date.now() + mins * 60 * 1000);
  const ist = new Date(later.getTime() + 5.5 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return `${ist.getUTCFullYear()}-${p(ist.getUTCMonth() + 1)}-${p(ist.getUTCDate())}T${p(ist.getUTCHours())}:${p(ist.getUTCMinutes())}:00+05:30`;
}

export function initials(name = "") {
  return (
    name
      .trim()
      .split(/\s+/)
      .map((w) => w[0])
      .slice(0, 2)
      .join("") || "?"
  ).toUpperCase();
}
