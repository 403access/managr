import { notFound } from "next/navigation";
import { formatDate } from "@/domain/calendar";
import { DocumentList, InvoiceList, PortalShell, PortalStats, PortalUnlock, ProjectCard, UpdateList } from "@/components/portal";
import { portalAccess } from "@/server/portal";
import { touchHandoverShare } from "@/server/queries";
import { portalView } from "@/server/views";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const data = portalView(token);
  return { title: data ? `${data.handover.title} · managr` : "Kundenzugang · managr" };
}

export default async function PortalDashboard({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { token } = await params;
  const { error } = await searchParams;
  const access = await portalAccess(token);
  if (access.kind === "missing") notFound();
  if (access.kind === "locked") return <PortalUnlock token={token} error={Boolean(error)} />;
  const data = portalView(token);
  if (!data) notFound();
  touchHandoverShare(data.handover.id);
  return (
    <PortalShell data={data} active="dashboard">
      <div className="grid gap-6">
        <section>
          <p className="text-xs font-medium tracking-wide text-muted uppercase">Kundenzugang</p>
          <h1 className="mt-1 text-3xl leading-tight md:text-4xl">{data.handover.title}</h1>
          <p className="mt-1 text-sm text-muted">
            {data.customer?.name ?? data.company.legalName} · Stand {formatDate(data.handover.updatedAt.slice(0, 10))}
          </p>
          {data.handover.note ? <p className="mt-3 max-w-3xl text-sm leading-relaxed text-muted">{data.handover.note}</p> : null}
        </section>
        <PortalStats data={data} />
        <section>
          <h2 className="mb-3 text-xl">Projekte</h2>
          {data.projects.length === 0 ? <p className="text-sm text-muted">Noch kein Projekt freigegeben.</p> : (
            <div className="grid gap-3 xl:grid-cols-2">
              {data.projects.map((project) => <ProjectCard key={project.id} project={project} token={token} />)}
            </div>
          )}
        </section>
        <section>
          <h2 className="mb-3 text-xl">Letzte Updates</h2>
          <UpdateList updates={data.updates.slice(0, 5)} />
        </section>
        <section>
          <h2 className="mb-3 text-xl">Dokumente der Gesamtübergabe</h2>
          <DocumentList documents={data.overallDocuments} token={token} empty="Noch keine Dokumente für die Gesamtübergabe." />
        </section>
        <section>
          <h2 className="mb-3 text-xl">Rechnungen</h2>
          <InvoiceList invoices={data.invoices} />
        </section>
      </div>
    </PortalShell>
  );
}
