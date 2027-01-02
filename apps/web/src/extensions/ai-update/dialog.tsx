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
import { useCallback, useEffect, useRef, useState } from "react";
import { Box, Button, Flex, Text } from "@theme-ui/components";
import type { AiConnection, AiProposal, AiSharedNote } from "@notesnook/core";
import { diff } from "diffblazer";
import Dialog from "../../components/dialog";
import { cleanHtml } from "../../common/appotree-io";
import { db } from "../../common/db";
import { BaseDialogProps, DialogManager } from "../../common/dialog-manager";
import { ConfirmDialog } from "../../dialogs/confirm";
import { useEditorStore } from "../../stores/editor-store";
import { showToast } from "../../utils/toast";
import { markdownToNote, sameNote } from "./convert";
import { OpenNote, readNote, readShareable, updateNote } from "./notes";

type Review = { proposal: AiProposal; note?: OpenNote; html?: string; error?: string };
const date = (t: number) => new Date(t).toLocaleString("it-IT", { dateStyle: "short", timeStyle: "short" });
const message = (e: unknown) => {
  const { status, code } = e as { status?: number; code?: string };
  return status === 404 && code !== "unknown_connection"
    ? "Questo server non ha ancora le modifiche IA."
    : (e as Error)?.message || "Operazione non riuscita. Riprova.";
};
const box = { mb: 3, p: 2, border: "1px solid", borderColor: "border", borderRadius: "default" } as const;
const changes = {
  position: "relative",
  maxHeight: "40vh", overflowY: "auto", overflowWrap: "anywhere", fontFamily: "body", color: "paragraph", my: 2,
  ins: { bg: "#1a7f3733", textDecoration: "underline" },
  del: { bg: "#cf222e33", textDecoration: "line-through" }
} as const;

/** The comparison, opened at the first change. */
function Changes({ before, after }: { before: string; after: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const first = ref.current?.querySelector<HTMLElement>("ins,del");
    if (ref.current && first) ref.current.scrollTop = first.offsetTop - 40;
  }, [before, after]);
  return <Box ref={ref} data-test-id="ai-changes" sx={changes}
    dangerouslySetInnerHTML={{ __html: cleanHtml(diff(cleanHtml(before), after)) }} />;
}

async function review(proposal: AiProposal): Promise<Review> {
  if (proposal.content === undefined) return { proposal, error: "Questa proposta non si può aprire con la tua chiave." };
  try {
    return { proposal, note: await readNote(proposal.noteId), html: markdownToNote(proposal.content) };
  } catch (e) { return { proposal, error: message(e) }; }
}

/**
 * Notes shared with the assistants and the changes they propose. Nothing is
 * written in a note until "Approva".
 */
