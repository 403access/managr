"use client";

import Link from "next/link";
import { addHandoverNote, deleteHandover, moveHandover, removeHandoverItem, saveHandover, saveHandoverScope, sealHandover } from "@/server/actions";
import type { handoverView } from "@/server/views";
import { formatDate } from "@/domain/calendar";
import { formatEuro } from "@/domain/money";
import type { HandoverStatus } from "@/domain/handover";
import { queryKeys, viewPath } from "@/client/query-keys";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { useI18n } from "@/components/locale-provider";
import { useView, ViewGate } from "@/components/use-view";
import { Card, Check, Empty, Field, LinkButton, PageHeader, Pill, Stat, TextArea, TextInput, textLinkClass } from "@/components/ui";

type Handover = NonNullable<ReturnType<typeof handoverView>>;

const EVENT_LABEL: Record<string, string> = {
  created: "created",
  updated: "updated",
  scope: "scope",
  note: "note",
  "item-removed": "item-removed",
  sealed: "sealed",
  downloaded: "downloaded",
  imported: "imported",
  delivered: "delivered",
  accepted: "accepted",
  revoked: "revoked",
};

function statusActionKey(status: HandoverStatus): "handover.markDelivered" | "handover.markAccepted" | "handover.revoke" | null {
  if (status === "delivered") return "handover.markDelivered";
  if (status === "accepted") return "handover.markAccepted";
  if (status === "revoked") return "handover.revoke";
  return null;
}

function Counts({ data }: { data: Handover }) {
  const { t } = useI18n();
  return (
    <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
      <Stat label={t("handover.tasks")} value={String(data.counts.tasks)} hint={t("handover.deliverableCount", { count: data.counts.deliverables })} />
      <Stat label={t("handover.invoices")} value={String(data.counts.invoices)} />
      <Stat label={t("handover.documents")} value={String(data.counts.documents)} />
      <Stat label={t("handover.credentials")} value={String(data.counts.credentials)} />
      <Stat label={t("handover.notes")} value={String(data.counts.notes)} />
    </div>
  );
}

function Metadata({ data }: { data: Handover }) {
  const { t } = useI18n();
  return (
    <Card>
      <h2 className="mb-3 text-xl">{t("handover.metadata")}</h2>
      {data.canEdit ? (
        <ActionForm action={saveHandover}>
          <input type="hidden" name="id" value={data.handover.id} />
          <input type="hidden" name="projectId" value={data.project?.id ?? ""} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("common.title")}>
              <TextInput name="title" defaultValue={data.handover.title} required />
            </Field>
            <Field label={t("handover.project")}>
              <p className="flex min-h-11 items-center text-sm">{data.project?.name ?? t("handover.noProject")}</p>
            </Field>
            <Field label={t("handover.recipient")}>
              <TextInput name="recipient" defaultValue={data.handover.recipient} autoComplete="off" />
            </Field>
            <Field label={t("handovers.recipientEmail")}>
              <TextInput name="recipientEmail" type="email" defaultValue={data.handover.recipientEmail} autoComplete="off" />
            </Field>
            <Field label={t("handover.expires")} hint={t("handovers.expiresHint")}>
              <TextInput name="expiresOn" type="date" defaultValue={data.handover.expiresOn ?? ""} />
            </Field>
            <div />
            <div className="sm:col-span-2">
              <Field label={t("handovers.note")}>
                <TextArea name="note" defaultValue={data.handover.note} compact />
              </Field>
            </div>
          </div>
          <SubmitButton>{t("handover.saveMetadata")}</SubmitButton>
        </ActionForm>
      ) : (
        <dl className="grid gap-2 text-sm">
          <div><dt className="text-xs text-muted uppercase">{t("handover.recipient")}</dt><dd>{data.handover.recipient || "—"}</dd></div>
          <div><dt className="text-xs text-muted uppercase">{t("handover.expires")}</dt><dd>{data.handover.expiresOn ? formatDate(data.handover.expiresOn) : "—"}</dd></div>
          {data.handover.note ? <div><dt className="text-xs text-muted uppercase">{t("handovers.note")}</dt><dd className="whitespace-pre-wrap">{data.handover.note}</dd></div> : null}
        </dl>
      )}
    </Card>
  );
}

