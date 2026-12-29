import React, { useState } from "react";
import { motion } from "framer-motion";
import { ArrowRight, LogIn, UserPlus } from "lucide-react";
import { api, setStoredToken } from "./api.js";

export default function AuthScreen({ onAuth, initialError = "" }) {
  const [mode, setMode] = useState("login"); // login | signup
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(initialError);

  async function submit(e) {
    e.preventDefault();
    setErr("");
    setBusy(true);
    try {
      const path = mode === "signup" ? "/api/auth/signup" : "/api/auth/login";
      const payload =
        mode === "signup"
          ? { name: name.trim(), email: email.trim(), password, phone: phone.trim() }
          : { email: email.trim(), password };
      const res = await api(path, "POST", payload);
      setStoredToken(res.token);
      onAuth();
    } catch (error) {
      setErr(error.message || "Authentication failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-screen">
      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
        className="auth-card"
      >
        <div className="auth-brand">
          <div className="brand-mark" style={{ width: "3rem", height: "3rem" }}>
            <img src="/dashboard/logo.png" alt="Lock In" style={{ width: "100%", height: "100%", objectFit: "contain" }} />
          </div>
          <div>
            <h1 style={{ margin: 0, fontSize: "1.5rem" }}>Lock In</h1>
            <small>Stop procrastinating. One tiny step at a time.</small>
          </div>
        </div>

        <div className="auth-tabs">
          <button
            type="button"
            className={`filter-pill${mode === "login" ? " active" : ""}`}
            onClick={() => {
              setMode("login");
              setErr("");
            }}
          >
            <LogIn size={13} style={{ marginRight: "0.3rem", verticalAlign: "-2px" }} />
            Log in
          </button>
          <button
            type="button"
            className={`filter-pill${mode === "signup" ? " active" : ""}`}
            onClick={() => {
              setMode("signup");
              setErr("");
            }}
          >
            <UserPlus size={13} style={{ marginRight: "0.3rem", verticalAlign: "-2px" }} />
            Create account
          </button>
        </div>

        <form onSubmit={submit}>
          {mode === "signup" && (
            <label>
              Your name
              <input
                type="text"
                maxLength={60}
                placeholder="e.g., Vaibhav Pai"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </label>
          )}

          <label>
            Email
            <input
              type="email"
              maxLength={120}
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </label>

          <label>
            Password
            <input
              type="password"
              minLength={mode === "signup" ? 6 : 1}
              maxLength={128}
              placeholder={mode === "signup" ? "At least 6 characters" : "Enter your password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>

          {mode === "signup" && (
            <label>
              WhatsApp number <small>(optional — syncs with the WhatsApp bot)</small>
              <input
                type="tel"
                maxLength={20}
                placeholder="e.g., 919876543210"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </label>
          )}

          {err && (
            <div className="auth-err" role="alert">
              {err}
            </div>
          )}

          <button
            type="submit"
            className="btn sun"
            disabled={busy}
            style={{ width: "100%", marginTop: "0.85rem", justifyContent: "center", padding: "0.72rem" }}
          >
            {busy ? "Please wait…" : mode === "signup" ? "Create account & Lock In" : "Log in"}
            {!busy && <ArrowRight size={15} />}
          </button>
        </form>

        <div className="auth-note">
          <small>
            Already use the WhatsApp bot? Send <strong>dashboard</strong> on WhatsApp anytime for a direct 24-hour login link.
          </small>
        </div>
      </motion.div>
    </div>
  );
}
