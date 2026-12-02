import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { api, tokens } from "./api";
import { disablePush } from "./push";
import type { Me } from "./types";

interface AuthState {
  user: Me | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  const loadMe = useCallback(async () => {
    if (!tokens.access) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      setUser(await api<Me>("/api/auth/me/"));
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMe();
    const onLogout = () => setUser(null);
    window.addEventListener("auth:logout", onLogout);
    return () => window.removeEventListener("auth:logout", onLogout);
  }, [loadMe]);

  const login = async (email: string, password: string) => {
    const data = await api<{ access: string; refresh: string }>("/api/auth/login/", {
      method: "POST",
      json: { email, password },
    });
    tokens.set(data.access, data.refresh);
    await loadMe();
  };

  const logout = async () => {
    // Stop browser push on this machine first (needs the token), so the next person here doesn't get our alerts.
    await disablePush().catch(() => {});
    // Revoke the refresh token on the server, so a copy of it (stolen or left behind) can't sign back in.
    const refresh = tokens.refresh;
    if (refresh) await fetch("/api/auth/logout/", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ refresh }) }).catch(() => {});
    tokens.clear();
    setUser(null);
  };

  return <AuthContext.Provider value={{ user, loading, login, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
