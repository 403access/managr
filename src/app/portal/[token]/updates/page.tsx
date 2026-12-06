import { notFound, redirect } from "next/navigation";
import { PortalShell, UpdateList } from "@/components/portal";
import { portalAccess } from "@/server/portal";
import { portalView } from "@/server/views";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const data = portalView(token);
  return { title: data ? `Updates · ${data.handover.title}` : "Updates · managr" };
}

export default async function PortalUpdatesPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const access = await portalAccess(token);
  if (access.kind === "missing") notFound();
  if (access.kind === "locked") redirect(`/portal/${token}`);
  const data = portalView(token);
  if (!data) notFound();
  return (
    <PortalShell data={data} active="updates">
      <div className="grid gap-6">
        <section>
          <p className="text-xs font-medium tracking-wide text-muted uppercase">Zusammenarbeit</p>
          <h1 className="mt-1 text-3xl leading-tight md:text-4xl">Updates</h1>
          <p className="mt-1 text-sm text-muted">Der aktuelle Stand der Zusammenarbeit, chronologisch.</p>
        </section>
        <UpdateList updates={data.updates} />
      </div>
    </PortalShell>
  );
}
