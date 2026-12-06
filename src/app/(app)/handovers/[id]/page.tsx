import { notFound } from "next/navigation";
import { queryKeys } from "@/client/query-keys";
import { HandoverScreen } from "@/components/screens/handover-screen";
import { t } from "@/i18n";
import { Hydrate } from "@/server/hydrate";
import { getLocale } from "@/server/locale";
import { handoverView } from "@/server/views";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const numeric = Number(id);
  const data = Number.isInteger(numeric) ? handoverView(numeric) : null;
  if (data) return { title: data.handover.title };
  return { title: t(await getLocale(), "meta.handovers") };
}

export default async function HandoverPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const numeric = Number(id);
  if (!Number.isInteger(numeric) || numeric < 1) notFound();
  const data = handoverView(numeric);
  if (!data) notFound();
  return (
    <Hydrate queryKey={queryKeys.handover(numeric)} data={data}>
      <HandoverScreen id={numeric} />
    </Hydrate>
  );
}
