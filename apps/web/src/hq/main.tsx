/*
This file is part of Appojournal, a fork of the Notesnook project
(https://notesnook.com/).

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <http://www.gnu.org/licenses/>.
*/

/*
Appojournal HQ (/hq): the administrator's control panel. A page of its own,
outside the journal app: no journal is opened here and none can be read.
It shows what the server knows about accounts and lets the admin manage
them. It also explains what to do if the admin password is lost.
*/

import "./hq.css";
import { StrictMode, useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import * as api from "./api";
import type { AdminStats, AdminUser, Health } from "./api";
import { APPO_VERSION } from "../common/appo-version";

const DAY = 24 * 60 * 60 * 1000;
const IDLE_LOGOUT = 15 * 60 * 1000;
const MIN_PASSWORD = 10;

type Phase =
  | { name: "loading" }
  | { name: "login"; error?: string; email?: string }
  | {
      name: "newPassword";
      email: string;
      access: { setupToken: string; exists: boolean };
    }
  | { name: "recovery"; recoveryKey: string }
  | { name: "dashboard"; email: string };

function App() {
  const [phase, setPhase] = useState<Phase>({ name: "loading" });

  useEffect(() => {
    if (!api.hasSession()) return setPhase({ name: "login" });
    api
      .requireAdmin()
      .then((email) => setPhase({ name: "dashboard", email }))
      .catch(() => setPhase({ name: "login" }));
  }, []);

  // Sign out after a while without activity.
  useEffect(() => {
    if (phase.name !== "dashboard") return;
    let timer = window.setTimeout(signOut, IDLE_LOGOUT);
    const reset = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(signOut, IDLE_LOGOUT);
    };
    function signOut() {
      api.logout().then(() =>
        setPhase({
          name: "login",
          error: "Sessione chiusa dopo 15 minuti di inattività."
        })
      );
    }
    const events = ["mousemove", "keydown", "click", "touchstart"];
    events.forEach((e) => window.addEventListener(e, reset));
    return () => {
      window.clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, reset));
    };
  }, [phase.name]);

  return (
    <div className="hq">
      <header className="hq-top">
        <div className="hq-brand">
          <img src="/favicon.svg" alt="" width={24} height={24} />
          <span>
            Appojournal <b>HQ</b>
          </span>
        </div>
        <span className="hq-version">v{APPO_VERSION}</span>
        {phase.name === "dashboard" && (
          <div className="hq-who">
            <span>{phase.email}</span>
            <button
              className="hq-btn"
              id="hq-logout"
              onClick={async () => {
                await api.logout();
                setPhase({ name: "login" });
              }}
            >
              Esci
            </button>
          </div>
        )}
      </header>
      <main>
        {phase.name === "loading" && <p className="hq-muted">Caricamento…</p>}
        {phase.name === "login" && (
          <Login
            initialError={phase.error}
            initialEmail={phase.email}
            onDone={(email) => setPhase({ name: "dashboard", email })}
            onTemporary={(email, access) =>
              setPhase({ name: "newPassword", email, access })
            }
          />
        )}
        {phase.name === "newPassword" && (
          <NewPassword
            email={phase.email}
            access={phase.access}
            onDone={(recoveryKey) =>
              setPhase({ name: "recovery", recoveryKey })
            }
            onBack={() => setPhase({ name: "login", email: phase.email })}
          />
        )}
        {phase.name === "recovery" && (
          <RecoveryKey
            recoveryKey={phase.recoveryKey}
            onDone={async () => {
              try {
                const email = await api.requireAdmin();
                setPhase({ name: "dashboard", email });
              } catch (e) {
                setPhase({ name: "login", error: message(e) });
              }
            }}
          />
        )}
        {phase.name === "dashboard" && <Dashboard />}
        {phase.name !== "dashboard" && <LostPasswordHelp />}
      </main>
    </div>
  );
}

