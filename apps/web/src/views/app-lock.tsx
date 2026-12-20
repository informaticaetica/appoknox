/*
This file is part of the Notesnook project (https://notesnook.com/)

Copyright (C) 2023 Streetwriters (Private) Limited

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

import {
  PropsWithChildren,
  useCallback,
  useEffect,
  useRef,
  useState
} from "react";
import { isFeatureAvailable, usePromise } from "@notesnook/common";
// import { KeyChain } from "../interfaces/key-store";
import { Button, Checkbox, Flex, Label, Text } from "@theme-ui/components";
import { appoCodename, appoVersionLabel } from "../common/appo-version";
import { Loading, Lock } from "../components/icons";
import { ErrorText } from "../components/error-text";
import Field from "../components/field";
import { startIdleDetection } from "../utils/idle-detection";
import { onPageVisibilityChanged } from "../utils/page-visibility";
import { WebAuthn } from "../utils/webauthn";
import { getDocumentTitle, setDocumentTitle } from "../utils/dom";
import {
  CredentialWithoutSecret,
  DEFAULT_LOCK_AFTER,
  useKeyStore
} from "../interfaces/key-store";
import { strings } from "@notesnook/intl";
import { DialogManager } from "../common/dialog-manager";
import {
  checkFirstAccess,
  sendStartCode,
  setStartSignIn
} from "../common/start-sign-in-state";
import { requestDeviceReset } from "../common/device-reset";

export const MIN_PASSPHRASE_LENGTH = 10;

export default function AppLock(props: PropsWithChildren<unknown>) {
  const credentials = useKeyStore((store) => store.activeCredentials());
  const needsSetup = credentials.length <= 0;
  const isLocked = useKeyStore((store) => store.isLocked);
  const _lockAfter = useKeyStore((store) => store.secrets.lockAfter);
  const lockAfter = usePromise(async () => {
    if (isLocked) return null;
    return (
      (await useKeyStore.getState().getValue("lockAfter")) ?? DEFAULT_LOCK_AFTER
    );
  }, [isLocked, _lockAfter]);

  const [error, setError] = useState<string>();
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [forgot, setForgot] = useState(false);

  const passwordRef = useRef<HTMLInputElement>(null);
  const windowTitle = useRef(getDocumentTitle());

  const unlockWithPassword = useCallback(
    async (credential: CredentialWithoutSecret) => {
      if (credential.type !== "password") return;

      setError(undefined);
      setIsUnlocking(true);

      const password = passwordRef.current?.value;
      if (!password || typeof password !== "string") {
        setIsUnlocking(false);
        setError(strings.passwordIsRequired());
        return;
      }

      await useKeyStore
        .getState()
        .unlock({ ...credential, password })
        .catch((e) => {
          setError(
            typeof e === "string"
              ? e
              : "message" in e && typeof e.message === "string"
              ? e.message === "ciphertext cannot be decrypted using that key" ||
                e.message === "Could not unwrap key." ||
                e.message === strings.couldNotUnwrapKey() ||
                e.message === strings.passwordIncorrect() ||
                e.message === "Wrong password."
                ? strings.wrongPassword()
                : e.message || strings.wrongPassword()
              : JSON.stringify(e)
          );
        })
        .finally(() => {
          setIsUnlocking(false);
        });
    },
    []
  );

  useEffect(() => {
    if (isLocked) {
      windowTitle.current = getDocumentTitle();
      // ../common/dialog-controller  closeOpenedDialog();
      document.title = `Appojournal 🔒`;
    } else {
      setDocumentTitle(windowTitle.current);
    }
  }, [isLocked]);

  useEffect(() => {
    if (
      lockAfter.status !== "fulfilled" ||
      lockAfter.value === null ||
      credentials.length <= 0
    )
      return;

    // Older settings could hold -1 ("never"). The lock can no longer be
    // turned off, so treat that like "immediately".
    const minutes = Math.max(0, lockAfter.value);
    const relock = () => useKeyStore.getState().relock();

    // Always lock after a period of inactivity. "Immediately" (0) also
    // locks as soon as the tab is hidden, and falls back to the default
    // idle time while the tab is visible.
    const stopIdle = startIdleDetection(
      (minutes || DEFAULT_LOCK_AFTER) * 60 * 1000,
      relock
    );
    const stopVisibility =
      minutes === 0
        ? onPageVisibilityChanged((_, hidden) => {
            if (hidden) relock();
          })
        : undefined;

    return () => {
      stopIdle();
      stopVisibility?.();
    };
  }, [lockAfter, credentials]);

  useEffect(() => {
    if (isLocked) {
      DialogManager.closeAll();
    }
  }, [isLocked]);

  if (needsSetup) return <SetupPassphrase />;

  if (isLocked && forgot)
    return (
      <Flex
        sx={{
          alignItems: "center",
          justifyContent: "center",
          height: "100%",
          flexDirection: "column",
          overflowY: "auto",
          // Tall content scrolls instead of squeezing (and overlapping).
          "& > *": { flexShrink: 0 },
          py: 3
        }}
      >
        <Lock size={60} sx={{ opacity: 0.2, mb: 2 }} />
        <ForgotPassphrase onBack={() => setForgot(false)} />
        <VersionInfo />
      </Flex>
    );

  if (isLocked)
    return (
      <Flex
        sx={{
          alignItems: "center",
          justifyContent: "center",
          height: "100%",
          flexDirection: "column",
          overflowY: "auto",
          "& > *": { flexShrink: 0 }
        }}
      >
        <Flex
          sx={{
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center"
          }}
        >
          <Lock size={100} sx={{ opacity: 0.2 }} />
          <Text
            data-test-id="unlock-note-title"
            variant="heading"
            mx={100}
            mt={25}
            sx={{ fontSize: 36, textAlign: "center" }}
          >
            {strings.unlockNotes()}
          </Text>
        </Flex>
        <Text
          variant="body"
          mt={1}
          mb={4}
          sx={{
            textAlign: "center",
            fontSize: "title",
            color: "var(--paragraph-secondary)"
          }}
        >
          {strings.verifyItsYou()}
        </Text>

        {isUnlocking ? (
          <Loading />
        ) : (
          <Flex
            sx={{
              alignSelf: "stretch",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 2
            }}
          >
            {credentials.map((credential) => {
              switch (credential.type) {
                case "password":
                  return (
                    <>
                      <Field
                        inputRef={passwordRef}
                        id="password"
                        name="password"
                        data-test-id="app-lock-password"
                        autoFocus
                        required
                        sx={{ width: ["95%", "95%", "25%"] }}
                        placeholder={strings.enterPassword()}
                        type="password"
                        onKeyUp={async (e) => {
                          if (e.key === "Enter")
                            await unlockWithPassword(credential);
                        }}
                      />
                      <Button
                        variant="accent"
                        disabled={isUnlocking}
                        sx={{ borderRadius: 100, px: 30 }}
                        onClick={() => unlockWithPassword(credential)}
                      >
                        {strings.continue()}
                      </Button>
                    </>
                  );
                case "securityKey":
                  return (
                    <Button
                      key={credential.id}
                      variant="secondary"
                      type="button"
                      onClick={async () => {
                        setError(undefined);
                        setIsUnlocking(true);
                        try {
                          const { encryptionKey } =
                            await WebAuthn.getEncryptionKey(credential.config);
                          await useKeyStore
                            .getState()
                            .unlock({ ...credential, key: encryptionKey });
                        } catch (e) {
                          setError((e as Error).message);
                        } finally {
                          setIsUnlocking(false);
                        }
                      }}
                    >
                      {strings.unlockWithSecurityKey()}
                    </Button>
                  );
              }
            })}
          </Flex>
        )}
        {error && <ErrorText error={error} />}
        <Button
          id="forgot-passphrase"
          variant="anchor"
          mt={3}
          onClick={() => setForgot(true)}
        >
          Forgot your passphrase?
        </Button>
        <VersionInfo />
      </Flex>
    );

  return <>{props.children}</>;
}

/**
 * Shown on first launch (and whenever no passphrase is set). The journal
 * cannot be opened until a passphrase protects the local encryption key, so
 * nothing on this device can be read without it.
 */
