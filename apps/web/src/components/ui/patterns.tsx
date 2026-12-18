import { useHref } from "@/lib/route-path";
import { type ReactNode } from "react";
import { AvatarImage } from "../profile-avatar";
import Link from "next/link";
import { AlertCircle, ChevronRight, Inbox } from "lucide-react";
import { Button } from "./button";

export function Avatar({
  name,
  size = "default",
  userId,
  workspaceId,
  own,
}: {
  name: string;
  size?: "default" | "small";
  userId?: string;
  workspaceId?: string;
  own?: boolean;
}) {
  const initials = name
    .trim()
    .split(/\s+/)
    .map((word) => word[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
  return (
    <span
      className={`ui-avatar ${size === "small" ? "ui-avatar-small" : ""}`}
      title={name}
      role="img"
      aria-label={name}
    >
      {initials || "?"}
      {userId && (
        <AvatarImage userId={userId} workspaceId={workspaceId} own={own} />
      )}
    </span>
  );
}

export function AvatarGroup({
  names,
  users,
  workspaceId,
}: {
  names: string[];
  users?: { id: string; name: string }[];
  workspaceId?: string;
}) {
  const toHref = useHref();
  return (
    <div className="ui-avatar-group">
      {names.slice(0, 4).map((name, index) => {
        const avatar = (
          <Avatar
            key={name + index}
            name={name}
            size="small"
            userId={users?.[index]?.id}
            workspaceId={workspaceId}
          />
        );
        return users?.[index] && workspaceId ? (
          <Link
            key={users[index].id}
            href={toHref(
              `/workspaces/${workspaceId}/members/${users[index].id}`,
            )}
            aria-label={name}
          >
            {avatar}
          </Link>
        ) : (
          avatar
        );
      })}
      {names.length > 4 && (
        <span className="ui-avatar ui-avatar-small">+{names.length - 4}</span>
      )}
    </div>
  );
}

export function Breadcrumbs({
  items,
}: {
  items: { label: string; href?: string }[];
}) {
  return (
    <nav className="ui-breadcrumbs" aria-label="Breadcrumbs">
      <ol>
        {items.map((item, index) => (
          <li key={index}>
            {index > 0 && <ChevronRight size={12} aria-hidden />}
            {item.href ? (
              <Link href={item.href}>{item.label}</Link>
            ) : (
              <span aria-current="page">{item.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="ui-page-header">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="ui-page-actions">{actions}</div>}
    </header>
  );
}

export function StatusBadge({
  status,
  children,
}: {
  status: string;
  children: ReactNode;
}) {
  return (
    <span className="ui-status" data-status={status}>
      {children}
    </span>
  );
}

export function PriorityIndicator({
  priority,
  label,
}: {
  priority: string;
  label: string;
}) {
  return (
    <span className="ui-priority" data-priority={priority}>
      <span aria-hidden>
        {priority === "URGENT" || priority === "HIGH"
          ? "↑"
          : priority === "LOW"
            ? "↓"
            : "="}
      </span>
      {label}
    </span>
  );
}

export function EmptyState({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="ui-empty">
      <Inbox size={28} aria-hidden />
      <h2>{title}</h2>
      {description && <p>{description}</p>}
      {actions}
    </div>
  );
}

export function ErrorState({
  title,
  retry,
  retryLabel,
}: {
  title: string;
  retry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div className="ui-error" role="alert">
      <AlertCircle size={18} aria-hidden />
      <span>{title}</span>
      {retry && (
        <Button variant="outline" onClick={retry}>
          {retryLabel}
        </Button>
      )}
    </div>
  );
}

export function Skeleton({ label }: { label: string }) {
  return (
    <div className="ui-skeleton" role="status" aria-label={label}>
      <span className="sr-only">{label}</span>
      <i />
      <i />
      <i />
    </div>
  );
}
