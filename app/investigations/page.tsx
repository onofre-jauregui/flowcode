import "./workspace.css";
import { Suspense, type ReactNode } from "react";
import { connection } from "next/server";
import { Workspace } from "../../components/workspace";
import { configured, userDatabase } from "../../lib/runs/database";

export default function Investigations(props: PageProps<"/investigations">) {
  return <Suspense fallback={<SignInShell><p className="sign-in-copy" role="status">Loading your workspace…</p></SignInShell>}>
    <PrivateWorkspace {...props} />
  </Suspense>;
}

async function PrivateWorkspace({ searchParams }: PageProps<"/investigations">) {
  const ready = configured();
  const params = await searchParams;
  if (ready) {
    await connection();
    const database = await userDatabase();
    const { data: { user } } = await database.auth.getUser();
    if (user) return <Workspace email={user.email} />;
  }
  return <SignInShell>
    {ready ? <>
      <header className="sign-in-heading">
        <h1>Sign in</h1>
        <p className="sign-in-copy">Access your private Prospect Review workspace.</p>
      </header>
      {params.signin === "failed" && <p className="sign-in-error" role="alert">We couldn’t sign you in. Try Google again or check your reviewer code.</p>}
      <form action="/auth/google" method="post">
        <button className="sign-in-button sign-in-google" type="submit">
          <span className="sign-in-google-mark" aria-hidden="true" />
          Continue with Google
        </button>
      </form>
      <div className="sign-in-divider" aria-hidden="true">or</div>
      <form action="/auth/reviewer" method="post" className="reviewer-sign-in">
        <div className="sign-in-field">
          <label htmlFor="reviewer-code">Reviewer access code</label>
          <input id="reviewer-code" name="code" type="password" placeholder="Enter your access code" autoComplete="current-password" required minLength={12} maxLength={128} />
        </div>
        <button className="sign-in-button sign-in-submit" type="submit">Open reviewer workspace</button>
      </form>
    </> : <header className="sign-in-heading">
      <h1>Sign in</h1>
      <p className="sign-in-error" role="status">Live sign-in requires Supabase configuration.</p>
    </header>}
  </SignInShell>;
}

function SignInShell({ children }: { children: ReactNode }) {
  return <main className="sign-in">
    <div className="sign-in-pane">
      <div className="sign-in-brand">
        <span className="sign-in-brand-mark" aria-hidden="true">F</span>
        <span>Flowcode</span>
      </div>
      <div className="sign-in-content">{children}</div>
    </div>
    <div className="sign-in-art" aria-hidden="true">
      <div className="sign-in-pattern">
        <span />
        <span />
        <span />
        <span />
      </div>
    </div>
  </main>;
}