function SetupPassphrase() {
  const [mode, setMode] = useState<"new" | "signin">("new");
  return (
    <Flex
      sx={{
        alignItems: "center",
        justifyContent: "center",
        height: "100%",
        flexDirection: "column",
        overflowY: "auto",
        // Tall content scrolls instead of squeezing (and overlapping).
        "& > *": { flexShrink: 0 },
        gap: 2,
        py: 3
      }}
    >
      <Lock size={80} sx={{ opacity: 0.2 }} />
      <Flex
        sx={{
          gap: 1,
          p: 1,
          bg: "var(--background-secondary)",
          borderRadius: 100,
          mt: 2
        }}
      >
        <Button
          id="start-new"
          variant={mode === "new" ? "accent" : "secondary"}
          sx={{ borderRadius: 100, px: 3 }}
          onClick={() => setMode("new")}
        >
          New on this device
        </Button>
        <Button
          id="start-signin"
          variant={mode === "signin" ? "accent" : "secondary"}
          sx={{ borderRadius: 100, px: 3 }}
          onClick={() => setMode("signin")}
        >
          Sign in with email and password
        </Button>
      </Flex>
      {mode === "new" ? <NewPassphrase /> : <StartSignIn />}
      <VersionInfo />
    </Flex>
  );
}

/** Makes this device's lock from a password. */
async function lockDeviceWith(password: string) {
  const { register, activate } = useKeyStore.getState();
  await register({
    type: "password",
    id: "password",
    salt: window.crypto.getRandomValues(new Uint8Array(16)),
    iterations: undefined,
    kdf: "argon2id"
  });
  await activate({ type: "password", id: "password", password });
}