function message(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

function Login(props: {
  initialError?: string;
  initialEmail?: string;
  onDone: (email: string) => void;
  onTemporary: (
    email: string,
    access: { setupToken: string; exists: boolean }
  ) => void;
}) {
  const [email, setEmail] = useState(props.initialEmail || "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(props.initialError);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(undefined);
    setBusy(true);
    try {
      await api.login(email, password);
      props.onDone(api.normalizeEmail(email));
    } catch (err) {
      // The temporary password set on the server?
      const access = await api.checkTemporaryPassword(email, password);
      if (access) return props.onTemporary(api.normalizeEmail(email), access);
      setError(message(err));
      setBusy(false);
    }
  };

  return (
    <form className="hq-card hq-narrow" onSubmit={submit}>
      <h1>Accesso amministratore</h1>
      <p className="hq-muted">
        Pannello di controllo degli utenti. Entra con l&apos;email e la password
        del tuo account amministratore (le stesse dell&apos;app). Da qui non si
        possono leggere i journal: sono cifrati sui dispositivi.
      </p>
      <label>
        Email
        <input
          id="hq-email"
          type="email"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          required
          autoFocus
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </label>
      <label>
        Password
        <input
          id="hq-password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      {error && <p className="hq-error">{error}</p>}
      <button className="hq-btn hq-primary" id="hq-signin" disabled={busy}>
        {busy ? "Verifica in corso…" : "Entra"}
      </button>
    </form>
  );
}

function NewPassword(props: {
  email: string;
  access: { setupToken: string; exists: boolean };
  onDone: (recoveryKey: string) => void;
  onBack: () => void;
}) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [understood, setUnderstood] = useState(!props.access.exists);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(undefined);
    if (password.length < MIN_PASSWORD)
      return setError(`Usa almeno ${MIN_PASSWORD} caratteri.`);
    if (password !== confirm) return setError("Le password non coincidono.");
    setBusy(true);
    try {
      props.onDone(
        await api.setAdminPassword(props.email, password, props.access)
      );
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  };

  return (
    <form className="hq-card hq-narrow" onSubmit={submit}>
      <h1>Scegli la nuova password</h1>
      {props.access.exists ? (
        <p className="hq-warn">
          Hai usato la <b>password temporanea</b> impostata su Cloudflare.
          L&apos;account amministratore <b>{props.email}</b> ripartirà con una
          password nuova. I suoi journal online vengono <b>cancellati</b>: sono
          cifrati con la vecchia password e nessuno può più aprirli. Gli account
          degli altri utenti non cambiano.
        </p>
      ) : (
        <p className="hq-muted">
          Primo accesso di <b>{props.email}</b>: la password temporanea non può
          restare. Scegline una tua; vale anche per l&apos;app.
        </p>
      )}
      <label>
        Nuova password
        <input
          id="hq-new-password"
          type="password"
          autoComplete="new-password"
          required
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      <label>
        Ripeti la nuova password
        <input
          id="hq-confirm-password"
          type="password"
          autoComplete="new-password"
          required
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
      </label>
      {props.access.exists && (
        <label className="hq-check">
          <input
            id="hq-understood"
            type="checkbox"
            checked={understood}
            onChange={(e) => setUnderstood(e.target.checked)}
          />
          Ho capito: i journal online dell&apos;amministratore saranno
          cancellati
        </label>
      )}
      {error && <p className="hq-error">{error}</p>}
      <div className="hq-row">
        <button
          className="hq-btn hq-primary"
          id="hq-save-password"
          disabled={busy || !understood}
        >
          {busy ? "Salvataggio…" : "Salva la password"}
        </button>
        <button type="button" className="hq-btn" onClick={props.onBack}>
          Indietro
        </button>
      </div>
    </form>
  );
}

