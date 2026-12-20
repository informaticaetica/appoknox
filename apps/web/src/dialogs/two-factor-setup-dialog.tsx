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


import React, { Suspense, useState } from "react";
import { Box, Button, Flex, Text } from "@theme-ui/components";
import Dialog from "../components/dialog";
import Field from "../components/field";
import { BaseDialogProps, DialogManager } from "../common/dialog-manager";
import { db } from "../common/db";
import { writeToClipboard } from "../utils/clipboard";
import { showToast } from "../utils/toast";
import { L } from "../common/start-text";

const QRCode = React.lazy(() => import("../re-exports/react-qrcode-logo"));

type TwoFactorSetupDialogProps = BaseDialogProps<boolean> & {
  totpURI: string;
  backupCodes: string[];
};

/**
 * Second half of turning on two-step sign-in: the person scans the QR code
 * with an authenticator app, keeps the backup codes and types the first
 * code, which proves the app works.
 */
export const TwoFactorSetupDialog = DialogManager.register(
  function TwoFactorSetupDialog(props: TwoFactorSetupDialogProps) {
    const { totpURI, backupCodes, onClose } = props;
    const [error, setError] = useState<string>();
    const [loading, setLoading] = useState(false);
    const secret = new URL(totpURI).searchParams.get("secret") || "";

    return (
      <Dialog
        testId="two-factor-setup-dialog"
        isOpen={true}
        title={L("Turn on two-step sign-in", "Attiva la verifica in due passaggi")}
        width={440}
        onClose={() => onClose(false)}
        positiveButton={{
          form: "twoFactorForm",
          type: "submit",
          text: L("Turn on", "Attiva"),
          loading,
          disabled: loading
        }}
        negativeButton={{
          text: L("Cancel", "Annulla"),
          onClick: () => onClose(false)
        }}
      >
        <Box
          id="twoFactorForm"
          as="form"
          onSubmit={async (e) => {
            e.preventDefault();
            const data = new FormData(e.target as HTMLFormElement);
            const code = String(data.get("twoFactorCode") || "").replace(
              /\s+/g,
              ""
            );
            setLoading(true);
            setError(undefined);
            try {
              await db.appoSync.confirmTwoFactor(code);
              onClose(true);
            } catch {
              setError(
                L(
                  "That code did not work. Check the phone's clock and try the newest code.",
                  "Il codice non era giusto. Controlla l'ora del telefono e prova il codice più recente."
                )
              );
              setLoading(false);
            }
          }}
        >
          <Text variant="body" as="p">
            {L(
              "1. Scan this code with an authenticator app (Google Authenticator, Aegis, 2FAS…).",
              "1. Inquadra questo codice con un'app di autenticazione (Google Authenticator, Aegis, 2FAS…)."
            )}
          </Text>
          <Flex sx={{ justifyContent: "center", my: 2 }}>
            <Suspense fallback={null}>
              <QRCode value={totpURI} ecLevel="M" size={180} />
            </Suspense>
          </Flex>
          <Text variant="subBody" as="p" sx={{ wordBreak: "break-all" }}>
            {L("Or type this key in the app: ", "Oppure scrivi questa chiave nell'app: ")}
            <code id="two-factor-secret">{secret}</code>
          </Text>

          <Text variant="body" as="p" mt={3}>
            {L(
              "2. Keep these backup codes somewhere safe. Each one works once, if you lose the phone.",
              "2. Conserva questi codici di riserva in un posto sicuro. Ognuno vale una volta, se perdi il telefono."
            )}
          </Text>
          <Box
            id="two-factor-backup-codes"
            sx={{
              fontFamily: "monospace",
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 1,
              my: 1,
              p: 2,
              bg: "var(--background-secondary)",
              borderRadius: "default"
            }}
          >
            {backupCodes.map((c) => (
              <Text key={c} variant="body">
                {c}
              </Text>
            ))}
          </Box>
          <Button
            type="button"
            variant="secondary"
            onClick={async () => {
              await writeToClipboard({ "text/plain": backupCodes.join("\n") });
              showToast("success", L("Backup codes copied", "Codici copiati"));
            }}
          >
            {L("Copy the backup codes", "Copia i codici di riserva")}
          </Button>

          <Text variant="body" as="p" mt={3}>
            {L(
              "3. Type the 6-digit code the app shows now.",
              "3. Scrivi il codice di 6 cifre che l'app mostra adesso."
            )}
          </Text>
          <Field
            id="twoFactorCode"
            name="twoFactorCode"
            label={L("Code", "Codice")}
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="123456"
            required
          />
          {error && (
            <Text mt={1} variant="error">
              {error}
            </Text>
          )}
        </Box>
      </Dialog>
    );
  }
);
