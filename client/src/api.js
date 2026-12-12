const TOKEN_KEY = "convo_notes_jwt_token";

export function getToken() {
  try {
    return (
      window.sessionStorage.getItem(TOKEN_KEY) ||
      window.localStorage.getItem(TOKEN_KEY) ||
      ""
    );
  } catch {
    return "";
  }
}

export function setToken(token) {
  try {
    if (token) {
      window.sessionStorage.setItem(TOKEN_KEY, token);
    }
  } catch {
    // ignore storage errors
  }
}

export function clearToken() {
  try {
    window.sessionStorage.removeItem(TOKEN_KEY);
    window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore storage errors
  }
}

export async function apiRequest(path, options = {}) {
  const token = getToken();
  const isFormData = options.body instanceof FormData;
  const headers = {
    ...(isFormData ? {} : { "Content-Type": "application/json" }),
    ...(options.headers || {}),
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(path, {
    ...options,
    headers,
  });

  if (response.status === 401 && !path.startsWith("/api/auth/login")) {
    clearToken();
  }

  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const data = await response.json();
    if (!response.ok) {
      const err = new Error(data.error || `Request failed (${response.status})`);
      err.status = response.status;
      throw err;
    }
    return data;
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    const message =
      text && text.trim()
        ? text
        : response.status === 500
        ? "Server unreachable or returned HTTP 500. Ensure the backend (`npm start`) and database are running."
        : `Request failed (${response.status})`;
    const err = new Error(message);
    err.status = response.status;
    throw err;
  }

  return response;
}

function triggerFileDownload(blob, filename) {
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
}

export async function downloadPatientSoapArchive(visitId, filename = `Patient_SOAP_${visitId}.txt`) {
  const token = getToken();
  const response = await fetch(`/api/patient-portal/visits/${visitId}/soap-archive`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    throw new Error(errData.error || "Unable to download patient SOAP archive.");
  }

  const blob = await response.blob();
  triggerFileDownload(blob, filename);
}

export async function downloadDoctorSoapArchive(visitId, filename = `SOAP_Archive_${visitId}.txt`) {
  const token = getToken();
  const response = await fetch(`/api/visits/${visitId}/soap-archive`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    throw new Error(errData.error || "Unable to download doctor SOAP archive.");
  }

  const blob = await response.blob();
  triggerFileDownload(blob, filename);
}
