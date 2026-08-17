import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useHermes } from "@/contexts/HermesContext";

// Deliberately NOT the browser's native autofill (autoComplete="off" below on
// every field) — that would silently re-populate these fields on every visit
// regardless of whether the operator ever checked "Remember me". Instead this
// is the only thing that pre-fills the form, and only when it was explicitly
// opted into. Note: this stores the raw password in localStorage — an
// explicit tradeoff requested for this internal tool, not a general default
// to copy elsewhere.
const REMEMBER_KEY = "hermes.rememberedLogin";

interface RememberedLogin {
  username: string;
  password: string;
}

function loadRemembered(): RememberedLogin | null {
  try {
    const raw = window.localStorage.getItem(REMEMBER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed?.username === "string" && typeof parsed?.password === "string") return parsed;
  } catch {
    /* corrupt/blocked storage — just don't pre-fill */
  }
  return null;
}

export default function Login() {
  const { login } = useHermes();
  const navigate = useNavigate();
  const location = useLocation();
  const remembered = loadRemembered();
  const [username, setUsername] = useState(remembered?.username ?? "");
  const [password, setPassword] = useState(remembered?.password ?? "");
  const [rememberMe, setRememberMe] = useState(remembered !== null);
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const from = (location.state as { from?: string })?.from || "/";

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      await login(username.trim(), password);
      if (rememberMe) {
        window.localStorage.setItem(REMEMBER_KEY, JSON.stringify({ username: username.trim(), password }));
      } else {
        window.localStorage.removeItem(REMEMBER_KEY);
      }
      navigate(from, { replace: true });
    } catch (err) {
      toast.error("Login failed", { description: String(err) });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader className="items-center text-center space-y-2">
          <img src="/logo.jpg" alt="Embed I/O Monitoring" className="h-10 w-10 rounded" />
          <CardTitle>Sign in to Embed I/O Monitoring</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={onSubmit} className="space-y-4" autoComplete="off">
            {/* Decoy fields — Chrome/Edge largely ignore autoComplete="off" on
                login forms and offer to fill a saved password regardless.
                Giving THESE the classic username/password name/type/autoComplete
                combo (hidden off-screen, never focusable) gives the browser's
                autofill heuristic somewhere to land instead of the real fields
                below, which use unrelated names so nothing matches them. */}
            <input type="text" name="username" autoComplete="username" tabIndex={-1} aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 opacity-0" />
            <input type="password" name="password" autoComplete="current-password" tabIndex={-1} aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 opacity-0" />
            <div className="space-y-2">
              <Label htmlFor="hermes-login-user">Username</Label>
              <Input id="hermes-login-user" name="hermes-login-user" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus required autoComplete="off" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="hermes-login-pass">Password</Label>
              <div className="relative">
                <Input
                  id="hermes-login-pass"
                  name="hermes-login-pass"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="new-password"
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  tabIndex={-1}
                  className="absolute right-0 top-0 h-full px-3 flex items-center text-muted-foreground hover:text-foreground"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Checkbox id="remember-me" checked={rememberMe} onCheckedChange={(c) => setRememberMe(c === true)} />
              <Label htmlFor="remember-me" className="text-xs font-normal cursor-pointer">Remember me</Label>
            </div>
            <Button type="submit" className="w-full gap-2" disabled={loading}>
              {loading && <Loader2 className="h-4 w-4 animate-spin" />}
              Sign in
            </Button>
          </form>
          <p className="text-xs text-muted-foreground text-center mt-4">
            No account? <Link to="/signup" className="text-primary hover:underline">Sign up</Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
