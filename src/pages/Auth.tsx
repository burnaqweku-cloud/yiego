import Band from "@/components/layout/Band";
import { useEffect, useMemo, useState } from "react";
import { pendingInvite } from "@/lib/referrals";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { CheckCircle2, Eye, EyeOff, Loader2, Lock, Mail, Phone, SquarePlus, UserRound } from "lucide-react";
import { toast } from "sonner";
import Wordmark from "@/components/brand/Wordmark";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useAuth } from "@/store/auth-context";
import { myAgentStatus } from "@/lib/agents";
import { deviceKind, runningAsApp } from "@/lib/appInstall";

type Mode = "login" | "signup" | "forgot" | "check-email";

function safeNext(value: string | null) {
  // After authenticating, land in the app (the shop) — not the marketing home.
  return value?.startsWith("/") && !value.startsWith("//") && !value.startsWith("/auth") ? value : "/shop";
}

function friendlyAuthError(error: unknown) {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  if (message.includes("invalid login")) return "The email or password is incorrect.";
  if (message.includes("already registered") || message.includes("already been registered")) return "An account already exists with this email.";
  if (message.includes("rate limit")) return "Too many attempts. Please wait a moment and try again.";
  if (message.includes("weak password")) return "Choose a stronger password with at least 8 characters.";
  return "We couldn't complete that request. Please check your details and try again.";
}

function strongEnough(password: string) {
  return password.length >= 8 && /[a-z]/.test(password) && /[A-Z]/.test(password) && /\d/.test(password);
}

