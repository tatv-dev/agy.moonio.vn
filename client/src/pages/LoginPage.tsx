import { useState, type FormEvent } from "react";
import {
  Eye,
  EyeOff,
  Lock,
  Terminal,
  AlertCircle,
  Sun,
  Moon,
} from "lucide-react";
import { api, ApiError } from "../lib/api";
import type { AuthUser } from "../lib/types";

interface LoginPageProps {
  hasUsers: boolean;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onSuccess: (user: AuthUser) => void;
}

export function LoginPage({
  hasUsers,
  theme,
  onToggleTheme,
  onSuccess,
}: LoginPageProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await api<{ user: AuthUser }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      });
      onSuccess(res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Login failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      className="min-h-screen flex flex-col items-center justify-center px-4"
      style={{ backgroundColor: "var(--bg)", color: "var(--text)" }}
    >
      <div className="absolute top-4 right-4">
        <button
          type="button"
          onClick={onToggleTheme}
          className="p-2 border cursor-pointer"
          style={{
            backgroundColor: "var(--surface)",
            borderColor: "var(--border)",
            color: "var(--muted)",
          }}
          title="Toggle theme"
        >
          {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
        </button>
      </div>

      <div
        className="w-full max-w-sm border p-6"
        style={{
          backgroundColor: "var(--surface)",
          borderColor: "var(--border)",
        }}
      >
        <div
          className="flex items-center gap-2.5 mb-5 pb-4 border-b"
          style={{ borderColor: "var(--border)" }}
        >
          <div
            className="w-8 h-8 flex items-center justify-center border"
            style={{
              backgroundColor: "var(--surface-2)",
              borderColor: "var(--border)",
            }}
          >
            <Terminal size={16} style={{ color: "var(--accent)" }} />
          </div>
          <div>
            <h1 className="text-sm font-semibold tracking-tight">
              AGY Control
            </h1>
            <p className="text-xs font-mono" style={{ color: "var(--muted)" }}>
              VPS Workspace Console
            </p>
          </div>
        </div>

        {!hasUsers && (
          <div
            className="mb-4 p-3 border text-xs flex items-start gap-2"
            style={{
              backgroundColor: "var(--surface-2)",
              borderColor: "var(--warning)",
              color: "var(--text)",
            }}
          >
            <AlertCircle
              size={15}
              className="shrink-0 mt-0.5"
              style={{ color: "var(--warning)" }}
            />
            <div>
              No user accounts exist in SQLite yet. Run on VPS:
              <code
                className="block mt-1 font-mono text-[11px]"
                style={{ color: "var(--muted)" }}
              >
                npm run create-user -- --username admin --password ...
              </code>
            </div>
          </div>
        )}

        {error && (
          <div
            className="mb-4 p-2.5 border text-xs flex items-center gap-2"
            style={{
              backgroundColor: "var(--surface-2)",
              borderColor: "var(--danger)",
              color: "var(--danger)",
            }}
          >
            <AlertCircle size={14} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              className="block text-xs font-medium mb-1.5"
              style={{ color: "var(--muted)" }}
            >
              Username
            </label>
            <input
              type="text"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full px-3 py-2 text-sm border outline-none font-mono"
              style={{
                backgroundColor: "var(--bg)",
                borderColor: "var(--border)",
                color: "var(--text)",
              }}
              placeholder="Enter username"
            />
          </div>

          <div>
            <label
              className="block text-xs font-medium mb-1.5"
              style={{ color: "var(--muted)" }}
            >
              Password
            </label>
            <div className="relative">
              <input
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 py-2 pr-9 text-sm border outline-none font-mono"
                style={{
                  backgroundColor: "var(--bg)",
                  borderColor: "var(--border)",
                  color: "var(--text)",
                }}
                placeholder="Enter password"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
                style={{ color: "var(--muted)" }}
                aria-label="Toggle password visibility"
              >
                {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2 px-3 text-sm font-medium flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            style={{
              backgroundColor: "var(--accent)",
              color: "var(--accent-fg)",
            }}
          >
            <Lock size={14} />
            <span>{loading ? "Signing in..." : "Sign In"}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
