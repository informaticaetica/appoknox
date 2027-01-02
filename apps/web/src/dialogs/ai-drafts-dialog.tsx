/*
This file is part of Appojournal, a fork of the Notesnook project.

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

import { useCallback, useEffect, useState } from "react";
import { Box, Button, Flex, Text } from "@theme-ui/components";
import type { AiConnection, AiDraft } from "@notesnook/core";
import Dialog from "../components/dialog";
import { BaseDialogProps, DialogManager } from "../common/dialog-manager";
import { cleanHtml } from "../common/appotree-io";
import { draftToHtml } from "../common/draft-markdown";
import { refreshStores } from "../common/note-tree";
import { db } from "../common/db";
import { showToast } from "../utils/toast";
import { ConfirmDialog } from "./confirm";
import { noteText, PublicNoteDialog } from "./public-note-dialog";

type Approved = { id: string; title: string; html: string };
const date = (t: number) => new Date(t).toLocaleString("it-IT", { dateStyle: "short", timeStyle: "short" });
const message = (e: unknown) => (e as { status?: number })?.status === 404
  ? "Questo server non ha ancora la casella Bozze IA."
  : (e as Error)?.message || "Operazione non riuscita. Riprova.";

/**
 * Drafts left by the connected assistants. Nothing here is a note until
 * "Approva", and publishing is a second, separate choice in its own dialog.
 */
export const AiDraftsDialog = DialogManager.register(function AiDraftsDialog(
  { onClose }: BaseDialogProps<boolean>
) {
  const [drafts, setDrafts] = useState<AiDraft[]>();
  const [connections, setConnections] = useState<AiConnection[]>([]);
  const [approved, setApproved] = useState<Approved[]>([]);
  const [code, setCode] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      setDrafts(await db.appoSync.listAiDrafts());
      setConnections(await db.appoSync.listAiConnections());
    } catch (e) { setError(message(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await work(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }
  const approve = (draft: AiDraft) => run(async () => {
    const html = cleanHtml(draftToHtml(draft.content || ""));
    // The draft's id becomes the note's id: retrying never makes a second copy.
    if (!(await db.notes.exists(draft.id)))
      await db.notes.add({ id: draft.id, title: draft.title, content: { type: "tiptap", data: html } });
    await refreshStores();
    await db.appoSync.removeAiDraft(draft.id);
    setDrafts((list) => list?.filter((d) => d.id !== draft.id));
    setApproved((list) => [...list, { id: draft.id, title: draft.title || "", html }]);
    showToast("success", "Bozza salvata nel diario. È privata.");
  });
  const discard = (draft: AiDraft) => run(async () => {
    if (!(await ConfirmDialog.show({ title: "Scartare la bozza?", message: "La bozza sarà eliminata.",
      positiveButtonText: "Scarta", negativeButtonText: "Annulla" }))) return;
    await db.appoSync.removeAiDraft(draft.id);
    setDrafts((list) => list?.filter((d) => d.id !== draft.id));
  });
  const disconnect = (c: AiConnection) => run(async () => {
    if (!(await ConfirmDialog.show({ title: `Scollegare ${c.name}?`, message: "Non potrà più lasciare bozze né leggere le note condivise con lei.",
      positiveButtonText: "Scollega", negativeButtonText: "Annulla" }))) return;
    await db.appoSync.removeAiConnection(c.id);
    setConnections((list) => list.filter((x) => x.id !== c.id));
  });
  const address = db.appoSync.aiConnectorUrl;

  return <Dialog isOpen title="Bozze IA" width={620} onClose={() => onClose(false)}
    description="Le IA collegate lasciano qui i testi. Diventano note solo se li approvi."
    negativeButton={{ text: "Chiudi", onClick: () => onClose(false) }}>
    {error && <Text variant="error" role="alert" sx={{ display: "block", mb: 2 }}>{error}</Text>}
    {approved.map((note) => <Flex key={note.id} data-test-id="ai-approved" sx={{ alignItems: "center", gap: 2, mb: 2,
      p: 2, border: "1px solid", borderColor: "border", borderRadius: "default", flexWrap: "wrap" }}>
      <Text sx={{ flex: "1 1 200px", overflowWrap: "anywhere" }}>«{note.title}» è nel diario, privata.</Text>
      <Button variant="secondary" onClick={() => void PublicNoteDialog.show({ noteId: note.id, title: note.title,
        text: noteText(note.html) })}>Rendi pubblica…</Button>
    </Flex>)}
    {drafts && !drafts.length && <Text sx={{ display: "block", mb: 3 }}>Nessuna bozza in attesa.</Text>}
    {drafts?.map((draft) => <Box key={draft.id} data-test-id="ai-draft" sx={{ mb: 3, p: 2, border: "1px solid",
      borderColor: "border", borderRadius: "default" }}>
      <Text variant="subBody" sx={{ display: "block" }}>{draft.source} · {date(draft.createdAt)}</Text>
      {draft.content === undefined
        ? <Text variant="error">Questa bozza non si può aprire con il tuo account.</Text>
        : <>
          <Text sx={{ display: "block", fontWeight: "bold", my: 1, overflowWrap: "anywhere" }}>{draft.title}</Text>
          <Box sx={{ maxHeight: "32vh", overflowY: "auto", overflowWrap: "anywhere", fontFamily: "body", color: "paragraph" }}
            dangerouslySetInnerHTML={{ __html: cleanHtml(draftToHtml(draft.content)) }} />
        </>}
      <Flex sx={{ gap: 2, mt: 2 }}>
        {draft.content !== undefined &&
          <Button variant="accent" disabled={busy} onClick={() => void approve(draft)}>Approva</Button>}
        <Button variant="secondary" disabled={busy} onClick={() => void discard(draft)}>Scarta</Button>
      </Flex>
    </Box>)}
    <Text sx={{ display: "block", fontWeight: "bold", mt: 2, mb: 1 }}>IA collegate</Text>
    {connections.map((c) => <Flex key={c.id} sx={{ alignItems: "center", gap: 2, mb: 1 }}>
      <Text sx={{ flex: 1, overflowWrap: "anywhere" }}>{c.name} · {c.lastUsedAt
        ? "ultimo uso " + date(c.lastUsedAt) : "mai usata"} · scade {date(c.expiresAt)}</Text>
      <Button variant="secondary" disabled={busy} onClick={() => void disconnect(c)}>Scollega</Button>
    </Flex>)}
    {code
      ? <Box sx={{ my: 2 }}>
        <Text sx={{ display: "block" }}>1. Nell’IA aggiungi un connettore personalizzato con questo indirizzo.</Text>
        <Text sx={{ display: "block", my: 1, fontFamily: "monospace", overflowWrap: "anywhere" }}>{address}</Text>
        <Button variant="secondary" onClick={() => navigator.clipboard.writeText(address)
          .then(() => showToast("success", "Indirizzo copiato."))
          .catch(() => setError("Seleziona e copia l’indirizzo mostrato."))}>Copia indirizzo</Button>
        <Text sx={{ display: "block", mt: 2 }}>2. Nella pagina che si apre scrivi questo codice. Vale 10 minuti e una sola volta.</Text>
        <Text data-test-id="ai-code" sx={{ display: "block", fontSize: 24, fontFamily: "monospace", fontWeight: "bold" }}>{code}</Text>
        <Button variant="secondary" mt={2} onClick={() => { setCode(undefined); void load(); }}>Ho finito</Button>
      </Box>
      : <Button variant="secondary" my={2} disabled={busy} onClick={() => void run(async () =>
        setCode(await db.appoSync.createAiPairingCode()))}>Collega un’IA</Button>}
  </Dialog>;
});
