import { FormEvent, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { AuthShell } from "./Login";

export default function SetPassword() {
  const [params] = useSearchParams();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) return setError("Passwords don't match.");
    setBusy(true);
    setError("");
    try {
      await api("/api/auth/set-password/", {
        method: "POST",
        json: { uid: params.get("uid"), token: params.get("token"), password },
      });
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.field("password") ?? err.field("token") ?? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };

  if (done)
    return (
      <AuthShell title="Password set" subtitle="You're all set.">
        <p className="mb-4 text-sm text-slate-600">You can now log in with your work email.</p>
        <Link to="/login" className="btn-primary w-full py-2.5">Go to login</Link>
      </AuthShell>
    );

  return (
    <AuthShell title="Set your password" subtitle="Choose a password to activate your account.">
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label className="label" htmlFor="pw">New password</label>
          <input id="pw" type="password" className="input py-2.5" value={password} onChange={(e) => setPassword(e.target.value)} minLength={8} required />
          <p className="mt-1 text-xs text-slate-500">At least 8 characters, not only numbers.</p>
        </div>
        <div>
          <label className="label" htmlFor="pw2">Confirm password</label>
          <input id="pw2" type="password" className="input py-2.5" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <button className="btn-primary w-full py-2.5" disabled={busy}>Set password</button>
      </form>
    </AuthShell>
  );
}
