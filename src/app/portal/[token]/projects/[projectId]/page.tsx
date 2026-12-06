import { notFound, redirect } from "next/navigation";
import { formatDate } from "@/domain/calendar";
import { label } from "@/i18n";
import { DocumentList, PortalShell, TaskList, UpdateList } from "@/components/portal";
import { Pill } from "@/components/ui";
import { portalAccess } from "@/server/portal";
import { portalView } from "@/server/views";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function generateMetadata({ params }: { params: Promise<{ token: string; projectId: string }> }) {
  const { token, projectId } = await params;
  const data = portalView(token);
  const project = data?.projects.find((row) => row.id === Number(projectId));
  return { title: project ? `${project.name} · managr` : "Projekt · managr" };
}

export default async function PortalProjectPage({ params }: { params: Promise<{ token: string; projectId: string }> }) {
  const { token, projectId } = await params;
  const access = await portalAccess(token);
  if (access.kind === "missing") notFound();
  if (access.kind === "locked") redirect(`/portal/${token}`);
  const data = portalView(token);
  const project = data?.projects.find((row) => row.id === Number(projectId));
  if (!data || !project) notFound();
  return (
    <PortalShell data={data} active={`project:${project.id}`}>
      <div className="grid gap-6">
        <section>
          <p className="text-xs font-medium tracking-wide text-muted uppercase">Projekt</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <h1 className="text-3xl leading-tight md:text-4xl">{project.name}</h1>
            <Pill tone={project.status}>{label("de", project.status)}</Pill>
          </div>
          <p className="mt-1 text-sm text-muted">
            {project.customerName ?? "Ohne Kunde"} · {formatDate(project.startedOn)}
            {project.endedOn ? ` – ${formatDate(project.endedOn)}` : ""}
          </p>
          {project.notes ? <p className="mt-3 max-w-3xl text-sm leading-relaxed text-muted">{project.notes}</p> : null}
          <div className="mt-4 h-2 max-w-xl overflow-hidden rounded-full bg-ink/10" aria-hidden="true">
            <div className="h-full rounded-full bg-pine" style={{ width: `${project.progress}%` }} />
          </div>
          <p className="mt-2 text-xs text-muted">{project.progress}% erledigt · {project.openTasks} offen · {project.documents.length} Dokumente</p>
        </section>
        <section>
          <h2 className="mb-3 text-xl">Aufgaben</h2>
          <TaskList tasks={project.tasks} />
        </section>
        <section>
          <h2 className="mb-3 text-xl">Dokumente</h2>
          <DocumentList documents={project.documents} token={token} empty="Noch keine Dokumente für dieses Projekt." />
        </section>
        <section>
          <h2 className="mb-3 text-xl">Updates</h2>
          <UpdateList updates={project.updates} />
        </section>
      </div>
    </PortalShell>
  );
}