function SealCard({ data }: { data: Handover }) {
  const { t } = useI18n();
  if (!data.canEdit) return null;
  return (
    <Card className="border-amber/40 bg-amber/5">
      <h2 className="text-xl">{t("handover.seal")}</h2>
      <p className="mt-1 text-sm text-muted">{t("handover.sealLede")}</p>
      <p className="mt-2 text-sm text-clay">{t("handover.secretWarning")}</p>
      <ActionForm action={sealHandover} className="mt-3 grid gap-3">
        <input type="hidden" name="id" value={data.handover.id} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("handover.passphrase")}>
            <TextInput name="passphrase" type="password" minLength={12} autoComplete="new-password" required />
          </Field>
          <Field label={t("handover.passphraseConfirm")}>
            <TextInput name="passphraseConfirm" type="password" minLength={12} autoComplete="new-password" required />
          </Field>
        </div>
        <p className="text-xs leading-relaxed text-muted">{t("handover.sealHint")}</p>
        <SubmitButton>{t("handover.sealAction")}</SubmitButton>
      </ActionForm>
    </Card>
  );
}

function PackageCard({ data }: { data: Handover }) {
  const { t, label } = useI18n();
  if (!data.handover.packageReady) return null;
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-xl">{t("handover.package")}</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted">{t("handover.packageHint")}</p>
        </div>
        <Pill tone={data.handover.status}>{label(data.handover.status)}</Pill>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <LinkButton href={`/handovers/${data.handover.id}/package`}>{t("handover.downloadPackage")}</LinkButton>
        <LinkButton href={`/handovers/${data.handover.id}/dossier`} tone="quiet">{t("handover.downloadDossier")}</LinkButton>
      </div>
      {data.handover.packageSha256 ? (
        <p className="mt-3 font-mono text-[11px] break-all text-muted">{t("handover.hash")}: {data.handover.packageSha256}</p>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">
        {data.nextStatuses.map((status) => {
          const key = statusActionKey(status);
          if (!key) return null;
          return (
            <ActionForm key={status} action={moveHandover} compact confirm={status === "revoked" ? t("handover.revoke") : undefined}>
              <input type="hidden" name="id" value={data.handover.id} />
              <input type="hidden" name="status" value={status} />
              <SubmitButton tone={status === "revoked" ? "danger" : "quiet"}>{t(key)}</SubmitButton>
            </ActionForm>
          );
        })}
      </div>
    </Card>
  );
}

function ScopeCard({ data }: { data: Handover }) {
  const { t } = useI18n();
  const hasProject = data.items.some((item) => item.kind === "project");
  if (!data.canEdit) {
    return (
      <Card>
        <h2 className="text-xl">{t("handover.scope")}</h2>
        <p className="mt-1 text-sm text-muted">{t("handover.readonly")}</p>
      </Card>
    );
  }
  return (
    <Card>
      <h2 className="text-xl">{t("handover.scope")}</h2>
      <p className="mt-1 text-sm text-muted">{t("handover.scopeLede")}</p>
      <ActionForm action={saveHandoverScope} className="mt-3 grid gap-4">
        <input type="hidden" name="id" value={data.handover.id} />
        {data.project ? <Check name="includeProject" label={t("handover.includeProject")} defaultChecked={hasProject} /> : null}
        <div>
          <h3 className="text-sm font-medium">{t("handover.tasks")}</h3>
          {data.tasks.length === 0 ? <p className="text-xs text-muted">{t("handover.noTasks")}</p> : (
            <div className="grid gap-1 sm:grid-cols-2">
              {data.tasks.map((task) => (
                <Check key={task.id} name="task" value={task.id} label={task.title} defaultChecked={task.selected} hint={[task.deliverable ? "deliverable" : task.status, task.dueDate ? formatDate(task.dueDate) : ""].filter(Boolean).join(" · ")} />
              ))}
            </div>
          )}
        </div>
        <div>
          <h3 className="text-sm font-medium">{t("handover.invoices")}</h3>
          {data.invoices.length === 0 ? <p className="text-xs text-muted">{t("handover.noInvoices")}</p> : (
            <div className="grid gap-1 sm:grid-cols-2">
              {data.invoices.map((invoice) => (
                <Check key={invoice.id} name="invoice" value={invoice.id} label={`${invoice.number} · ${invoice.customerName}`} defaultChecked={invoice.selected} hint={`${formatDate(invoice.issueDate)} · ${formatEuro(invoice.grossCents)} · ${invoice.status}`} />
              ))}
            </div>
          )}
          <p className="mt-1 text-xs leading-relaxed text-muted">{t("handover.invoiceDocumentHint")}</p>
        </div>
        <div>
          <h3 className="text-sm font-medium">{t("handover.documents")}</h3>
          {data.documents.length === 0 ? <p className="text-xs text-muted">{t("handover.noDocuments")}</p> : (
            <div className="grid max-h-72 gap-1 overflow-y-auto sm:grid-cols-2">
              {data.documents.map((document) => (
                <Check key={document.id} name="document" value={document.id} label={document.title} defaultChecked={document.selected} hint={`${Math.ceil(document.sizeBytes / 1024)} KB`} />
              ))}
            </div>
          )}
        </div>
        <div>
          <h3 className="text-sm font-medium">{t("handover.credentials")}</h3>
          {data.credentials.length === 0 ? <p className="text-xs text-muted">{t("handover.noCredentials")}</p> : (
            <div className="grid gap-1 sm:grid-cols-2">
              {data.credentials.map((credential) => (
                <Check key={credential.id} name="credential" value={credential.id} label={credential.label} defaultChecked={credential.selected} hint={`${credential.username || "—"} · ${credential.secretHint}`} />
              ))}
            </div>
          )}
        </div>
        <SubmitButton>{t("handover.saveScope")}</SubmitButton>
      </ActionForm>
    </Card>
  );
}

function ItemList({ data }: { data: Handover }) {
  const { t } = useI18n();
  const items = data.items.filter((item) => item.kind !== "note" && !(item.kind === "invoice" && item.refId === null));
  if (items.length === 0) return <Empty>{t("handover.noItems")}</Empty>;
  return (
    <div className="grid gap-2">
      {items.map((item) => (
        <Card key={item.id} className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm font-medium">{item.label}</p>
            <p className="text-xs text-muted">{item.kind}{item.detail ? ` · ${item.detail}` : ""}</p>
          </div>
          {data.canEdit ? (
            <ActionForm action={removeHandoverItem} compact>
              <input type="hidden" name="handoverId" value={data.handover.id} />
              <input type="hidden" name="id" value={item.id} />
              <SubmitButton tone="quiet">{t("common.remove")}</SubmitButton>
            </ActionForm>
          ) : null}
        </Card>
      ))}
    </div>
  );
}

function NotesCard({ data }: { data: Handover }) {
  const { t } = useI18n();
  const notes = data.items.filter((item) => item.kind === "note");
  return (
    <Card>
      <h2 className="text-xl">{t("handover.notes")}</h2>
      {notes.length === 0 ? <p className="mt-1 text-sm text-muted">{t("handover.noNotes")}</p> : (
        <div className="mt-3 grid gap-2">
          {notes.map((note) => (
            <div key={note.id} className="rounded-xl border border-line p-3">
              <div className="flex items-start justify-between gap-2">
                <p className="font-medium">{note.label}</p>
                {data.canEdit ? (
                  <ActionForm action={removeHandoverItem} compact>
                    <input type="hidden" name="handoverId" value={data.handover.id} />
                    <input type="hidden" name="id" value={note.id} />
                    <SubmitButton tone="quiet">{t("common.remove")}</SubmitButton>
                  </ActionForm>
                ) : null}
              </div>
              <p className="mt-1 text-sm whitespace-pre-wrap text-muted">{note.body}</p>
            </div>
          ))}
        </div>
      )}
      {data.canEdit ? (
        <ActionForm action={addHandoverNote} className="mt-4 grid gap-3" resetOnSuccess>
          <input type="hidden" name="id" value={data.handover.id} />
          <Field label={t("handover.noteTitle")}><TextInput name="title" required /></Field>
          <Field label={t("handover.noteBody")}><TextArea name="body" required compact /></Field>
          <SubmitButton tone="quiet">{t("handover.addNote")}</SubmitButton>
        </ActionForm>
      ) : null}
    </Card>
  );
}

function ImportedInvoices({ data }: { data: Handover }) {
  const { t } = useI18n();
  const invoices = data.items.flatMap((item) => (item.kind === "invoice" && item.refId === null && item.invoice ? [item.invoice] : []));
  if (invoices.length === 0) return null;
  return (
    <Card>
      <h2 className="text-xl">{t("handover.importedInvoices")}</h2>
      <div className="mt-3 grid gap-4">
        {invoices.map((invoice, invoiceIndex) => (
          <div key={`${invoice.number}-${invoiceIndex}`} className="rounded-xl border border-line p-3">
            <p className="font-medium">{invoice.number} · {invoice.customerName}</p>
            <p className="text-xs text-muted">{formatDate(invoice.issueDate)} · {formatEuro(invoice.grossCents)}</p>
            <table className="mt-2 w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted uppercase">
                  <th className="py-1">{t("common.title")}</th>
                  <th className="py-1">{t("common.amount")}</th>
                </tr>
              </thead>
              <tbody>
                {invoice.lines.map((line, index) => (
                  <tr key={index} className="border-t border-line">
                    <td className="py-1">{line.description}</td>
                    <td className="py-1 font-mono">{formatEuro(line.netCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </Card>
  );
}

function HistoryCard({ data }: { data: Handover }) {
  const { t, label } = useI18n();
  return (
    <Card>
      <h2 className="text-xl">{t("handover.history")}</h2>
      {data.events.length === 0 ? <p className="mt-1 text-sm text-muted">{t("handover.noHistory")}</p> : (
        <ol className="mt-3 grid gap-2">
          {data.events.map((event) => (
            <li key={event.id} className="flex flex-wrap items-baseline justify-between gap-2 border-t border-line pt-2 text-sm first:border-0 first:pt-0">
              <span>
                <span className="font-medium">{label(EVENT_LABEL[event.type] ?? event.type)}</span>
                {event.fromStatus && event.toStatus && event.fromStatus !== event.toStatus ? (
                  <span className="text-muted"> · {label(event.fromStatus)} → {label(event.toStatus)}</span>
                ) : null}
              </span>
              <time className="font-mono text-xs text-muted" dateTime={event.at}>{event.at.replace("T", " ").slice(0, 19)}</time>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

export function HandoverScreen({ id }: { id: number }) {
  const query = useView<Handover>(queryKeys.handover(id), viewPath.handover(id));
  const { t, label } = useI18n();
  return (
    <ViewGate query={query}>
      {(data) => (
        <>
          <Link className="mb-4 inline-flex min-h-11 items-center text-sm font-medium text-pine" href="/handovers">← {t("handover.back")}</Link>
          <PageHeader
            title={data.handover.title}
            lede={[data.project?.name ?? t("handover.noProject"), data.handover.recipient].filter(Boolean).join(" · ")}
            action={<Pill tone={data.handover.status}>{label(data.handover.status)}</Pill>}
          />
          <div className="grid gap-4">
            <Counts data={data} />
            <Metadata data={data} />
            <PackageCard data={data} />
            <SealCard data={data} />
            <ScopeCard data={data} />
            {!data.canEdit ? <ItemList data={data} /> : null}
            <NotesCard data={data} />
            <ImportedInvoices data={data} />
            <HistoryCard data={data} />
            {data.canEdit ? (
              <Card>
                <ActionForm action={deleteHandover} compact confirm={t("handover.removeConfirm")}>
                  <input type="hidden" name="id" value={data.handover.id} />
                  <SubmitButton tone="danger">{t("handover.remove")}</SubmitButton>
                </ActionForm>
              </Card>
            ) : null}
          </div>
        </>
      )}
    </ViewGate>
  );
}
