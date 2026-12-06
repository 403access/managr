"use client";

import { useEffect, useState, useTransition } from "react";
import { deleteVaultEntry, revealVaultSecret, saveVaultEntry } from "@/server/actions";
import type { vaultView } from "@/server/views";
import { formatDate } from "@/domain/calendar";
import { queryKeys, viewPath } from "@/client/query-keys";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { AddSheet } from "@/components/add-sheet";
import { useI18n } from "@/components/locale-provider";
import { useView, ViewGate } from "@/components/use-view";
import { buttonClass, Card, Empty, Field, PageHeader, SelectInput, TextArea, TextInput, textLinkClass } from "@/components/ui";

type Vault = ReturnType<typeof vaultView>;
type Entry = Vault["entries"][number];

function CredentialFields({ entry, projects }: { entry?: Entry; projects: Vault["projects"] }) {
  const { t } = useI18n();
  return (
    <>
      {entry ? <input type="hidden" name="id" value={entry.id} /> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("vault.label")}>
          <TextInput name="label" defaultValue={entry?.label} required />
        </Field>
        <Field label={t("vault.project")} hint={t("vault.projectHint")}>
          <SelectInput name="projectId" defaultValue={entry?.projectId ?? ""}>
            <option value="">{t("vault.noProject")}</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>{project.name}</option>
            ))}
          </SelectInput>
        </Field>
        <Field label={t("vault.username")}>
          <TextInput name="username" defaultValue={entry?.username} autoComplete="off" />
        </Field>
        <Field label={t("vault.url")}>
          <TextInput name="url" type="url" defaultValue={entry?.url} placeholder="https://" />
        </Field>
      </div>
      <Field label={t("vault.secret")} hint={entry ? t("vault.secretKeep") : undefined}>
        <TextInput
          name="secret"
          type="password"
          autoComplete="new-password"
          required={!entry}
          placeholder={entry?.secretHint ?? ""}
        />
      </Field>
      <Field label={t("common.notes")}>
        <TextArea name="notes" defaultValue={entry?.notes} compact />
      </Field>
    </>
  );
}

function RevealSecret({ entry }: { entry: Entry }) {
  const { t } = useI18n();
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (secret === null) return;
    const timer = window.setTimeout(() => setSecret(null), 30_000);
    return () => window.clearTimeout(timer);
  }, [secret]);

  function toggle() {
    if (secret !== null) {
      setSecret(null);
      return;
    }
    startTransition(async () => {
      try {
        setError("");
        setSecret(await revealVaultSecret(entry.id));
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "The secret could not be read.");
      }
    });
  }

  async function copy() {
    if (secret === null) return;
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      setError("The clipboard is not available.");
    }
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <code className="rounded-lg bg-ink/5 px-2 py-1 font-mono text-xs break-all">{secret ?? entry.secretHint}</code>
      <button type="button" className={buttonClass("quiet")} onClick={toggle} disabled={pending}>
        {pending ? t("common.loading") : secret ? t("vault.hide") : t("vault.reveal")}
      </button>
      {secret !== null ? (
        <button type="button" className={buttonClass("quiet")} onClick={copy}>
          {copied ? t("vault.copied") : t("vault.copy")}
        </button>
      ) : null}
      {error ? <span className="text-sm text-clay">{error}</span> : null}
    </div>
  );
}

function EntryCard({ entry, projects }: { entry: Entry; projects: Vault["projects"] }) {
  const { t } = useI18n();
  return (
    <Card className="scroll-mt-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium">{entry.label}</p>
          <p className="text-xs text-muted">
            {entry.username || t("vault.username")}
            {entry.projectName ? ` · ${entry.projectName}` : ""}
            {` · ${formatDate(entry.updatedAt.slice(0, 10))}`}
          </p>
          {entry.url ? <a className={`${textLinkClass} text-xs`} href={entry.url} target="_blank" rel="noreferrer">{entry.url}</a> : null}
          {entry.notes ? <p className="mt-1 text-xs text-muted">{entry.notes}</p> : null}
        </div>
        <ActionForm action={deleteVaultEntry} compact confirm={t("vault.removeConfirm")}>
          <input type="hidden" name="id" value={entry.id} />
          <SubmitButton tone="danger">{t("common.remove")}</SubmitButton>
        </ActionForm>
      </div>
      <RevealSecret entry={entry} />
      <details className="mt-3">
        <summary className="cursor-pointer text-sm font-medium text-pine">{t("vault.edit")}</summary>
        <div className="mt-3">
          <ActionForm action={saveVaultEntry}>
            <CredentialFields entry={entry} projects={projects} />
            <SubmitButton>{t("vault.save")}</SubmitButton>
          </ActionForm>
        </div>
      </details>
    </Card>
  );
}

export function VaultScreen() {
  const query = useView<Vault>(queryKeys.vault, viewPath.vault);
  const { t } = useI18n();
  return (
    <ViewGate query={query}>
      {(data) => {
        const groups = new Map<string, { name: string; entries: Entry[] }>();
        for (const entry of data.entries) {
          const key = entry.projectId === null ? "none" : String(entry.projectId);
          const name = entry.projectName ?? t("vault.noProject");
          const group = groups.get(key) ?? { name, entries: [] };
          group.entries.push(entry);
          groups.set(key, group);
        }
        return (
          <>
            <PageHeader
              title={t("vault.title")}
              lede={t("vault.lede")}
              action={
                <AddSheet label={t("vault.add")} title={t("vault.add")}>
                  <ActionForm action={saveVaultEntry} resetOnSuccess>
                    <CredentialFields projects={data.projects} />
                    <SubmitButton>{t("vault.save")}</SubmitButton>
                  </ActionForm>
                </AddSheet>
              }
            />
            {data.entries.length === 0 ? <Empty>{t("vault.empty")}</Empty> : null}
            <div className="grid gap-6">
              {[...groups.entries()].map(([key, group]) => (
                <section key={key} className="scroll-mt-6">
                  <h2 className="mb-2 text-lg">{group.name}</h2>
                  <div className="grid gap-2">
                    {group.entries.map((entry) => <EntryCard key={entry.id} entry={entry} projects={data.projects} />)}
                  </div>
                </section>
              ))}
            </div>
          </>
        );
      }}
    </ViewGate>
  );
}