/**
 * Sign in to an online account from the start screen. The online password
 * also locks this device. The admin's first access, with the temporary
 * password, asks for a new password right away.
 */
function StartSignIn() {
  const [forgot, setForgot] = useState(false);
  if (forgot) return <StartReset onBack={() => setForgot(false)} />;
  return <StartSignInForm onForgot={() => setForgot(true)} />;
}

function StartSignInForm(props: { onForgot: () => void }) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [first, setFirst] = useState<{
    email: string;
    setupToken: string;
    exists: boolean;
  }>();
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const newRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  const submit = async () => {
    setError(undefined);
    try {
      if (first) {
        const password = newRef.current?.value || "";
        if (password.length < MIN_PASSPHRASE_LENGTH)
          return setError(
            `Use at least ${MIN_PASSPHRASE_LENGTH} characters. A few random words work well.`
          );
        if (password !== confirmRef.current?.value)
          return setError("The passwords don't match.");
        setBusy(true);
        setStartSignIn({ kind: "first", password, ...first });
        await lockDeviceWith(password);
        return;
      }
      const email = (emailRef.current?.value || "").trim().toLowerCase();
      const password = passwordRef.current?.value || "";
      if (!email || !password)
        return setError("Enter your email and password.");
      setBusy(true);
      const access = await checkFirstAccess(email, password);
      if (access) {
        // Temporary password: it must be replaced now.
        setFirst({ email, ...access });
        setBusy(false);
        return;
      }
      if (password.length < MIN_PASSPHRASE_LENGTH)
        throw new Error("Wrong email or password.");
      setStartSignIn({ kind: "login", email, password });
      await lockDeviceWith(password);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") submit();
  };

  return (
    <>
      <Text variant="heading" mt={2} sx={{ fontSize: 30, textAlign: "center" }}>
        {first ? "Choose your new password" : "Sign in"}
      </Text>
      <Text
        variant="body"
        mb={2}
        sx={{
          textAlign: "center",
          fontSize: "title",
          color: "var(--paragraph-secondary)",
          maxWidth: 520,
          px: 2
        }}
      >
        {first
          ? first.exists
            ? `Temporary password for ${first.email}: the admin account starts again, empty. Its online journals are erased. Choose a new password; it also locks this device. You will get a new recovery key to save.`
            : `First access for ${first.email}: the temporary password can't be kept. Choose your own; it also locks this device. You will get a recovery key to save.`
          : "Your online journals, end-to-end encrypted. Your password also locks this device, so it is the only one to remember."}
      </Text>
      {busy ? (
        <Loading />
      ) : first ? (
        <>
          <Field
            inputRef={newRef}
            id="start-new-password"
            autoFocus
            required
            autoComplete="new-password"
            sx={{ width: ["95%", "95%", "25%"] }}
            placeholder="New password"
            type="password"
          />
          <Field
            inputRef={confirmRef}
            id="start-confirm-password"
            required
            autoComplete="new-password"
            sx={{ width: ["95%", "95%", "25%"] }}
            placeholder="Repeat new password"
            type="password"
            onKeyUp={onEnter}
          />
          <Button
            variant="accent"
            id="start-signin-submit"
            sx={{ borderRadius: 100, px: 30 }}
            onClick={submit}
          >
            Save password and continue
          </Button>
        </>
      ) : (
        <>
          <Field
            inputRef={emailRef}
            id="start-email"
            autoFocus
            required
            type="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            sx={{ width: ["95%", "95%", "25%"] }}
            placeholder="Email"
          />
          <Field
            inputRef={passwordRef}
            id="start-password"
            required
            autoComplete="current-password"
            sx={{ width: ["95%", "95%", "25%"] }}
            placeholder="Password"
            type="password"
            onKeyUp={onEnter}
          />
          <Button
            variant="accent"
            id="start-signin-submit"
            sx={{ borderRadius: 100, px: 30 }}
            onClick={submit}
          >
            Sign in
          </Button>
          <Button id="start-forgot" variant="anchor" onClick={props.onForgot}>
            Forgot password?
          </Button>
          <Text
            variant="subBody"
            sx={{ textAlign: "center", maxWidth: 420, px: 2 }}
          >
            No account yet? Choose "New on this device", then "Online" when
            asked where to keep the journal.
          </Text>
        </>
      )}
      {error && <ErrorText error={error} />}
    </>
  );
}

