"use client";

import Link from "next/link";
import { saveHandover } from "@/server/actions";
import type { handoversView } from "@/server/views";
import { formatDate } from "@/domain/calendar";
import { queryKeys, viewPath } from "@/client/query-keys";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { AddSheet } from "@/components/add-sheet";
import { useI18n } from "@/components/locale-provider";
import { useView, ViewGate } from "@/components/use-view";
import { Card, Empty, Field, LinkButton, PageHeader, Pill, SelectInput, TextArea, TextInput, textLinkClass } from "@/components/ui";

type Handovers = ReturnType<typeof handoversView>;

function NewHandoverFields({ projects, today }: { projects: Handovers["projects"]; today: string }) {
  const { t } = useI18n();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label={t("common.title")}>
        <TextInput name="title" required placeholder="Website Relaunch" />
      </Field>
      <Field label={t("handovers.project")}>
        <SelectInput name="projectId" defaultValue="">
          <option value="">{t("handovers.noProject")}</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>{project.name}</option>
          ))}
        </SelectInput>
      </Field>
      <Field label={t("handovers.recipient")}>
        <TextInput name="recipient" autoComplete="off" />
      </Field>
      <Field label={t("handovers.recipientEmail")}>
        <TextInput name="recipientEmail" type="email" autoComplete="off" />
      </Field>
      <Field label={t("handovers.expires")} hint={t("handovers.expiresHint")}>
        <TextInput name="expiresOn" type="date" min={today} />
      </Field>
      <div />
      <div className="sm:col-span-2">
        <Field label={t("handovers.note")}>
          <TextArea name="note" compact />
        </Field>
      </div>
    </div>
  );
}

export function HandoversScreen() {
  const query = useView<Handovers>(queryKeys.handovers, viewPath.handovers);
  const { t, label } = useI18n();
  return (
    <ViewGate query={query}>
      {(data) => (
        <>
          <PageHeader
            title={t("handovers.title")}
            lede={t("handovers.lede")}
            action={
              <div className="flex flex-wrap items-center gap-2">
                <LinkButton href="/handovers/import" tone="quiet">{t("handovers.import")}</LinkButton>
                <AddSheet label={t("handovers.new")} title={t("handovers.new")}>
                  <ActionForm action={saveHandover} resetOnSuccess>
                    <NewHandoverFields projects={data.projects} today={data.today} />
                    <SubmitButton>{t("handovers.create")}</SubmitButton>
                  </ActionForm>
                </AddSheet>
              </div>
            }
          />
          {data.handovers.length === 0 ? (
            <Empty>{t("handovers.empty")}</Empty>
          ) : (
            <div className="grid gap-2">
              {data.handovers.map((handover) => (
                <Card key={handover.id} id={`handover-${handover.id}`} className="scroll-mt-6">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Link className={`${textLinkClass} font-medium`} href={`/handovers/${handover.id}`}>
                        {handover.title}
                      </Link>
                      <p className="text-xs text-muted">
                        {handover.projectName ?? t("handover.noProject")}
                        {handover.recipient ? ` · ${handover.recipient}` : ""}
                        {handover.expiresOn ? ` · ${t("handover.expires")} ${formatDate(handover.expiresOn)}` : ""}
                      </p>
                      <p className="mt-1 text-xs text-muted">
                        {t("handover.taskCount", { count: handover.counts.tasks })}
                        {` · ${t("handover.invoiceCount", { count: handover.counts.invoices })}`}
                        {` · ${t("handover.documentCount", { count: handover.counts.documents })}`}
                        {` · ${t("handover.credentialCount", { count: handover.counts.credentials })}`}
                        {` · ${t("handover.noteCount", { count: handover.counts.notes })}`}
                      </p>
                      {handover.origin === "invoice" ? (
                        <p className="mt-1 text-xs text-muted">{t("handovers.fromInvoice")}</p>
                      ) : null}
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <Pill tone={handover.status}>{label(handover.status)}</Pill>
                      <span className="text-xs text-muted">
                        {handover.packageReady ? t("handovers.packageReady") : t("handovers.notSealed")}
                      </span>
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </>
      )}
    </ViewGate>
  );
}
