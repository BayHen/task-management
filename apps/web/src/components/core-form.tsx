"use client";
import {
  ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  type ComponentPropsWithoutRef,
} from "react";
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
    const node = dialog.current;
    const opener = document.activeElement;
    node?.showModal();
    return () => {
      if (node?.open) node.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className={drawer ? "core-dialog task-detail-drawer" : "core-dialog"}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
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
function GrowingTextarea(props: ComponentPropsWithoutRef<"textarea">) {
  const ref = useRef<HTMLTextAreaElement>(null);
  function resize(node: HTMLTextAreaElement) {
    node.style.height = "auto";
    node.style.height = `${node.scrollHeight + node.offsetHeight - node.clientHeight}px`;
  }
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    resize(node);
    let width = node.clientWidth;
    const observer = new ResizeObserver(() => {
      if (node.clientWidth !== width) {
        width = node.clientWidth;
        resize(node);
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [props.value, props.defaultValue]);
  return (
    <textarea
      {...props}
      ref={ref}
      className="growing-textarea"
      onInput={(event) => resize(event.currentTarget)}
    />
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
          <GrowingTextarea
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
