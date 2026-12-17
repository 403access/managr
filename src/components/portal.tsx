import Link from "next/link";
import { formatDate } from "@/domain/calendar";
import { formatEuro } from "@/domain/money";
import { label } from "@/i18n";
import type { portalView } from "@/server/views";
import { lockPortal, unlockPortal } from "@/server/portal-actions";
import { buttonClass, Card, inputClass, Pill } from "@/components/ui";
import { withBasePath } from "@/lib/base-path";

export type Portal = NonNullable<ReturnType<typeof portalView>>;

function PortalNav({ href, active, label: text, count }: { href: string; active: boolean; label: string; count?: string }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`flex min-h-11 items-center justify-between gap-2 rounded-xl px-3 text-sm ${active ? "bg-pine text-paper" : "text-ink hover:bg-paper"}`}
    >
      <span className="min-w-0 truncate">{text}</span>
      {count ? <span className="text-xs opacity-75">{count}</span> : null}
    </Link>
  );
}

export function PortalUnlock({ token, error }: { token: string; error?: boolean }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-lg items-center px-4 py-10">
      <form action={unlockPortal} className="w-full rounded-2xl border border-line bg-card p-6 shadow-sm">
        <p className="font-display text-2xl text-pine">managr</p>
        <p className="mt-5 text-xs font-medium tracking-wide text-muted uppercase">Kundenzugang</p>
        <h1 className="mt-1 text-2xl leading-tight">Zusammenarbeit öffnen</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          Dieser Link ist geschützt. Gib die Passphrase ein, die du separat erhalten hast. Sie verlässt dieses Gerät nicht.
        </p>
        <input type="hidden" name="token" value={token} />
        <label className="mt-4 grid gap-1 text-sm font-medium">
          Passphrase
          <input name="passphrase" type="password" required autoFocus autoComplete="off" className={inputClass} />
        </label>
        {error ? <p className="mt-2 text-sm text-clay" role="alert">Die Passphrase ist nicht korrekt.</p> : null}
        <button type="submit" className={`${buttonClass()} mt-4 w-full`}>Öffnen</button>
      </form>
    </main>
  );
}

export function PortalShell({ data, active, children }: { data: Portal; active: string; children: React.ReactNode }) {
  const token = data.share.token;
  return (
    <div className="min-h-dvh bg-paper">
      <div className="mx-auto flex w-full max-w-7xl flex-col lg:flex-row">
        <aside className="border-b border-line bg-card lg:sticky lg:top-0 lg:h-dvh lg:w-72 lg:shrink-0 lg:border-r lg:border-b-0">
          <div className="p-5">
            <p className="font-display text-2xl text-pine">managr</p>
            <p className="mt-4 text-xs font-medium tracking-wide text-muted uppercase">Zusammenarbeit</p>
            <h1 className="mt-1 text-xl leading-tight">{data.handover.title}</h1>
            <p className="mt-1 text-sm text-muted">{data.customer?.name ?? data.company.legalName}</p>
            <p className="mt-2 text-xs text-muted">Stand {formatDate(data.handover.updatedAt.slice(0, 10))}</p>
            <Pill tone={data.handover.status}>{label("de", data.handover.status)}</Pill>
          </div>
          <nav className="grid gap-1 px-3 pb-4" aria-label="Bereiche">
            <PortalNav href={`/portal/${token}`} active={active === "dashboard"} label="Dashboard" />
            <p className="px-3 pt-4 pb-1 text-xs font-medium tracking-wide text-muted uppercase">Projekte</p>
            {data.projects.map((project) => (
              <PortalNav
                key={project.id}
                href={`/portal/${token}/projects/${project.id}`}
                active={active === `project:${project.id}`}
                label={project.name}
                count={project.openTasks > 0 ? String(project.openTasks) : undefined}
              />
            ))}
            {data.projects.length === 0 ? <p className="px-3 text-xs text-muted">Keine Projekte</p> : null}
            <p className="px-3 pt-4 pb-1 text-xs font-medium tracking-wide text-muted uppercase">Gesamt</p>
            <PortalNav href={`/portal/${token}/documents`} active={active === "documents"} label="Dokumente" count={String(data.overallDocuments.length)} />
            <PortalNav href={`/portal/${token}/updates`} active={active === "updates"} label="Updates" count={String(data.updates.length)} />
          </nav>
        </aside>
        <main className="min-w-0 flex-1 px-4 py-6 md:px-8 md:py-10">
          <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-medium tracking-wide text-muted uppercase">{data.company.legalName}</p>
              <p className="text-sm text-muted">{data.customer?.name ?? ""}</p>
            </div>
            <form action={lockPortal}>
              <input type="hidden" name="token" value={token} />
              <button type="submit" className={buttonClass("quiet")}>Sperren</button>
            </form>
          </header>
          {children}
        </main>
      </div>
    </div>
  );
}