export default function Auth() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const nextPath = useMemo(() => safeNext(searchParams.get("next")), [searchParams]);
  const explicitNext = Boolean(searchParams.get("next"));
  // fromAuth tells the next page it was opened by signing in (the agent pay screen's Back then goes home, not to /auth).
  const go = async () => { if (!explicitNext) { sessionStorage.removeItem("yg-agent-browse"); const me = await myAgentStatus(); if (me?.is_agent) { navigate("/agent", { replace: true, state: { fromAuth: true } }); return; } } navigate(nextPath, { replace: true, state: { fromAuth: true } }); };
  const requestedMode = searchParams.get("mode") === "signup" ? "signup" : searchParams.get("mode") === "forgot" ? "forgot" : "login";
  const { signIn, signUp, resetPassword, isAuthenticated, loading } = useAuth();
  const [mode, setMode] = useState<Mode>(requestedMode);
  const [submitting, setSubmitting] = useState(false);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => {
    if (!loading && isAuthenticated) void go();
  }, [isAuthenticated, loading, navigate, nextPath]); // eslint-disable-line react-hooks/exhaustive-deps

  const phoneValid = /^0\d{9}$/.test(phone);
  const passwordValid = strongEnough(password);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (mode === "signup" && (!phoneValid || !passwordValid)) return;
    setSubmitting(true);
    try {
      if (mode === "login") {
        await signIn(email.trim(), password);
        toast.success("Welcome back to DataYego");
        void go();
      } else if (mode === "signup") {
        const result = await signUp({ fullName: fullName.trim(), email: email.trim(), phone, password });
        if (result.requiresEmailConfirmation) {
          setMode("check-email");
        } else {
          toast.success("Your DataYego account is ready");
          void go();
        }
      }
    } catch (error) {
      toast.error(friendlyAuthError(error));
    } finally {
      setSubmitting(false);
    }
  };

  const sendReset = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    try {
      await resetPassword(email.trim());
      setMode("check-email");
    } catch (error) {
      toast.error(friendlyAuthError(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="site yg-auth">
      <main className="yg-auth__main">
        <Band
          className="yg-band--auth"
          kicker={<Link to="/" className="inline-flex items-center" aria-label="DataYego — home"><Wordmark className="h-[26px]" /></Link>}
          title={mode === "check-email" ? "Check your email" : mode === "forgot" ? "Reset your password" : mode === "login" ? "Sign in" : "Join DataYego"}
          sub={mode === "check-email" ? "We sent you a link. Open it to continue." : mode === "forgot" ? "Enter your email and we'll send you a secure reset link." : mode === "login" ? "Your wallet, orders and receipts in one account." : "Create an account to open your wallet and keep your orders."}
        />
        <div className="yg-auth__card">
          <Card><CardContent className="p-5 sm:p-7">
            {mode === "check-email" ? (
              <div className="py-3 text-center">
                <CheckCircle2 className="mx-auto text-primary-glow" size={34} />
                <p className="mt-4 text-sm leading-6 text-muted-foreground">We sent instructions to <span className="font-semibold text-foreground">{email}</span>. Open the link in that email to continue.</p>
                <Button variant="soft" className="mt-6" onClick={() => setMode("login")}>Back to sign in</Button>
              </div>
            ) : mode === "forgot" ? (
              <>
                <form className="space-y-4" onSubmit={sendReset}>
                  <AuthField icon={Mail} label="Email"><input className="h-[52px] min-w-0 flex-1 bg-transparent text-[16px] font-semibold text-white outline-none" value={email} onChange={(event) => setEmail(event.target.value)} type="email" autoComplete="email" placeholder="you@example.com" required /></AuthField>
                  <Button type="submit" className="w-full" disabled={submitting}>{submitting && <Loader2 className="animate-spin" size={16} />} Send reset link</Button>
                </form>
                <button type="button" className="mt-5 w-full text-center text-sm font-semibold text-primary-glow" onClick={() => setMode("login")}>Back to sign in</button>
              </>
            ) : (
              <>
                <form className="space-y-4" onSubmit={submit}>
                  {mode === "signup" && pendingInvite() && <div className="rounded-xl border border-primary-glow/25 bg-primary/[0.08] px-3.5 py-2.5 text-[12.5px] leading-5 text-foreground"><b>You've been invited.</b> Sign up and get a special invite price on your first order.</div>}
                  {mode === "signup" && <>
                    <AuthField icon={UserRound} label="Full name"><input className="h-[52px] min-w-0 flex-1 bg-transparent text-[16px] font-semibold text-white outline-none" value={fullName} onChange={(event) => setFullName(event.target.value)} placeholder="Your name" autoComplete="name" required /></AuthField>
                    <AuthField icon={Phone} label="Ghana phone number"><input className="h-[52px] min-w-0 flex-1 bg-transparent text-[16px] font-semibold text-white outline-none" value={phone} onChange={(event) => setPhone(event.target.value.replace(/\D/g, "").slice(0, 10))} placeholder="0244001122" inputMode="tel" autoComplete="tel" required /></AuthField>
                    {phone && !phoneValid && <p className="-mt-2 text-xs text-danger">Enter a valid 10-digit Ghana number beginning with 0.</p>}
                  </>}
                  <AuthField icon={Mail} label="Email"><input className="h-[52px] min-w-0 flex-1 bg-transparent text-[16px] font-semibold text-white outline-none" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" type="email" autoComplete="email" required /></AuthField>
                  <AuthField icon={Lock} label="Password" trailing={<button type="button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? "Hide password" : "Show password"}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button>}><input className="h-[52px] min-w-0 flex-1 bg-transparent text-[16px] font-semibold text-white outline-none" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="••••••••" type={showPassword ? "text" : "password"} autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={mode === "signup" ? 8 : 6} required /></AuthField>
                  {mode === "signup" && <p className="-mt-2 text-xs leading-5 text-faint-foreground">Use at least 8 characters with uppercase, lowercase and a number.</p>}
                  {mode === "login" && <button type="button" className="block w-full text-right text-xs font-semibold text-primary-glow" onClick={() => setMode("forgot")}>Forgot password?</button>}
                  <Button type="submit" className="w-full" disabled={submitting || (mode === "signup" && (!phoneValid || !passwordValid))}>{submitting && <Loader2 className="animate-spin" size={16} />}{mode === "login" ? "Sign in" : "Create account"}</Button>
                </form>
                <StaySignedInTip />
                <div className="yg-soft mt-5 p-4 text-center text-sm font-medium text-muted-foreground">{mode === "login" ? "No account yet?" : "Already have an account?"} <button type="button" className="font-semibold text-primary-glow" onClick={() => setMode(mode === "login" ? "signup" : "login")}>{mode === "login" ? "Create one" : "Sign in"}</button></div>
              </>
            )}
          </CardContent></Card>
        </div>
      </main>
    </div>
  );
}

function AuthField({ icon: Icon, label, children, trailing }: { icon: typeof Mail; label: string; children: React.ReactNode; trailing?: React.ReactNode }) {
  return <label className="block"><span className="mb-1.5 block text-[13px] font-bold text-foreground">{label}</span><div className="yg-field flex items-center gap-2 px-4"><Icon size={17} className="text-faint-foreground" />{children}{trailing}</div></label>;
}

/* 9 Dec 2026 (owner): an iPhone customer had to sign in every time in Safari. Safari forgets a site's sign-in in a
   Private tab, after about 7 days away, and in apps' own browsers (TikTok, Instagram); the Home Screen app keeps it.
   In 30 days iPhone Safari accounts signed in 2.4 times each against 1.2 on Android. So iPhone visitors in a browser
   are pointed to the Home Screen steps on /app (which opens on the iPhone tab by itself). Main site only: stores have
   their own sign-in page and never link to us. */
function StaySignedInTip() {
  const show = useMemo(() => deviceKind() === "iphone" && !runningAsApp(), []);
  if (!show) return null;
  return (
    <Link to="/app" className="mt-4 flex items-center gap-3 rounded-xl border border-primary-glow/25 bg-primary/[0.07] px-3.5 py-3 text-left">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary/15 text-primary-glow"><SquarePlus size={18} /></span>
      <span className="min-w-0 flex-1 text-[13px] leading-5 text-foreground"><b className="font-semibold">On iPhone?</b> Add DataYego to your Home Screen to stay signed in.</span>
      <span className="shrink-0 text-[12.5px] font-semibold text-primary-glow">See how</span>
    </Link>
  );
}
