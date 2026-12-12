import React, { useEffect, useState } from "react";
import { LogIn, ShieldCheck, Stethoscope, User } from "lucide-react";
import { apiRequest, clearToken, getToken, setToken } from "./api";
import DoctorWorkspace from "./components/DoctorWorkspace";
import PatientPortal from "./components/PatientPortal";

export default function App() {
  const [user, setUser] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [portalRole, setPortalRole] = useState("doctor");
  const [email, setEmail] = useState("dr.anjali@convo.local");
  const [password, setPassword] = useState("Doctor@123");
  const [authError, setAuthError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const token = getToken();
    if (!token) {
      setCheckingSession(false);
      return;
    }

    apiRequest("/api/auth/me")
      .then((data) => {
        if (data?.user?.role === "doctor" || data?.user?.role === "patient") {
          setUser(data.user);
        } else {
          clearToken();
        }
      })
      .catch(() => {
        clearToken();
      })
      .finally(() => {
        setCheckingSession(false);
      });
  }, []);

  const handlePortalSwitch = (role) => {
    setPortalRole(role);
    setAuthError("");
    if (role === "doctor") {
      setEmail("dr.anjali@convo.local");
      setPassword("Doctor@123");
    } else {
      setEmail("arjun@convo.local");
      setPassword("Patient@123");
    }
  };

  const handleLogin = async (e) => {
    e.preventDefault();
    setAuthError("");
    setSubmitting(true);
    try {
      const data = await apiRequest("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password, role: portalRole }),
      });
      setToken(data.token);
      setUser(data.user);
    } catch (err) {
      setAuthError(err.message || "Sign in failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = () => {
    clearToken();
    setUser(null);
    setAuthError("");
  };

  if (checkingSession) {
    return (
      <div className="auth-page">
        <div className="auth-card" style={{ textAlign: "center" }}>
          <p style={{ margin: 0, color: "var(--text-secondary)", fontWeight: 600 }}>
            Loading Convo Assistant...
          </p>
        </div>
      </div>
    );
  }

  // Strict portal role guards
  if (user) {
    if (user.role === "doctor") {
      return <DoctorWorkspace user={user} onLogout={handleLogout} />;
    }
    if (user.role === "patient") {
      return <PatientPortal user={user} onLogout={handleLogout} />;
    }
    return (
      <div className="auth-page">
        <div className="auth-card">
          <div className="banner banner-error">
            Unsupported portal role ({user.role}). Please sign in as a doctor or patient.
          </div>
          <button
            type="button"
            className="btn btn-primary btn-full"
            style={{ marginTop: 14 }}
            onClick={handleLogout}
          >
            Return to Sign In
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
          <div
            style={{
              width: 38,
              height: 38,
              borderRadius: 10,
              background: "var(--bg-pill-purple)",
              color: "var(--purple-600)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Stethoscope size={20} />
          </div>
          <div>
            <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>Convo Assistant</h1>
            <p style={{ margin: 0, fontSize: 12.5, color: "var(--text-secondary)" }}>
              Sarvam AI Multilingual Voice · Dual-Consent Zero Storage · English SOAP
            </p>
          </div>
        </div>

        <div className="role-switch" role="tablist" aria-label="Portal selection">
          <button
            type="button"
            className={portalRole === "doctor" ? "active" : ""}
            onClick={() => handlePortalSwitch("doctor")}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Stethoscope size={15} /> Doctor Portal
            </span>
          </button>
          <button
            type="button"
            className={portalRole === "patient" ? "active" : ""}
            onClick={() => handlePortalSwitch("patient")}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <User size={15} /> Patient Portal
            </span>
          </button>
        </div>

        {authError && (
          <div className="banner banner-error" style={{ marginBottom: 12 }}>
            {authError}
          </div>
        )}

        <form onSubmit={handleLogin}>
          <div style={{ marginBottom: 12 }}>
            <label className="field-label" htmlFor="login-email">
              Portal Email
            </label>
            <input
              id="login-email"
              type="email"
              className="input-control"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>

          <div style={{ marginBottom: 16 }}>
            <label className="field-label" htmlFor="login-password">
              Password
            </label>
            <input
              id="login-password"
              type="password"
              className="input-control"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          <button type="submit" className="btn btn-primary btn-full" disabled={submitting}>
            <LogIn size={16} />
            {submitting
              ? "Signing in..."
              : `Sign In to ${portalRole === "doctor" ? "Doctor" : "Patient"} Portal`}
          </button>
        </form>

        <div className="demo-box">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12,
              fontWeight: 600,
              color: "var(--text-secondary)",
            }}
          >
            <ShieldCheck size={14} color="#6d28d9" />
            Quick Demo Accounts (for two-tab WebRTC & consent testing)
          </div>
          <div className="demo-grid">
            <button
              type="button"
              className="btn btn-outline-purple btn-sm"
              onClick={() => {
                setPortalRole("doctor");
                setEmail("dr.anjali@convo.local");
                setPassword("Doctor@123");
              }}
            >
              Dr. Anjali Rao
            </button>
            <button
              type="button"
              className="btn btn-outline-purple btn-sm"
              onClick={() => {
                setPortalRole("patient");
                setEmail("arjun@convo.local");
                setPassword("Patient@123");
              }}
            >
              Arjun Menon (PAT-103)
            </button>
            <button
              type="button"
              className="btn btn-outline-purple btn-sm"
              onClick={() => {
                setPortalRole("patient");
                setEmail("meera@convo.local");
                setPassword("Patient@123");
              }}
            >
              Meera Krishnan (PAT-102)
            </button>
            <button
              type="button"
              className="btn btn-outline-purple btn-sm"
              onClick={() => {
                setPortalRole("patient");
                setEmail("ravi@convo.local");
                setPassword("Patient@123");
              }}
            >
              Ravi Kumar (PAT-101)
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