function RecoveryKey(props: { recoveryKey: string; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  return (
    <div className="hq-card hq-narrow">
      <h1>Salva la chiave di recupero</h1>
      <p className="hq-muted">
        È l&apos;unico modo per rientrare senza perdere nulla se dimentichi la
        password. Viene mostrata solo ora: scrivila o mettila in un password
        manager, lontano da questo dispositivo.
      </p>
      <code className="hq-key" id="hq-recovery-key">
        {props.recoveryKey}
      </code>
      <div className="hq-row">
        <button
          className="hq-btn"
          onClick={() => navigator.clipboard.writeText(props.recoveryKey)}
        >
          Copia
        </button>
        <button
          className="hq-btn"
          onClick={() => {
            const a = document.createElement("a");
            a.href = URL.createObjectURL(
              new Blob(
                [
                  `Chiave di recupero dell'amministratore Appojournal\n\n${props.recoveryKey}\n\nConservala in un posto sicuro, non su questo dispositivo.\n`
                ],
                { type: "text/plain" }
              )
            );
            a.download = "appojournal-admin-recovery-key.txt";
            a.click();
            URL.revokeObjectURL(a.href);
          }}
        >
          Scarica
        </button>
      </div>
      <label className="hq-check">
        <input
          id="hq-key-saved"
          type="checkbox"
          checked={saved}
          onChange={(e) => setSaved(e.target.checked)}
        />
        Ho salvato la chiave di recupero
      </label>
      <p className="hq-warn">
        Ora togli la password temporanea da Cloudflare (passo 6 della guida qui
        sotto).
      </p>
      <button
        className="hq-btn hq-primary"
        id="hq-key-done"
        disabled={!saved}
        onClick={props.onDone}
      >
        Apri il pannello
      </button>
    </div>
  );
}

function LostPasswordHelp() {
  return (
    <details className="hq-card hq-narrow hq-help" id="hq-help">
      <summary>Hai perso la password da amministratore?</summary>
      <p>
        <b>Se hai la chiave di recupero</b> non perdi nulla: apri l&apos;app,
        vai in{" "}
        <i>Impostazioni › Storage and sync › Sign in › Forgot password?</i> e
        usa la chiave per scegliere una nuova password. Poi torna qui ed entra
        con quella.
      </p>
      <p>
        <b>Se non hai la chiave di recupero</b>, puoi far ripartire
        l&apos;account amministratore con una password temporanea. I journal
        online dell&apos;amministratore vanno persi (sono cifrati con la
        password dimenticata); gli altri utenti non vengono toccati.
      </p>
      <ol>
        <li>
          Apri{" "}
          <a
            href="https://dash.cloudflare.com/"
            target="_blank"
            rel="noreferrer"
          >
            dash.cloudflare.com
          </a>{" "}
          › <i>Workers &amp; Pages</i> › il progetto del sito › <i>Settings</i>{" "}
          › <i>Variables and Secrets</i>.
        </li>
        <li>
          Aggiungi (o modifica) <code>ADMIN_TEMP_PASSWORD</code>, tipo{" "}
          <b>Secret</b>, con una password temporanea nuova, e salva. Controlla
          che <code>ADMIN_EMAIL</code> sia la tua email.
        </li>
        <li>
          Vai in <i>Deployments</i> e fai <b>Retry deployment</b>{" "}
          sull&apos;ultimo deploy: le variabili nuove valgono solo dopo un nuovo
          deploy.
        </li>
        <li>
          Torna su questa pagina ed entra con la tua email e la{" "}
          <b>password temporanea</b>.
        </li>
        <li>Scegli la nuova password e salva la nuova chiave di recupero.</li>
        <li>
          Torna su Cloudflare, <b>elimina</b> <code>ADMIN_TEMP_PASSWORD</code> e
          rifai il deploy. Finché resta impostata, chi la conosce può azzerare
          l&apos;account amministratore.
        </li>
      </ol>
    </details>
  );
}

type Sort = "recent" | "active" | "space" | "email";
type Filter = "all" | "active" | "inactive" | "suspended";

function Dashboard() {
  const [users, setUsers] = useState<AdminUser[]>();
  const [stats, setStats] = useState<AdminStats>();
  const [health, setHealth] = useState<Health>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("recent");
  const [filter, setFilter] = useState<Filter>("all");

  const load = useCallback(async () => {
    try {
      const [u, s, h] = await Promise.all([
        api.listUsers(),
        api.stats(),
        api.health()
      ]);
      setUsers(u);
      setStats(s);
      setHealth(h);
      setError(undefined);
    } catch (e) {
      setError(message(e));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const act = async (key: string, work: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await work();
      await load();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(undefined);
    }
  };

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const now = Date.now();
    return (users || [])
      .filter((u) => !q || u.email.includes(q))
      .filter((u) =>
        filter === "suspended"
          ? u.suspended
          : filter === "active"
          ? !!u.lastSeen && now - u.lastSeen < 7 * DAY
          : filter === "inactive"
          ? !u.lastSeen || now - u.lastSeen >= 30 * DAY
          : true
      )
      .sort((a, b) =>
        sort === "email"
          ? a.email.localeCompare(b.email)
          : sort === "space"
          ? b.bytes - a.bytes
          : sort === "active"
          ? (b.lastSeen || 0) - (a.lastSeen || 0)
          : b.createdAt - a.createdAt
      );
  }, [users, query, sort, filter]);

  if (!users || !stats)
    return error ? (
      <p className="hq-error">{error}</p>
    ) : (
      <p className="hq-muted">Caricamento…</p>
    );

  return (
    <div className="hq-dash">
      {health && (
        <div className="hq-status">
          <Status ok={health.sync} label="Sincronizzazione online" />
          <Status
            ok={health.verifyEmail}
            label="Codici email (verifica e reset password)"
            off="spenti: verifica il dominio su Resend e imposta MAIL_FROM"
          />
          <Status ok={health.alerts} label="Avvisi di accesso via email" />
          <button className="hq-btn" id="hq-refresh" onClick={load}>
            Aggiorna
          </button>
        </div>
      )}
      <div className="hq-tiles">
        <Tile label="Account" value={stats.accounts} />
        <Tile label="Nuovi (7 giorni)" value={stats.newThisWeek} />
        <Tile label="Attivi (7 giorni)" value={stats.activeThisWeek} />
        <Tile label="Sospesi" value={stats.suspended} />
        <Tile label="Journal online" value={stats.journals} />
        <Tile label="Journal condivisi" value={stats.shares} />
        <Tile label="Spazio usato" value={size(stats.bytes)} />
      </div>

      <div className="hq-card hq-reg" id="hq-registration">
        <div>
          <b>
            Nuove iscrizioni: {stats.registrationOpen ? "aperte" : "chiuse"}
          </b>
          <p className="hq-muted">
            {stats.registrationLockedByEnv
              ? "Chiuse da REGISTRATION_OPEN=false su Cloudflare."
              : stats.registrationOpen
              ? "Chiunque può creare un account."
              : "Nessuno può creare nuovi account. Gli account esistenti funzionano."}
          </p>
        </div>
        {!stats.registrationLockedByEnv && (
          <button
            className="hq-btn"
            id="hq-toggle-registration"
            disabled={busy === "reg"}
            onClick={() =>
              act("reg", () => api.setRegistration(!stats.registrationOpen))
            }
          >
            {stats.registrationOpen
              ? "Chiudi le iscrizioni"
              : "Apri le iscrizioni"}
          </button>
        )}
      </div>

      <div className="hq-toolbar">
        <input
          id="hq-search"
          placeholder="Cerca per email"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          id="hq-filter"
          value={filter}
          onChange={(e) => setFilter(e.target.value as Filter)}
        >
          <option value="all">Tutti</option>
          <option value="active">Attivi (7 giorni)</option>
          <option value="inactive">Inattivi (30+ giorni)</option>
          <option value="suspended">Sospesi</option>
        </select>
        <select
          id="hq-sort"
          value={sort}
          onChange={(e) => setSort(e.target.value as Sort)}
        >
          <option value="recent">Più recenti</option>
          <option value="active">Ultimo utilizzo</option>
          <option value="space">Più spazio</option>
          <option value="email">Email</option>
        </select>
        <span className="hq-muted">
          {shown.length} di {users.length}
        </span>
      </div>
      {error && <p className="hq-error">{error}</p>}

      <div className="hq-table-wrap">
        <table className="hq-table">
          <thead>
            <tr>
              <th>Email</th>
              <th>Iscritto</th>
              <th>Ultimo uso</th>
              <th>Journal</th>
              <th>Elementi</th>
              <th>Spazio</th>
              <th>Sessioni</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {shown.map((u) => (
              <tr key={u.email} id={`hq-user-${u.email}`}>
                <td>
                  {u.email}
                  {u.isAdmin && <span className="hq-badge">admin</span>}
                  {u.suspended && (
                    <span className="hq-badge hq-badge-red">sospeso</span>
                  )}
                  {u.shares + u.sharedWithMe > 0 && (
                    <span className="hq-badge hq-badge-gray">
                      condivisi: {u.shares}↑ {u.sharedWithMe}↓
                    </span>
                  )}
                </td>
                <td>{date(u.createdAt)}</td>
                <td>{u.lastSeen ? ago(u.lastSeen) : "mai"}</td>
                <td>{u.journals}</td>
                <td>{u.items}</td>
                <td>{size(u.bytes)}</td>
                <td>{u.sessions}</td>
                <td>
                  {!u.isAdmin && (
                    <div className="hq-actions">
                      <button
                        className="hq-btn hq-small"
                        disabled={!!busy || !u.sessions}
                        title="Chiude tutte le sessioni di questo utente"
                        onClick={() =>
                          confirm(
                            `Disconnettere ${u.email} da tutti i dispositivi?`
                          ) && act(u.email, () => api.signOutUser(u.email))
                        }
                      >
                        Disconnetti
                      </button>
                      <button
                        className="hq-btn hq-small"
                        disabled={!!busy}
                        onClick={() =>
                          confirm(
                            u.suspended
                              ? `Riattivare ${u.email}?`
                              : `Sospendere ${u.email}? Non potrà più accedere né sincronizzare finché non lo riattivi.`
                          ) &&
                          act(u.email, () =>
                            api.suspendUser(u.email, !u.suspended)
                          )
                        }
                      >
                        {u.suspended ? "Riattiva" : "Sospendi"}
                      </button>
                      <button
                        className="hq-btn hq-small hq-danger"
                        disabled={!!busy}
                        onClick={() => {
                          const typed = prompt(
                            `Eliminare ${u.email} e tutti i suoi journal online? Non si può annullare.\nScrivi l'email per confermare.`
                          );
                          if (typed?.trim().toLowerCase() === u.email)
                            act(u.email, () => api.deleteUser(u.email));
                        }}
                      >
                        Elimina
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hq-muted">
        Il server conosce solo email, date, numero di journal e spazio usato. Il
        contenuto dei journal è cifrato sui dispositivi e qui non si vede.
      </p>
      <LostPasswordHelp />
    </div>
  );
}

function Status(props: { ok: boolean; label: string; off?: string }) {
  return (
    <span className={`hq-chip ${props.ok ? "hq-ok" : "hq-off"}`}>
      {props.ok ? "●" : "○"} {props.label}
      {!props.ok && props.off ? `: ${props.off}` : ""}
    </span>
  );
}

function Tile(props: { label: string; value: string | number }) {
  return (
    <div className="hq-tile">
      <span className="hq-tile-value">{props.value}</span>
      <span className="hq-muted">{props.label}</span>
    </div>
  );
}

function size(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

function date(t: number) {
  return new Date(t).toLocaleDateString("it-IT", {
    day: "numeric",
    month: "short",
    year: "numeric"
  });
}

function ago(t: number) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 2) return "adesso";
  if (m < 60) return `${m} min fa`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} ore fa`;
  const d = Math.round(h / 24);
  return d === 1 ? "ieri" : `${d} giorni fa`;
}

createRoot(document.getElementById("hq-root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