const fieldWidth = ["95%", "95%", "25%"];

/**
 * Forgotten online password (and no recovery key): a code sent by email
 * proves the account is theirs, then the online journals are erased and the
 * account starts again, empty. The new password also locks this device.
 */
function StartReset(props: { onBack: () => void }) {
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [codeSentTo, setCodeSentTo] = useState<string>();
  const emailRef = useRef<HTMLInputElement>(null);
  const newRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);

  const submit = async () => {
    setError(undefined);
    const email = (emailRef.current?.value || "").trim().toLowerCase();
    const password = newRef.current?.value || "";
    if (!email) return setError("Enter your email.");
    if (password.length < MIN_PASSPHRASE_LENGTH)
      return setError(
        `Use at least ${MIN_PASSPHRASE_LENGTH} characters. A few random words work well.`
      );
    if (password !== confirmRef.current?.value)
      return setError("The passwords don't match.");
    if (!understood)
      return setError("Tick the box to confirm the online journals go.");
    setBusy(true);
    try {
      if (codeSentTo !== email) {
        if (!(await sendStartCode(email)))
          throw new Error(
            "This site can't send email codes yet, so a forgotten password can't be reset here. Ask the administrator to delete your account, then create it again. Administrator: go back and sign in with the temporary password set on the server."
          );
        setCodeSentTo(email);
        setBusy(false);
        return;
      }
      const code = (codeRef.current?.value || "").trim();
      if (!/^\d{6}$/.test(code)) {
        setBusy(false);
        return setError("Enter the 6-digit code from the email.");
      }
      setStartSignIn({ kind: "reset", email, password, code });
      await lockDeviceWith(password);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <>
      <Text variant="heading" mt={2} sx={{ fontSize: 30, textAlign: "center" }}>
        Forgot your password?
      </Text>
      <Text
        variant="body"
        mb={2}
        sx={{
          textAlign: "center",
          color: "var(--paragraph-secondary)",
          maxWidth: 560,
          px: 2
        }}
      >
        Your online journals are encrypted with your password, so without it
        nobody can read them, not even us. If you have the recovery key, sign in
        on a device and use it from Settings. Otherwise you can start again: the
        online journals are erased and your account restarts, empty, with a new
        password. We send a code to your email to check it's you.
      </Text>
      <>
        <Field
          inputRef={emailRef}
          id="reset-email"
          autoFocus
          required
          type="email"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          sx={{ width: fieldWidth }}
          placeholder="Email"
          onChange={() => setCodeSentTo(undefined)}
        />
        <Field
          inputRef={newRef}
          id="reset-new-password"
          required
          autoComplete="new-password"
          sx={{ width: fieldWidth }}
          placeholder="New password"
          type="password"
        />
        <Field
          inputRef={confirmRef}
          id="reset-confirm-password"
          required
          autoComplete="new-password"
          sx={{ width: fieldWidth }}
          placeholder="Repeat new password"
          type="password"
        />
        {codeSentTo && (
          <Field
            inputRef={codeRef}
            id="reset-code"
            required
            autoFocus
            inputMode="numeric"
            autoComplete="one-time-code"
            sx={{ width: fieldWidth }}
            placeholder="Code from the email (6 digits)"
            helpText={`Sent to ${codeSentTo}. It expires in 15 minutes. Not there? Check spam.`}
            onKeyUp={(e) => {
              if (e.key === "Enter") submit();
            }}
          />
        )}
        <Label
          sx={{
            alignItems: "center",
            justifyContent: "center",
            fontSize: "body",
            fontFamily: "body",
            color: "paragraph",
            maxWidth: 520,
            px: 2
          }}
        >
          <Checkbox
            id="reset-understood"
            checked={understood}
            onChange={(e) => setUnderstood(e.currentTarget.checked)}
            sx={{ mr: "small", width: 18, height: 18 }}
          />
          I understand: my online journals will be erased for good
        </Label>
        {busy && <Loading />}
        <Button
          variant="accent"
          id="reset-submit"
          disabled={busy}
          sx={{
            borderRadius: 100,
            px: 30,
            bg: codeSentTo ? "#d32f2f" : undefined
          }}
          onClick={submit}
        >
          {codeSentTo ? "Erase and start over" : "Send me a code"}
        </Button>
        <Button variant="anchor" onClick={props.onBack}>
          Back to sign in
        </Button>
      </>
      {error && <ErrorText error={error} />}
    </>
  );
}