export const AiUpdateDialog = DialogManager.register(function AiUpdateDialog(
  { onClose, noteId }: BaseDialogProps<boolean> & { noteId?: string }
) {
  const [target] = useState(() => {
    const session = useEditorStore.getState().getActiveSession();
    return noteId || (session && "note" in session ? session.note.id : undefined);
  });
  const [title, setTitle] = useState("");
  const [connections, setConnections] = useState<AiConnection[]>([]);
  const [connection, setConnection] = useState("");
  const [shared, setShared] = useState<AiSharedNote[]>([]);
  const [reviews, setReviews] = useState<Review[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const list = await db.appoSync.listAiConnections();
    const state = await db.appoSync.listAiShared();
    setConnections(list);
    setConnection((id) => list.some((c) => c.id === id) ? id : list[0]?.id || "");
    setShared(state.shared);
    setReviews(await Promise.all(state.proposals.map(review)));
  }, []);
  useEffect(() => {
    load().catch((e) => setError(message(e)));
    if (target) void db.notes.note(target).then((note) => setTitle(note?.title || ""));
  }, [load, target]);

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await work(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }
  const share = () => run(async () => {
    const name = connections.find((c) => c.id === connection)?.name;
    if (!target || !name) return;
    const note = await readShareable(target);
    if (!(await ConfirmDialog.show({ title: `Condividere «${note.title}» con ${name}?`,
      message: `${name} e il suo fornitore potranno leggere titolo e testo di questa nota. Una copia leggibile resta sul server di Appojournal per 7 giorni, o finché non smetti di condividerla.`,
      positiveButtonText: "Condividi", negativeButtonText: "Annulla" }))) return;
    await db.appoSync.shareWithAi(note.id, { title: note.title, content: note.markdown, version: note.version,
      connectionId: connection });
    await load();
    showToast("success", `Ora chiedi a ${name} di aggiornare la nota.`);
  });
  const stop = (note: AiSharedNote) => run(async () => {
    await db.appoSync.stopSharingWithAi(note.noteId);
    await load();
  });
  const reject = ({ proposal }: Review) => run(async () => {
    await db.appoSync.removeAiProposal(proposal.id);
    await load();
  });
  const approve = ({ proposal, note, html }: Review) => run(async () => {
    if (!note || !html) return;
    const current = await readNote(note.id);
    if (current.readonly) throw Error("La nota è in sola lettura. Sbloccala e riprova.");
    // What is approved is exactly the comparison on screen.
    if (current.title !== note.title || current.html !== note.html) {
      await load();
      throw Error("La nota è cambiata mentre guardavi il confronto. L’ho aggiornato: ricontrollalo.");
    }
    if (!sameNote(current.html, html)) await updateNote(current, html);
    // The copy on the server is now old, so the sharing ends with it.
    await db.appoSync.stopSharingWithAi(note.id);
    await db.appoSync.removeAiProposal(proposal.id);
    await load();
    showToast("success", "Nota aggiornata. La versione precedente è nella cronologia di questo dispositivo.");
  });

  return <Dialog isOpen title="Modifiche IA" width={680} onClose={() => onClose(false)}
    description="Un’IA può leggere solo le note che condividi e proporre un nuovo testo. Decidi tu se usarlo."
    negativeButton={{ text: "Chiudi", onClick: () => onClose(false) }}>
    {error && <Text variant="error" role="alert" sx={{ display: "block", mb: 2 }}>{error}</Text>}
    {reviews?.map((item) => {
      const { proposal, note, html } = item;
      return <Box key={proposal.id} data-test-id="ai-proposal" sx={box}>
        <Text variant="subBody" sx={{ display: "block" }}>{proposal.source} · {date(proposal.createdAt)}</Text>
        <Text sx={{ display: "block", fontWeight: "bold", my: 1, overflowWrap: "anywhere" }}>{note?.title || "Proposta"}</Text>
        {proposal.summary && <Text sx={{ display: "block", overflowWrap: "anywhere" }}>{proposal.summary}</Text>}
        {item.error && <Text variant="error" sx={{ display: "block" }}>{item.error}</Text>}
        {note && note.version !== proposal.version && <Text variant="error" data-test-id="ai-stale" sx={{ display: "block", mt: 1 }}>
          Hai cambiato la nota dopo averla condivisa. Approvando, le tue ultime modifiche segnate in rosso saranno tolte.</Text>}
        {note && html && <Changes before={note.html} after={html} />}
        <Flex sx={{ gap: 2, mt: 2 }}>
          {note && html && <Button variant="accent" disabled={busy} onClick={() => void approve(item)}>Approva</Button>}
          <Button variant="secondary" disabled={busy} onClick={() => void reject(item)}>Rifiuta</Button>
        </Flex>
      </Box>;
    })}
    {reviews && !reviews.length && <Text sx={{ display: "block", mb: 3 }}>Nessuna modifica da approvare.</Text>}
    {reviews && <Box sx={box}>
      <Text sx={{ display: "block", fontWeight: "bold", mb: 2 }}>Condividi una nota</Text>
      {!connections.length ? <Text>Prima collega un’IA da Bozze IA.</Text>
        : !target ? <Text>Apri la nota da condividere, poi torna qui.</Text>
        : <Flex sx={{ gap: 2, alignItems: "center", flexWrap: "wrap" }}>
          <Text sx={{ flex: "1 1 200px", overflowWrap: "anywhere" }}>«{title}»</Text>
          <select aria-label="IA con cui condividere" value={connection} style={{ padding: 6 }}
            onChange={(e) => setConnection(e.target.value)}>
            {connections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <Button variant="accent" disabled={busy} onClick={() => void share()}>Condividi</Button>
        </Flex>}
    </Box>}
    {!!shared.length && <Text sx={{ display: "block", fontWeight: "bold", mb: 1 }}>Note condivise ora</Text>}
    {shared.map((note) => <Flex key={note.noteId} data-test-id="ai-shared" sx={{ alignItems: "center", gap: 2, mb: 1 }}>
      <Text sx={{ flex: 1, overflowWrap: "anywhere" }}>«{note.title}» · {note.source} · fino al {date(note.expiresAt)}</Text>
      <Button variant="secondary" disabled={busy} onClick={() => void stop(note)}>Smetti di condividere</Button>
    </Flex>)}
  </Dialog>;
});
