import Link from "next/link";
import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";
import { formatEuro } from "@/domain/money";

export type ButtonTone = "primary" | "quiet" | "danger";

export function buttonClass(tone: ButtonTone = "primary"): string {
  const tones: Record<ButtonTone, string> = {
    primary: "bg-pine text-paper hover:bg-pine-deep",
    quiet: "border border-line bg-card text-ink hover:border-ink",
    danger: "border border-clay bg-card text-clay hover:bg-clay/10",
  };
  return `inline-flex min-h-11 items-center justify-center rounded-full px-4 text-sm font-medium transition disabled:opacity-60 ${tones[tone]}`;
}

const inputBase = "w-full rounded-xl border border-line bg-white px-3 text-base text-ink";
export const inputClass = `min-h-11 ${inputBase}`;
export const textLinkClass = "inline-flex min-h-11 items-center text-sm font-medium text-pine";

export function LinkButton({ href, children, tone = "primary" }: { href: string; children: ReactNode; tone?: ButtonTone }) {
  return (
    <Link href={href} className={buttonClass(tone)}>
      {children}
    </Link>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="grid gap-1 text-sm">
      <span className="font-medium">{label}</span>
      {children}
      {hint ? <span className="text-xs leading-relaxed text-muted">{hint}</span> : null}
    </label>
  );
}

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={inputClass} />;
}

export function SelectInput(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`${inputClass} select-input`} />;
}

export function TextArea({ compact = false, className = "", ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & { compact?: boolean }) {
  return (
    <textarea
      {...props}
      className={`${compact ? `${inputBase} min-h-16 py-2` : `${inputBase} min-h-28 py-3`} ${className}`}
    />
  );
}

export function Check({ name, label, defaultChecked, hint, value }: { name: string; label: string; defaultChecked?: boolean; hint?: string; value?: string | number }) {
  return (
    <label className="flex min-h-11 items-start gap-3 py-2 text-sm">
      <input type="checkbox" name={name} value={value} defaultChecked={defaultChecked} className="mt-0.5 size-5 accent-pine" />
      <span>
        <span className="font-medium">{label}</span>
        {hint ? <span className="mt-1 block text-xs leading-relaxed text-muted">{hint}</span> : null}
      </span>
    </label>
  );
}

export function Card({ children, className = "", id }: { children: ReactNode; className?: string; id?: string }) {
  return <div id={id} className={`rounded-2xl border border-line bg-card p-4 ${className}`}>{children}</div>;
}

export function PageHeader({ title, lede, action, info }: { title: string; lede?: string; action?: ReactNode; info?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div className="max-w-2xl">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-3xl leading-tight text-ink md:text-4xl">{title}</h1>
          {info}
        </div>
        {lede ? <p className="mt-2 text-sm leading-relaxed text-muted">{lede}</p> : null}
      </div>
      {action}
    </div>
  );
}

export function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card>
      <p className="text-xs font-medium tracking-wide text-muted uppercase">{label}</p>
      <p className="mt-2 font-mono text-lg tabular-nums md:text-xl">{value}</p>
      {hint ? <p className="mt-1 text-xs leading-relaxed text-muted">{hint}</p> : null}
    </Card>
  );
}

const pillTones: Record<string, string> = {
  open: "bg-pine/10 text-pine",
  issued: "bg-pine/10 text-pine",
  overdue: "bg-clay/15 text-clay",
  paid: "bg-moss/15 text-moss",
  done: "bg-moss/15 text-moss",
  planned: "bg-ink/10 text-muted",
  achieved: "bg-moss/15 text-moss",
  missed: "bg-clay/15 text-clay",
  active: "bg-pine/10 text-pine",
  paused: "bg-amber/15 text-amber",
  completed: "bg-moss/15 text-moss",
  draft: "bg-amber/15 text-amber",
  sealed: "bg-pine/10 text-pine",
  delivered: "bg-amber/15 text-amber",
  revoked: "bg-clay/15 text-clay",
  calculated: "bg-amber/15 text-amber",
  checked: "bg-pine/10 text-pine",
  ready: "bg-moss/15 text-moss",
  submitted_manually: "bg-pine/10 text-pine",
  accepted: "bg-moss/15 text-moss",
  failed: "bg-clay/15 text-clay",
  corrected: "bg-ink/10 text-muted",
  archived: "bg-ink/10 text-muted",
  block: "bg-clay/15 text-clay",
  warn: "bg-amber/15 text-amber",
  info: "bg-ink/10 text-muted",
  partial: "bg-amber/15 text-amber",
  doing: "bg-amber/15 text-amber",
  void: "bg-ink/10 text-muted",
  pending: "bg-amber/15 text-amber",
  declined: "bg-clay/15 text-clay",
  reversed: "bg-ink/10 text-muted",
  closed: "bg-ink/10 text-muted",
  main: "bg-pine/10 text-pine",
  external: "bg-amber/15 text-amber",
  skipped: "bg-ink/10 text-muted",
  approved: "bg-moss/15 text-moss",
  requested: "bg-amber/15 text-amber",
  rejected: "bg-ink/10 text-muted",
  watch: "bg-amber/15 text-amber",
  stop: "bg-clay/15 text-clay",
  regular: "bg-pine/10 text-pine",
  midijob: "bg-amber/15 text-amber",
  minijob: "bg-ink/10 text-ink",
  exempt: "bg-ink/10 text-muted",
};

export function Pill({ tone, children }: { tone: string; children: ReactNode }) {
  return <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium ${pillTones[tone] ?? pillTones.open}`}>{children}</span>;
}

export function Money({ cents }: { cents: number }) {
  return <span className={`font-mono tabular-nums ${cents < 0 ? "text-clay" : ""}`}>{formatEuro(cents)}</span>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-2xl border border-dashed border-line px-4 py-8 text-center text-sm text-muted">{children}</p>;
}

export function Disclaimer({ children }: { children?: ReactNode }) {
  return (
    <p className="text-xs leading-relaxed text-muted">
      {children ?? "Planning figures only. This is not a tax assessment, a payroll calculation, or a filing."}
    </p>
  );
}