/**
 * Forgotten passphrase on the unlock screen. The passphrase can't be
 * recovered, so the only way on is to erase this device's journals and
 * start again (journals saved online can be downloaded after signing in).
 */
function ForgotPassphrase(props: { onBack: () => void }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const ok = typed.trim().toUpperCase() === "ERASE";
  return (
    <Flex
      sx={{
        flexDirection: "column",
        alignItems: "center",
        gap: 2,
        maxWidth: 560,
        px: 2,
        textAlign: "center"
      }}
    >
      <Text variant="heading" sx={{ fontSize: 26 }}>
        Forgot your passphrase?
      </Text>
      <Text variant="body" sx={{ color: "var(--paragraph-secondary)" }}>
        It can't be recovered: without it nobody, not even us, can open the
        journals on this device. You can erase them and start again.
      </Text>
      <Text variant="body" sx={{ color: "var(--paragraph-secondary)" }}>
        Journals saved online are not touched: after starting again choose "Sign
        in with email and password" to get them back. If you forgot that
        password too, use "Forgot password?" there, but the online journals are
        then lost as well.
      </Text>
      <Text variant="body" sx={{ fontWeight: "bold" }}>
        Type ERASE to erase every journal on this device.
      </Text>
      <Field
        id="erase-confirm"
        autoFocus
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        sx={{ width: ["95%", "95%", "60%"] }}
        placeholder="ERASE"
        value={typed}
        onChange={(e) => setTyped(e.currentTarget.value)}
      />
      {busy ? (
        <Loading />
      ) : (
        <Button
          id="erase-device"
          variant="accent"
          disabled={!ok}
          sx={{ borderRadius: 100, px: 30, bg: ok ? "#d32f2f" : undefined }}
          onClick={() => {
            setBusy(true);
            requestDeviceReset();
          }}
        >
          Erase this device and start again
        </Button>
      )}
      <Button variant="anchor" onClick={props.onBack}>
        I remember it, go back
      </Button>
      <Text variant="subBody">
        Close Appojournal in other tabs first, so nothing is left behind.
      </Text>
    </Flex>
  );
}

