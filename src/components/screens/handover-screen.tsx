"use client";

import Link from "next/link";
import { useState } from "react";
import {
  addHandoverUpdate,
  deleteHandover,
  exportHandoverSnapshot,
  moveHandover,
  removeHandoverUpdate,
  saveHandover,
  saveHandoverScope,
  saveHandoverShare,
} from "@/server/actions";
import type { handoverView } from "@/server/views";
import { formatDate } from "@/domain/calendar";
import { formatEuro } from "@/domain/money";
import { queryKeys, viewPath } from "@/client/query-keys";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { useI18n } from "@/components/locale-provider";
import { useView, ViewGate } from "@/components/use-view";
import { buttonClass, Card, Check, Field, PageHeader, Pill, SelectInput, Stat, TextArea, TextInput } from "@/components/ui";
import { withBasePath } from "@/lib/base-path";

type Handover = NonNullable<ReturnType<typeof handoverView>>;

function CopyShareLink({ path }: { path: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${path}`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      setCopied(false);
    }
  }
  return (
    <button type="button" className={buttonClass("quiet")} onClick={copy}>
      {copied ? t("handover.copied") : t("handover.copyLink")}
    </button>
  );
}

function Stats({ data }: { data: Handover }) {
  const { t } = useI18n();
  return (
    <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
      <Stat label={t("handover.projects")} value={String(data.projects.filter((project) => project.selected).length)} />
      <Stat label={t("handover.tasks")} value={String(data.tasks.length)} hint={t("handover.deliverableCount", { count: data.tasks.filter((task) => task.deliverable).length })} />
      <Stat label={t("handover.documents")} value={String(data.documents.filter((document) => document.selected).length)} />
      <Stat label={t("handover.invoices")} value={String(data.invoices.filter((invoice) => invoice.selected).length)} />
      <Stat label={t("handover.updates")} value={String(data.updates.length)} />
    </div>
  );
}

function MetadataCard({ data }: { data: Handover }) {
  const { t } = useI18n();
  return (
    <Card>
      <h2 className="mb-3 text-xl">{t("handover.metadata")}</h2>
      {data.canEdit ? (
        <ActionForm action={saveHandover}>
          <input type="hidden" name="id" value={data.handover.id} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("common.title")}>
              <TextInput name="title" defaultValue={data.handover.title} required />
            </Field>
            <Field label={t("handover.customer")}>
              <SelectInput name="customerId" defaultValue={data.handover.customerId ?? ""}>
                <option value="">{t("handover.noCustomer")}</option>
                {data.customers.map((customer) => (
                  <option key={customer.id} value={customer.id}>{customer.name}</option>
                ))}
              </SelectInput>
            </Field>
          </div>
          <Field label={t("handovers.note")}>
            <TextArea name="note" defaultValue={data.handover.note} compact />
          </Field>
          <SubmitButton>{t("handover.saveMetadata")}</SubmitButton>
        </ActionForm>
      ) : (
        <dl className="grid gap-2 text-sm">
          <div><dt className="text-xs text-muted uppercase">{t("handover.customer")}</dt><dd>{data.customer?.name ?? "—"}</dd></div>
          <div><dt className="text-xs text-muted uppercase">{t("handovers.note")}</dt><dd className="whitespace-pre-wrap">{data.handover.note || "—"}</dd></div>
        </dl>
      )}
    </Card>
  );
}

function StatusCard({ data }: { data: Handover }) {
  const { t, label } = useI18n();
  if (!data.canEdit) {
    return (
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xl">{t("common.status")}</h2>
            <p className="mt-1 text-sm text-muted">{t("handover.archivedReadonly")}</p>
          </div>
          <Pill tone={data.handover.status}>{label(data.handover.status)}</Pill>
        </div>
      </Card>
    );
  }
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xl">{t("common.status")}</h2>
          <p className="mt-1 text-sm text-muted">{t("handover.statusLede")}</p>
        </div>
        <Pill tone={data.handover.status}>{label(data.handover.status)}</Pill>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {data.nextStatuses.map((status) => (
          <ActionForm key={status} action={moveHandover} compact>
            <input type="hidden" name="id" value={data.handover.id} />
            <input type="hidden" name="status" value={status} />
            <SubmitButton tone="quiet">{label(status)}</SubmitButton>
          </ActionForm>
        ))}
      </div>
    </Card>
  );
}

function ScopeCard({ data }: { data: Handover }) {
  const { t } = useI18n();
  if (!data.canEdit) {
    return (
      <Card>
        <h2 className="text-xl">{t("handover.scope")}</h2>
        <p className="mt-1 text-sm text-muted">{t("handover.archivedReadonly")}</p>
        <div className="mt-3 grid gap-2 text-sm">
          {data.selectedProjects.map((project) => <p key={project.id} className="font-medium">{project.name}</p>)}
          {data.documents.filter((document) => document.selected).map((document) => (
            <p key={document.id} className="text-muted">{document.title}</p>
          ))}
        </div>
      </Card>
    );
  }
  return (
    <Card>
      <h2 className="text-xl">{t("handover.scope")}</h2>
      <p className="mt-1 text-sm text-muted">{t("handover.scopeLede")}</p>
      <ActionForm action={saveHandoverScope} className="mt-3 grid gap-5">
        <input type="hidden" name="id" value={data.handover.id} />
        <section>
          <h3 className="text-sm font-medium">{t("handover.projects")}</h3>
          <p className="text-xs text-muted">{t("handover.projectsHint")}</p>
          {data.projects.length === 0 ? <p className="text-xs text-muted">{t("handover.noProjects")}</p> : (
            <div className="mt-1 grid gap-1 sm:grid-cols-2">
              {data.projects.map((project) => (
                <Check key={project.id} name="project" value={project.id} label={project.name} defaultChecked={project.selected} hint={project.customerName ?? undefined} />
              ))}
            </div>
          )}
        </section>
        <section>
          <h3 className="text-sm font-medium">{t("handover.documents")}</h3>
          <p className="text-xs text-muted">{t("handover.documentsHint")}</p>
          {data.documents.length === 0 ? <p className="text-xs text-muted">{t("handover.noDocuments")}</p> : (
            <div className="mt-1 grid max-h-96 gap-2 overflow-y-auto pr-1">
              {data.documents.map((document) => (
                <div key={document.id} className="grid gap-2 rounded-xl border border-line p-2 sm:grid-cols-[minmax(0,1fr)_13rem] sm:items-center">
                  <Check name="document" value={document.id} label={document.title} defaultChecked={document.selected} hint={`${document.category} · ${Math.ceil(document.sizeBytes / 1024)} KB`} />
                  <SelectInput name={`placement:${document.id}`} defaultValue={document.placement ?? ""} aria-label={t("handover.documentPlacement")}>
                    <option value="">{t("handover.placeOverall")}</option>
                    {data.projects.map((project) => (
                      <option key={project.id} value={project.id}>{project.name}</option>
                    ))}
                  </SelectInput>
                </div>
              ))}
            </div>
          )}
        </section>
        <section>
          <h3 className="text-sm font-medium">{t("handover.invoices")}</h3>
          <p className="text-xs text-muted">{t("handover.invoiceDocumentHint")}</p>
          {data.invoices.length === 0 ? <p className="text-xs text-muted">{t("handover.noInvoices")}</p> : (
            <div className="mt-1 grid gap-1 sm:grid-cols-2">
              {data.invoices.map((invoice) => (
                <Check key={invoice.id} name="invoice" value={invoice.id} label={`${invoice.number} · ${invoice.customerName}`} defaultChecked={invoice.selected} hint={`${formatDate(invoice.issueDate)} · ${formatEuro(invoice.grossCents)} · ${invoice.status}`} />
              ))}
            </div>
          )}
        </section>
        <details>
          <summary className="cursor-pointer text-sm font-medium text-pine">{t("handover.internalCredentials")}</summary>
          <p className="mt-1 text-xs text-muted">{t("handover.internalCredentialsHint")}</p>
          {data.credentials.length === 0 ? <p className="text-xs text-muted">{t("handover.noCredentials")}</p> : (
            <div className="mt-1 grid gap-1 sm:grid-cols-2">
              {data.credentials.map((credential) => (
                <Check key={credential.id} name="credential" value={credential.id} label={credential.label} defaultChecked={credential.selected} hint={`${credential.username || "—"} · ${credential.secretHint}`} />
              ))}
            </div>
          )}
        </details>
        <SubmitButton>{t("handover.saveScope")}</SubmitButton>
      </ActionForm>
    </Card>
  );
}

function UpdatesCard({ data }: { data: Handover }) {
  const { t } = useI18n();
  const projects = data.selectedProjects;
  return (
    <Card>
      <h2 className="text-xl">{t("handover.updates")}</h2>
      <p className="mt-1 text-sm text-muted">{t("handover.updatesLede")}</p>
      {data.updates.length === 0 ? <p className="mt-2 text-sm text-muted">{t("handover.noUpdates")}</p> : (
        <div className="mt-3 grid gap-2">
          {data.updates.map((update) => (
            <div key={update.id} className="rounded-xl border border-line p-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-medium">{update.title}</p>
                  <p className="text-xs text-muted">
                    {formatDate(update.at.slice(0, 10))}
                    {update.projectName ? ` · ${update.projectName}` : ""}
                    {update.visible ? "" : ` · ${t("handover.internalOnly")}`}
                  </p>
                </div>
                {data.canEdit ? (
                  <ActionForm action={removeHandoverUpdate} compact>
                    <input type="hidden" name="handoverId" value={data.handover.id} />
                    <input type="hidden" name="id" value={update.id} />
                    <SubmitButton tone="quiet">{t("common.remove")}</SubmitButton>
                  </ActionForm>
                ) : null}
              </div>
              {update.body ? <p className="mt-1 text-sm whitespace-pre-wrap text-muted">{update.body}</p> : null}
            </div>
          ))}
        </div>
      )}
      {data.canEdit ? (
        <ActionForm action={addHandoverUpdate} className="mt-4 grid gap-3" resetOnSuccess>
          <input type="hidden" name="id" value={data.handover.id} />
          <Field label={t("handover.updateTitle")}><TextInput name="title" required /></Field>
          <Field label={t("handover.updateBody")}><TextArea name="body" compact /></Field>
          <Field label={t("handover.updateProject")}>
            <SelectInput name="projectId" defaultValue="">
              <option value="">{t("handover.overallCollaboration")}</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>{project.name}</option>
              ))}
            </SelectInput>
          </Field>
          <Check name="visible" label={t("handover.updateVisible")} defaultChecked />
          <SubmitButton tone="quiet">{t("handover.addUpdate")}</SubmitButton>
        </ActionForm>
      ) : null}
    </Card>
  );
}

function AccessCard({ data }: { data: Handover }) {
  const { t } = useI18n();
  const link = data.share.path ? withBasePath(data.share.path) : null;
  return (
    <Card>
      <h2 className="text-xl">{t("handover.access")}</h2>
      <p className="mt-1 text-sm text-muted">{t("handover.accessLede")}</p>
      <div className="mt-3 grid gap-2 rounded-xl border border-line p-3 text-sm">
        <p className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{link ? t("handover.shareLink") : t("handover.shareNoLink")}</span>
          <span className={link ? "font-mono text-xs break-all" : "text-muted"}>{link ?? t("handover.shareEnableHint")}</span>
          {link ? <CopyShareLink path={link} /> : null}
        </p>
        <p className="text-xs text-muted">
          {data.share.hasPassphrase ? t("handover.sharePassphraseSet") : t("handover.shareNoPassphrase")}
          {data.share.lastViewedAt ? ` · ${t("handover.shareLastViewed", { date: formatDate(data.share.lastViewedAt.slice(0, 10)) })}` : ""}
          {` · ${t("handover.shareViews", { count: data.share.viewCount })}`}
        </p>
        <p className="text-xs text-muted">{t("handover.shareNetwork")}</p>
      </div>
      {data.canEdit ? (
        <ActionForm action={saveHandoverShare} className="mt-4 grid gap-3">
          <input type="hidden" name="id" value={data.handover.id} />
          <Check name="shareEnabled" label={t("handover.shareEnabled")} defaultChecked={data.share.enabled} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("handover.sharePassphrase")} hint={t("handover.sharePassphraseKeep")}>
              <TextInput name="passphrase" type="password" autoComplete="new-password" />
            </Field>
            <Field label={t("handover.shareExpires")}>
              <TextInput name="shareExpiresAt" type="date" defaultValue={data.share.expiresAt ?? ""} />
            </Field>
          </div>
          {data.share.hasPassphrase ? <Check name="removePassphrase" label={t("handover.shareRemovePassphrase")} /> : null}
          <Check name="regenerateToken" label={t("handover.shareRegenerate")} />
          <SubmitButton>{t("handover.shareSave")}</SubmitButton>
        </ActionForm>
      ) : null}
    </Card>
  );
}

function SnapshotCard({ data }: { data: Handover }) {
  const { t } = useI18n();
  return (
    <Card>
      <details>
        <summary className="cursor-pointer text-sm font-medium text-pine">{t("handover.snapshot")}</summary>
        <p className="mt-1 text-sm text-muted">{t("handover.snapshotLede")}</p>
        <ActionForm action={exportHandoverSnapshot} className="mt-3 grid gap-3">
          <input type="hidden" name="id" value={data.handover.id} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("handover.passphrase")}><TextInput name="passphrase" type="password" minLength={12} autoComplete="new-password" required /></Field>
            <Field label={t("handover.passphraseConfirm")}><TextInput name="passphraseConfirm" type="password" minLength={12} autoComplete="new-password" required /></Field>
          </div>
          <SubmitButton tone="quiet">{t("handover.snapshotAction")}</SubmitButton>
        </ActionForm>
        {data.handover.packageReady ? (
          <div className="mt-3 flex flex-wrap gap-2">
            <Link className={buttonClass("quiet")} href={`/handovers/${data.handover.id}/package`}>{t("handover.downloadPackage")}</Link>
            <Link className={buttonClass("quiet")} href={`/handovers/${data.handover.id}/dossier`}>{t("handover.downloadDossier")}</Link>
          </div>
        ) : null}
      </details>
    </Card>
  );
}

function HistoryCard({ data }: { data: Handover }) {
  const { t, label } = useI18n();
  return (
    <Card>
      <details>
        <summary className="cursor-pointer text-sm font-medium text-pine">{t("handover.history")}</summary>
        {data.events.length === 0 ? <p className="mt-2 text-sm text-muted">{t("handover.noHistory")}</p> : (
          <ol className="mt-3 grid gap-2">
            {data.events.map((event) => (
              <li key={event.id} className="flex flex-wrap items-baseline justify-between gap-2 border-t border-line pt-2 text-sm first:border-0 first:pt-0">
                <span>
                  <span className="font-medium">{label(event.type)}</span>
                  {event.fromStatus && event.toStatus && event.fromStatus !== event.toStatus ? (
                    <span className="text-muted"> · {label(event.fromStatus)} → {label(event.toStatus)}</span>
                  ) : null}
                </span>
                <time className="font-mono text-xs text-muted" dateTime={event.at}>{event.at.replace("T", " ").slice(0, 19)}</time>
              </li>
            ))}
          </ol>
        )}
      </details>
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
            lede={[data.customer?.name ?? t("handover.noCustomer"), formatDate(data.handover.updatedAt.slice(0, 10))].filter(Boolean).join(" · ")}
            action={<Pill tone={data.handover.status}>{label(data.handover.status)}</Pill>}
          />
          <div className="grid gap-4">
            <Stats data={data} />
            <MetadataCard data={data} />
            <StatusCard data={data} />
            <ScopeCard data={data} />
            <UpdatesCard data={data} />
            <AccessCard data={data} />
            <SnapshotCard data={data} />
            <HistoryCard data={data} />
            <Card>
              <ActionForm action={deleteHandover} compact confirm={t("handover.removeConfirm")}>
                <input type="hidden" name="id" value={data.handover.id} />
                <SubmitButton tone="danger">{t("handover.remove")}</SubmitButton>
              </ActionForm>
            </Card>
          </div>
        </>
      )}
    </ViewGate>
  );
}
