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

import { createRoot } from "react-dom/client";
import { init, Routes } from "./bootstrap";
import { BaseThemeProvider } from "./components/theme-provider";
import {
  ErrorBoundary,
  ErrorComponent,
  GlobalErrorHandler
} from "./components/error-boundary";
import { desktop } from "./common/desktop-bridge";
import { useKeyStore } from "./interfaces/key-store";
import { usePromise } from "@notesnook/common";
import { AuthProps } from "./views/auth";
import { loadDatabase } from "./hooks/use-database";
import AppLock from "./views/app-lock";
import { Text } from "@theme-ui/components";
import { EV, EVENTS } from "@notesnook/core";
import { useEffect, useState } from "react";
import { isAuthRoute } from "./navigation/auth-routes";
import { strings } from "@notesnook/intl";
import { isPassiveTab, startTabGuard, useJournalHere } from "./common/tab-guard";
import { L } from "./common/start-text";
import { JournalPicker } from "./components/journal-picker";

export async function startApp(children?: React.ReactNode) {
  const rootElement = document.getElementById("root");
  if (!rootElement) return;
  const root = createRoot(rootElement);

  if (isPassiveTab()) {
    document.getElementById("splash")?.remove();
    root.render(<PassiveTab />);
    return;
  }
  startTabGuard();

  window.hasNativeTitlebar =
    !IS_DESKTOP_APP ||
    !!(await desktop?.integration.desktopIntegration
      .query()
      ?.then((s) => s.nativeTitlebar));

  const TitleBar = window.hasNativeTitlebar
    ? () => <></>
    : await import("./components/title-bar").then((m) => m.TitleBar);

  try {
    const { Component, props, path, persistence } = await init();

    await useKeyStore.getState().init({ persistence });

    root.render(
      <>
        <TitleBar force={isAuthRoute()} />
        <ErrorBoundary>
          <GlobalErrorHandler>
            <BaseThemeProvider
              onRender={() => document.getElementById("splash")?.remove()}
              sx={{ bg: "background", flex: 1, overflow: "hidden" }}
            >
              <AppLock>
                <RouteWrapper
                  Component={Component}
                  path={path}
                  routeProps={props}
                  persistence={persistence}
                />
              </AppLock>
              {children}
            </BaseThemeProvider>
          </GlobalErrorHandler>
        </ErrorBoundary>
      </>
    );
  } catch (e) {
    console.error(e);
    root.render(
      <>
        <TitleBar isUnderlay={false} />
        <ErrorComponent
          error={e}
          resetErrorBoundary={() => window.location.reload()}
        />
      </>
    );
  }
}

function RouteWrapper(props: {
  Component: (props: AuthProps) => JSX.Element;
  path: Routes;
  routeProps: AuthProps | null;
  persistence?: "db" | "memory";
}) {
  const [journalChosen, setJournalChosen] = useState(false);
  if (!journalChosen)
    return <JournalPicker onOpen={() => setJournalChosen(true)} />;
  return <LoadedRoute {...props} />;
}

function LoadedRoute(props: {
  Component: (props: AuthProps) => JSX.Element;
  path: Routes;
  routeProps: AuthProps | null;
  persistence?: "db" | "memory";
}) {
  const [isMigrating, setIsMigrating] = useState(false);
  const [slow, setSlow] = useState(false);
  const { Component, path, routeProps, persistence } = props;

  useEffect(() => {
    EV.subscribe(EVENTS.migrationStarted, (name) =>
      setIsMigrating(name === "notesnook")
    );
    EV.subscribe(EVENTS.migrationFinished, () => setIsMigrating(false));
  }, []);

  const result = usePromise(async () => {
    performance.mark("load:database");
    await loadDatabase(persistence);
  }, [path, persistence]);

  useEffect(() => {
    if (result.status !== "pending") return;
    const timer = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(timer);
  }, [result.status]);

  if (result.status === "rejected") {
    throw result.reason instanceof Error
      ? result.reason
      : new Error(result.reason);
  }
  if (result.status === "pending" || isMigrating)
    return (
      <div
        style={{
          backgroundColor: "var(--background)",
          height: "100%",
          width: "100%",
          position: "absolute",
          top: 0,
          left: 0,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          alignItems: "center"
        }}
      >
        <svg
          style={{
            height: 120,
            transform: "scale(1)",
            animation: "pulse 2s infinite",
            marginBottom: 10
          }}
        >
          <use href="#themed-logo" />
        </svg>
        <Text variant="body" sx={{ fontFamily: "monospace" }}>
          {isMigrating
            ? strings.migratingDatabaseNotice()
            : strings.decryptingNotes()}
        </Text>
        {slow && !isMigrating ? <SlowOpenHint /> : null}
      </div>
    );
  performance.mark("render:app");
  return <Component route={routeProps?.route || "login:email"} />;
}

const hintButton: React.CSSProperties = {
  marginTop: 14,
  padding: "8px 18px",
  borderRadius: 6,
  border: "none",
  background: "#2a6496",
  color: "white",
  fontSize: 14,
  cursor: "pointer"
};

/** Shown when opening takes long: usually another tab holds the journal. */
function SlowOpenHint() {
  return (
    <div
      id="slow-open-hint"
      style={{ maxWidth: 420, textAlign: "center", marginTop: 16 }}
    >
      <Text variant="body" as="p">
        {L(
          "Taking too long? Appojournal is probably open in another tab or window of this browser.",
          "Ci mette troppo? Probabilmente Appojournal è aperto in un'altra scheda o finestra di questo browser."
        )}
      </Text>
      <button
        id="use-here"
        style={hintButton}
        onClick={() => void useJournalHere()}
      >
        {L("Use it here", "Usa qui")}
      </button>
      <Text variant="subBody" as="p" sx={{ mt: 2 }}>
        {L(
          "If nothing changes, close the other tabs of Appojournal and reload this page.",
          "Se non cambia nulla, chiudi le altre schede di Appojournal e ricarica questa pagina."
        )}
      </Text>
    </div>
  );
}

/** A tab that stepped aside: nothing is open here. */
function PassiveTab() {
  return (
    <div
      id="passive-tab"
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        fontFamily: "system-ui, sans-serif",
        textAlign: "center",
        padding: 24,
        color: "#1f2937"
      }}
    >
      <img src="/favicon.svg" alt="" width={64} height={64} />
      <h2 style={{ marginBottom: 6 }}>
        {L(
          "Appojournal is open in another tab",
          "Appojournal è aperto in un'altra scheda"
        )}
      </h2>
      <p style={{ maxWidth: 420, margin: 0, color: "#4b5563" }}>
        {L(
          "Your journal is in use in another tab or window of this browser. Everything you wrote here was saved.",
          "Il tuo diario è in uso in un'altra scheda o finestra di questo browser. Quello che avevi scritto qui è stato salvato."
        )}
      </p>
      <button
        id="use-here"
        style={hintButton}
        onClick={() => void useJournalHere()}
      >
        {L("Use it here", "Usa qui")}
      </button>
    </div>
  );
}

if (import.meta.hot) import.meta.hot.accept();
