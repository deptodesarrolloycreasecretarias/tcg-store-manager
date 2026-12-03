import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { onUnauthorized, session } from "../api/client";
import { api } from "../api/endpoints";
import type { LoginResponse, User } from "../api/types";
import { clearPhotoCache } from "../hooks/useCustomerPhoto";

type AuthState = {
  user: User | null;
  /** true mientras se valida una sesión guardada al arrancar. */
  checking: boolean;
  isAdmin: boolean;
  login: (userId: number, pin: string) => Promise<User>;
  acceptLogin: (res: LoginResponse) => void;
  logout: () => Promise<void>;
  /** Cierra la sesión local sin llamar a la API (p. ej. sesión revocada desde la PC principal). */
  endSession: () => void;
};

const Ctx = createContext<AuthState | null>(null);

function readStoredUser(): User | null {
  const raw = session.getUserRaw();
  if (!raw || !session.getToken()) return null;
  try {
    return JSON.parse(raw) as User;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(readStoredUser);
  const [checking, setChecking] = useState<boolean>(() => !!session.getToken());
  const navigate = useNavigate();
  const qc = useQueryClient();

  // Ante un 401 en cualquier petición autenticada: limpiar y volver al login.
  useEffect(() => {
    onUnauthorized(() => {
      setUser(null);
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "settings" && q.queryKey[0] !== "setup-status" });
      navigate("/login", { replace: true });
    });
    return () => onUnauthorized(null);
  }, [navigate, qc]);

  // Validar la sesión guardada.
  useEffect(() => {
    if (!session.getToken()) return;
    let alive = true;
    api
      .me()
      .then((u) => {
        if (!alive) return;
        setUser(u);
        session.setUser(JSON.stringify(u));
      })
      .catch(() => {
        /* 401 ya lo maneja onUnauthorized; un error de red conserva la sesión local */
      })
      .finally(() => alive && setChecking(false));
    return () => {
      alive = false;
    };
  }, []);

  const acceptLogin = useCallback((res: LoginResponse) => {
    session.set(res.token, JSON.stringify(res.user));
    setUser(res.user);
    setChecking(false);
  }, []);

  const login = useCallback(
    async (userId: number, pin: string) => {
      const res = await api.login(userId, pin);
      acceptLogin(res);
      return res.user;
    },
    [acceptLogin],
  );

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      /* aunque falle, cerramos la sesión local */
    }
    session.clear();
    setUser(null);
    clearPhotoCache();
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "settings" && q.queryKey[0] !== "setup-status" });
    navigate("/login", { replace: true });
  }, [navigate, qc]);

  const endSession = useCallback(() => {
    session.clear();
    setUser(null);
    clearPhotoCache();
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "settings" && q.queryKey[0] !== "setup-status" });
    navigate("/login", { replace: true });
  }, [navigate, qc]);

  const value = useMemo<AuthState>(
    () => ({ user, checking, isAdmin: user?.role === "ADMIN", login, acceptLogin, logout, endSession }),
    [user, checking, login, acceptLogin, logout, endSession],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth debe usarse dentro de AuthProvider");
  return v;
}