export function PortalStats({ data }: { data: Portal }) {
  const stats = [
    ["Projekte", data.stats.projects],
    ["Offene Aufgaben", data.stats.openTasks],
    ["Erledigt", data.stats.doneTasks],
    ["Dokumente", data.stats.documents],
    ["Rechnungen", data.stats.invoices],
    ["Updates", data.stats.updates],
  ] as const;
  return (
    <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
      {stats.map(([name, value]) => (
        <Card key={name}>
          <p className="text-xs font-medium tracking-wide text-muted uppercase">{name}</p>
          <p className="mt-2 font-mono text-2xl tabular-nums">{value}</p>
        </Card>
      ))}
    </div>
  );
}

export function ProjectCard({ project, token }: { project: Portal["projects"][number]; token: string }) {
  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <Link className="text-lg font-medium text-pine" href={`/portal/${token}/projects/${project.id}`}>{project.name}</Link>
          <p className="text-xs text-muted">
            {project.customerName ?? "Ohne Kunde"} · {formatDate(project.startedOn)}
            {project.endedOn ? ` – ${formatDate(project.endedOn)}` : ""}
          </p>
        </div>
        <Pill tone={project.status}>{label("de", project.status)}</Pill>
      </div>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-ink/10" aria-hidden="true">
        <div className="h-full rounded-full bg-pine" style={{ width: `${project.progress}%` }} />
      </div>
      <div className="mt-2 grid grid-cols-3 gap-2 text-xs text-muted">
        <span>{project.progress}% erledigt</span>
        <span>{project.openTasks} offen</span>
        <span>{project.documents.length} Dokumente</span>
      </div>
    </Card>
  );
}

export function TaskList({ tasks }: { tasks: Portal["tasks"] }) {
  if (tasks.length === 0) return <p className="text-sm text-muted">Keine Aufgaben.</p>;
  return (
    <div className="grid gap-2">
      {tasks.map((task) => (
        <Card key={task.itemId}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-medium">{task.title}</p>
              <p className="text-xs text-muted">
                {task.deliverable ? "Lieferung · " : ""}
                {task.dueDate ? `fällig ${formatDate(task.dueDate)}` : "ohne Frist"}
                {task.projectName ? ` · ${task.projectName}` : ""}
              </p>
            </div>
            <Pill tone={task.status}>{label("de", task.status)}</Pill>
          </div>
          {task.notes ? <p className="mt-2 text-sm text-muted">{task.notes}</p> : null}
        </Card>
      ))}
    </div>
  );
}

export function DocumentList({ documents, token, empty = "Keine Dokumente." }: { documents: Portal["documents"]; token: string; empty?: string }) {
  if (documents.length === 0) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <div className="grid gap-2">
      {documents.map((document) => (
        <Card key={document.itemId}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-medium">{document.title}</p>
              <p className="text-xs text-muted">
                {label("de", document.category)} · {document.fileName} · {Math.ceil(document.sizeBytes / 1024)} KB
                {document.projectName ? ` · ${document.projectName}` : " · Gesamtübergabe"}
              </p>
              {document.notes ? <p className="mt-1 text-xs text-muted">{document.notes}</p> : null}
            </div>
            <div className="flex flex-wrap gap-2">
              <a className={buttonClass("quiet")} href={withBasePath(`/portal/${token}/documents/${document.id}`)} target="_blank" rel="noreferrer">Öffnen</a>
              <a className={buttonClass("quiet")} href={withBasePath(`/portal/${token}/documents/${document.id}?download=1`)}>Herunterladen</a>
            </div>
          </div>
        </Card>
      ))}
    </div>
  );
}

export function UpdateList({ updates }: { updates: Portal["updates"] }) {
  if (updates.length === 0) return <p className="text-sm text-muted">Noch kein Update.</p>;
  return (
    <div className="grid gap-2">
      {updates.map((update) => (
        <Card key={update.id}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="font-medium">{update.title}</p>
            <p className="text-xs text-muted">{formatDate(update.at.slice(0, 10))}{update.projectName ? ` · ${update.projectName}` : ""}</p>
          </div>
          {update.body ? <p className="mt-2 text-sm whitespace-pre-wrap text-muted">{update.body}</p> : null}
        </Card>
      ))}
    </div>
  );
}

export function InvoiceList({ invoices }: { invoices: Portal["invoices"] }) {
  if (invoices.length === 0) return <p className="text-sm text-muted">Keine Rechnungen.</p>;
  return (
    <div className="grid gap-2">
      {invoices.map((invoice) => (
        <Card key={invoice.id}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-medium">{invoice.number ?? `#${invoice.id}`}</p>
              <p className="text-xs text-muted">{invoice.customerName} · {formatDate(invoice.issueDate)} · fällig {formatDate(invoice.dueDate)}</p>
            </div>
            <div className="text-right">
              <p className="font-mono">{formatEuro(invoice.grossCents)}</p>
              <Pill tone={invoice.displayStatus}>{label("de", invoice.displayStatus)}</Pill>
            </div>
          </div>
        </Card>
      ))}
    </div>
  );
}
