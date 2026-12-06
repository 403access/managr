"use client";

import { importHandover } from "@/server/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { useI18n } from "@/components/locale-provider";
import { Card, Field, LinkButton, PageHeader, TextInput } from "@/components/ui";

export function HandoverImportScreen() {
  const { t } = useI18n();
  return (
    <>
      <PageHeader
        title={t("handovers.importTitle")}
        lede={t("handovers.importHint")}
        action={<LinkButton href="/handovers" tone="quiet">{t("handover.back")}</LinkButton>}
      />
      <Card className="max-w-2xl">
        <ActionForm action={importHandover} className="grid gap-4">
          <input type="hidden" name="openAfterImport" value="1" />
          <Field label={t("handovers.packageFile")}>
            <input name="package" type="file" accept=".managr-handover,.html,.json,application/json,text/html" required className="min-h-11 w-full text-sm" />
          </Field>
          <Field label={t("handovers.passphrase")}>
            <TextInput name="passphrase" type="password" autoComplete="off" required />
          </Field>
          <p className="text-xs leading-relaxed text-muted">{t("handovers.importWarning")}</p>
          <SubmitButton>{t("handovers.importAction")}</SubmitButton>
        </ActionForm>
      </Card>
    </>
  );
}
