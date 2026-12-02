"use client";
import { ReactNode, useEffect, useRef } from "react";
import { Button } from "./ui/button";
import { CoreText } from "@/lib/core-dictionary";
export function CoreDialog({
  title,
  t,
  onClose,
  children,
  drawer = false,
}: {
  title: string;
  t: CoreText;
  onClose: () => void;
  children: ReactNode;
  drawer?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className={drawer ? "core-dialog task-detail-drawer" : "core-dialog"}
      aria-label={title}
      onCancel={onClose}
    >
      <div className="dialog-heading">
        <h2>{title}</h2>
        <Button variant="ghost" onClick={onClose}>
          {t.close}
        </Button>
      </div>
      {children}
    </dialog>
  );
}
export function Field({
  label,
  name,
  value = "",
  type = "text",
  required = false,
  maxLength,
  readOnly = false,
  children,
}: {
  label: string;
  name: string;
  value?: string;
  type?: string;
  required?: boolean;
  maxLength?: number;
  readOnly?: boolean;
  children?: ReactNode;
}) {
  return (
    <label className="core-field">
      <span>{label}</span>
      {children ??
        (type === "textarea" ? (
          <textarea
            name={name}
            defaultValue={value}
            maxLength={maxLength}
            readOnly={readOnly}
          />
        ) : (
          <input
            name={name}
            type={type}
            defaultValue={value}
            readOnly={readOnly}
            required={required}
            maxLength={maxLength}
          />
        ))}
    </label>
  );
}
