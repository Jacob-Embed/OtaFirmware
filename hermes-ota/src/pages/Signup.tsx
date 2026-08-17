import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useHermes } from "@/contexts/HermesContext";

const MIN_PASSWORD_LEN = 8;
// Matches the backend's OTP validity (HERMES_OTP_EXPIRES_MINUTES).
const RESEND_COOLDOWN_S = 5 * 60;

function formatCooldown(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default function Signup() {
  const { sendSignupOtp, signup } = useHermes();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [otp, setOtp] = useState("");
  // Two steps: fill in details -> a code is emailed -> enter it to finish.
  // Splitting this out (rather than a single form) is what actually proves
  // the operator controls that inbox before an account gets created.
  const [otpSent, setOtpSent] = useState(false);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  // The address the code was actually delivered to — normally the same as
  // `email`, but the backend can redirect every OTP to one fixed inbox
  // (HERMES_OTP_STATIC_RECIPIENT), so this is what gets shown, not `email`.
  const [sentTo, setSentTo] = useState("");

  useEffect(() => {
    const id = setInterval(() => setResendCooldown((s) => (s > 0 ? s - 1 : 0)), 1000);
    return () => clearInterval(id);
  }, []);

  const validateDetails = (): boolean => {
    if (username.trim().length < 3) {
      toast.error("Username must be at least 3 characters");
      return false;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      toast.error("Enter a valid email address");
      return false;
    }
    if (password !== confirm) {
      toast.error("Passwords don't match");
      return false;
    }
    if (password.length < MIN_PASSWORD_LEN) {
      toast.error(`Password must be at least ${MIN_PASSWORD_LEN} characters`);
      return false;
    }
    return true;
  };

  const onSendOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateDetails()) return;
    setSendingOtp(true);
    try {
      const recipient = await sendSignupOtp(email.trim());
      setSentTo(recipient);
      setOtpSent(true);
      setResendCooldown(RESEND_COOLDOWN_S);
      toast.success(`Verification code sent to ${recipient}`);
    } catch (err) {
      toast.error("Couldn't send verification code", { description: String(err) });
    } finally {
      setSendingOtp(false);
    }
  };

  const onVerifyAndSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (otp.trim().length !== 6) {
      toast.error("Enter the 6-digit code from your email");
      return;
    }
    setVerifying(true);
    try {
      await signup(username.trim(), email.trim(), password, otp.trim());
      navigate("/", { replace: true });
    } catch (err) {
      toast.error("Signup failed", { description: String(err) });
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader className="items-center text-center space-y-2">
          <img src="/logo.jpg" alt="Embed I/O Monitoring" className="h-10 w-10 rounded" />
          <CardTitle>Create an account</CardTitle>
          <CardDescription>Embed I/O Monitoring operator signup</CardDescription>
        </CardHeader>
        <CardContent>
          {!otpSent ? (
            <form onSubmit={onSendOtp} className="space-y-4" autoComplete="off">
              <div className="space-y-2">
                <Label htmlFor="username">Username</Label>
                <Input id="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus required minLength={3} autoComplete="off" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="off" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">Password</Label>
                <div className="relative">
                  <Input
                    id="password"
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    minLength={MIN_PASSWORD_LEN}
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
              <div className="space-y-2">
                <Label htmlFor="confirm">Confirm password</Label>
                <Input id="confirm" type={showPassword ? "text" : "password"} value={confirm} onChange={(e) => setConfirm(e.target.value)} required minLength={MIN_PASSWORD_LEN} autoComplete="new-password" />
              </div>
              <Button type="submit" className="w-full gap-2" disabled={sendingOtp}>
                {sendingOtp && <Loader2 className="h-4 w-4 animate-spin" />}
                Send verification code
              </Button>
            </form>
          ) : (
            <form onSubmit={onVerifyAndSignup} className="space-y-4" autoComplete="off">
              <p className="text-xs text-muted-foreground">
                A 6-digit code was sent to <span className="font-medium text-foreground">{sentTo}</span>.
                Enter it below to finish creating your account. It's valid for 5 minutes — use Resend if it expires.
              </p>
              <div className="space-y-2">
                <Label htmlFor="otp">Verification code</Label>
                <Input
                  id="otp"
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  inputMode="numeric"
                  autoFocus
                  required
                  maxLength={6}
                  className="text-center tracking-[0.5em] font-mono text-lg"
                  autoComplete="off"
                />
              </div>
              <Button type="submit" className="w-full gap-2" disabled={verifying}>
                {verifying && <Loader2 className="h-4 w-4 animate-spin" />}
                Verify &amp; create account
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="w-full text-xs"
                disabled={sendingOtp || resendCooldown > 0}
                onClick={async () => {
                  setSendingOtp(true);
                  try {
                    const recipient = await sendSignupOtp(email.trim());
                    setSentTo(recipient);
                    setResendCooldown(RESEND_COOLDOWN_S);
                    toast.success("Code resent");
                  } catch (err) {
                    toast.error("Couldn't resend code", { description: String(err) });
                  } finally {
                    setSendingOtp(false);
                  }
                }}
              >
                {resendCooldown > 0 ? `Resend code (${formatCooldown(resendCooldown)})` : "Resend code"}
              </Button>
              <Button type="button" variant="link" className="w-full text-xs" onClick={() => setOtpSent(false)}>
                Change details
              </Button>
            </form>
          )}
          <p className="text-xs text-muted-foreground text-center mt-4">
            Already have an account? <Link to="/login" className="text-primary hover:underline">Sign in</Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