function NewPassphrase() {
  const [error, setError] = useState<string>();
  const [isSaving, setIsSaving] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  const save = useCallback(async () => {
    setError(undefined);
    const password = passwordRef.current?.value || "";
    const confirm = confirmRef.current?.value || "";
    if (password.length < MIN_PASSPHRASE_LENGTH)
      return setError(
        `Use at least ${MIN_PASSPHRASE_LENGTH} characters. A few random words work well.`
      );
    if (password !== confirm) return setError("The passphrases don't match.");

    setIsSaving(true);
    try {
      await lockDeviceWith(password);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setIsSaving(false);
    }
  }, []);

  return (
    <>
      <Text
        data-test-id="setup-passphrase-title"
        variant="heading"
        mt={2}
        sx={{ fontSize: 30, textAlign: "center" }}
      >
        Choose a passphrase
      </Text>
      <Text
        variant="body"
        mb={3}
        sx={{
          textAlign: "center",
          fontSize: "title",
          color: "var(--paragraph-secondary)",
          maxWidth: 520,
          px: 2
        }}
      >
        Your journal is encrypted on this device with this passphrase. Nobody
        can open it without the passphrase, and it cannot be recovered if you
        forget it.
      </Text>
      {isSaving ? (
        <Loading />
      ) : (
        <>
          <Field
            inputRef={passwordRef}
            id="new-passphrase"
            name="new-passphrase"
            data-test-id="setup-passphrase"
            autoFocus
            required
            autoComplete="new-password"
            sx={{ width: ["95%", "95%", "25%"] }}
            placeholder="Passphrase"
            type="password"
          />
          <Field
            inputRef={confirmRef}
            id="confirm-passphrase"
            name="confirm-passphrase"
            data-test-id="setup-passphrase-confirm"
            required
            autoComplete="new-password"
            sx={{ width: ["95%", "95%", "25%"] }}
            placeholder="Repeat passphrase"
            type="password"
            onKeyUp={async (e) => {
              if (e.key === "Enter") await save();
            }}
          />
          <Button
            variant="accent"
            data-test-id="setup-passphrase-submit"
            sx={{ borderRadius: 100, px: 30 }}
            onClick={save}
          >
            Lock my journal
          </Button>
        </>
      )}
      {error && <ErrorText error={error} />}
    </>
  );
}

/**
 * Version and APPO code name, so the right build can be checked before
 * unlocking.
 */
function VersionInfo() {
  const codename = appoCodename();
  return (
    <Flex
      data-test-id="lock-version"
      sx={{
        flexDirection: "column",
        alignItems: "center",
        mt: 4,
        mb: 2,
        px: 2,
        textAlign: "center",
        color: "var(--paragraph-secondary)"
      }}
    >
      <Text variant="body" sx={{ fontSize: "body", fontWeight: "bold" }}>
        Appojournal {appoVersionLabel()}
      </Text>
      {codename && (
        <Text variant="body" sx={{ fontSize: "body", fontStyle: "italic" }}>
          «{codename}»
        </Text>
      )}
    </Flex>
  );
}
