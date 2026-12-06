import { notFound, redirect } from "next/navigation";
import { DocumentList, PortalShell } from "@/components/portal";
import { portalAccess } from "@/server/portal";
import { portalView } from "@/server/views";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const data = portalView(token);
  return { title: data ? `Dokumente · ${data.handover.title}` : "Dokumente · managr" };
}

export default async function PortalDocumentsPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const access = await portalAccess(token);
  if (access.kind === "missing") notFound();
  if (access.kind === "locked") redirect(`/portal/${token}`);
  const data = portalView(token);
  if (!data) notFound();
  return (
    <PortalShell data={data} active="documents">
      <div className="grid gap-6">
        <section>
          <p className="text-xs font-medium tracking-wide text-muted uppercase">Gesamtübergabe</p>
          <h1 className="mt-1 text-3xl leading-tight md:text-4xl">Dokumente</h1>
          <p className="mt-1 text-sm text-muted">Dokumente, die zur gesamten Zusammenarbeit gehören und keinem einzelnen Projekt zugeordnet sind.</p>
        </section>
        <DocumentList documents={data.overallDocuments} token={token} empty="Noch keine Dokumente für die Gesamtübergabe." />
      </div>
    </PortalShell>
  );
}
