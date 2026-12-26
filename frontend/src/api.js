const getToken = () => window.location.hash.slice(1);

export async function api(path, method = "GET", body, isForm = false) {
  const headers = { Authorization: "Bearer " + getToken() };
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
      throw new Error("This link has expired. Send 'dashboard' on WhatsApp for a new one.");
    }
    if (res.status === 422) {
      throw new Error(detail || "Quiet hour must be later than the morning plan hour.");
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
