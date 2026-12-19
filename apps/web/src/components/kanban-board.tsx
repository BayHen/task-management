"use client";
import {
  DragDropProvider,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
} from "@dnd-kit/react";
import { GripVertical, Trash2 } from "lucide-react";
import { AvatarGroup, PriorityIndicator } from "./ui/patterns";
import { ReactNode, useRef } from "react";
import { CoreText, message } from "@/lib/core-dictionary";
import {
  TaskSummary,
  WorkflowStatus,
  displayDate,
  taskTransitions,
  workflowName,
} from "@/lib/core-types";
import { deadlineState, formatDeadline } from "@/lib/task-deadline";
import { useDeadlineClock } from "@/lib/use-deadline-clock";
import { DeadlineBadge } from "./deadline-badge";

function Card({
  task,
  locked,
  t,
  locale,
  now,
  onOpen,
  onDelete,
  actions,
}: {
  task: TaskSummary;
  now: number;
  locked: boolean;
  t: CoreText;
  locale: "vi" | "en";
  onOpen: (id: string, opener: HTMLElement) => void;
  onDelete: (task: TaskSummary) => void;
  actions: ReactNode;
}) {
  const {
    ref: dragRef,
    handleRef,
    isDragging,
  } = useDraggable({
    id: task.id,
    disabled: locked || !task.canEdit,
  });
  const { ref: dropRef, isDropTarget } = useDroppable({
    id: "card:" + task.id,
    disabled: locked || isDragging,
  });
  const deadline = deadlineState(task.deadlineAt, task.completedAt, now);
  const badge = (deadline === "DUE_SOON" || deadline === "OVERDUE") && (
    <DeadlineBadge
      deadlineAt={task.deadlineAt}
      completedAt={task.completedAt}
      now={now}
      t={t}
      locale={locale}
    />
  );
  return (
    <li ref={dropRef} data-over={isDropTarget}>
      <article
        ref={dragRef}
        className="kanban-card"
        data-dragging={isDragging}
        data-draggable={task.canEdit && !locked}
        title={task.canEdit ? t.taskCardHint : task.title}
        onClick={(event) => {
          if (
            isDragging ||
            (event.target instanceof Element &&
              event.target.closest("button, select, input, a"))
          )
            return;
          onOpen(
            task.id,
            event.currentTarget.querySelector<HTMLButtonElement>(
              ".kanban-card-title > button",
            ) ?? event.currentTarget,
          );
        }}
      >
        <div className="kanban-card-title">
          <button
            type="button"
            id={`kanban-task-${task.id}`}
            title={task.title}
            onClick={(event) => {
              if (!isDragging) onOpen(task.id, event.currentTarget);
            }}
          >
            {task.title}
          </button>
          <div className="kanban-card-tools">
            {task.canManage && !task.deletedAt && (
              <button
                type="button"
                className="kanban-delete"
                disabled={locked}
                title={t.deleteTask}
                aria-label={`${t.deleteTask}: ${task.title}`}
                onClick={() => onDelete(task)}
              >
                <Trash2 size={16} />
              </button>
            )}
            {task.canEdit && (
              <button
                type="button"
                className="kanban-handle"
                ref={handleRef}
                disabled={locked}
                title={t.dragTask}
                aria-label={`${t.dragTask}: ${task.title}`}
              >
                <GripVertical size={17} />
              </button>
            )}
          </div>
        </div>
        <div className="kanban-card-meta">
          <PriorityIndicator
            priority={task.priority}
            label={t[task.priority as keyof CoreText] ?? task.priority}
          />
          {task.dueAt && (
            <span
              className={
                (task.deadlineAt ? deadline === "OVERDUE" : task.overdue)
                  ? "task-overdue"
                  : ""
              }
            >
              {task.deadlineAt
                ? formatDeadline(task.deadlineAt, locale)
                : displayDate(task.dueAt, locale)}
            </span>
          )}
          {task.progress > 0 && <span>{task.progress}%</span>}
        </div>
        {task.labels.length > 0 && (
          <div className="task-row-labels">
            {task.labels.map(({ label }) => (
              <span key={label.id} className="task-label">
                <i style={{ backgroundColor: label.color }} />
                {label.name}
              </span>
            ))}
          </div>
        )}
        {(task.assignees.length > 0 || badge) && (
          <div className="kanban-card-people">
            {task.assignees.length > 0 && (
              <AvatarGroup
                names={task.assignees.map((a) => a.member.membership.user.name)}
                users={task.assignees.map((a) => a.member.membership.user)}
                workspaceId={task.workspaceId}
              />
            )}
            {badge}
          </div>
        )}
        {actions}
      </article>
    </li>
  );
}
function Column({
  status,
  title,
  children,
  footer,
}: {
  status: WorkflowStatus;
  title: string;
  children: ReactNode;
  footer: ReactNode;
}) {
  const { ref: dropRef, isDropTarget } = useDroppable({
    id: "column:" + status.id,
  });
  return (
    <section
      className="kanban-column"
      ref={dropRef}
      aria-label={title}
      data-over={isDropTarget}
    >
      <h3>
        <i style={{ backgroundColor: status.color }} />
        {title}
      </h3>
      <ul>{children}</ul>
      {footer}
    </section>
  );
}
export function KanbanBoard({
  statuses,
  tasks,
  locked,
  locale,
  t,
  onOpen,
  onMove,
  onDelete,
  columns,
  onPage,
  onCreate,
}: {
  statuses: WorkflowStatus[];
  columns: Record<
    string,
    {
      total: number;
      page: number;
      pending: boolean;
      error?: unknown;
      retry: () => void;
    }
  >;
  onPage: (id: string, page: number) => void;
  onCreate?: (id: string) => void;
  tasks: TaskSummary[];
  locked: boolean;
  locale: "vi" | "en";
  t: CoreText;
  onOpen: (id: string, opener: HTMLElement) => void;
  onDelete: (task: TaskSummary) => void;
  onMove: (
    task: TaskSummary,
    status: WorkflowStatus,
    anchor?: TaskSummary,
  ) => void;
}) {
  const dragged = useRef(false);
  // The card as the user saw it when the drag began: a refresh during the drag
  // must surface as a conflict, not silently overwrite the newer change.
  const grabbed = useRef<TaskSummary | null>(null);
  const now = useDeadlineClock(
    tasks.map((task) => task.deadlineAt),
    tasks[0]?.workspaceId ?? "",
  );
  return (
    <DragDropProvider
      onDragStart={(event) => {
        dragged.current = true;
        grabbed.current =
          tasks.find((item) => item.id === event.operation.source?.id) ?? null;
      }}
      sensors={[
        PointerSensor.configure({
          activatorElements: (source) => [source.element],
          activationConstraints: (event, source) => {
            const defaults = PointerSensor.defaults.activationConstraints;
            const constraints =
              typeof defaults === "function"
                ? defaults(event, source)
                : defaults;
            // Mouse movement starts dragging; only touch keeps the hold delay.
            return event.pointerType === "mouse"
              ? constraints?.slice(-1)
              : constraints;
          },
          preventActivation: (event, source) => {
            if (
              event.target instanceof Element &&
              event.target.closest(".kanban-card-title > button:first-child")
            )
              return false;
            return (
              PointerSensor.defaults.preventActivation?.(event, source) ?? false
            );
          },
        }),
        KeyboardSensor,
      ]}
      onDragEnd={(event) => {
        if (locked || event.canceled) return;
        const { target } = event.operation;
        const task = grabbed.current;
        if (!task?.canEdit || !target || typeof target.id !== "string") return;
        const anchor = tasks.find((item) => "card:" + item.id === target.id);
        if (anchor?.id === task.id) return;
        const status = statuses.find(
          (item) =>
            "column:" + item.id === target.id ||
            anchor?.workflowStatusId === item.id,
        );
        if (status) onMove(task, status, anchor);
      }}
    >
      <div
        className="kanban-board"
        onPointerDownCapture={() => {
          dragged.current = false;
        }}
        onClickCapture={(event) => {
          if (dragged.current && event.detail > 0) {
            event.preventDefault();
            event.stopPropagation();
            dragged.current = false;
          }
        }}
        tabIndex={0}
        role="region"
        aria-label={t.kanban}
      >
        {statuses.map((status) => {
          const items = tasks.filter(
            (task) => task.workflowStatusId === status.id,
          );
          const column = columns[status.id]!;
          const title = workflowName(status, t);
          return (
            <Column
              key={status.id}
              status={status}
              title={
                column.pending || column.error
                  ? title
                  : `${title} · ${column.total}`
              }
              footer={
                <div className="kanban-column-actions">
                  {column.pending ? (
                    <p role="status">{t.loading}</p>
                  ) : column.error ? (
                    <p role="alert">
                      {message(t, column.error)}{" "}
                      <button type="button" onClick={column.retry}>
                        {t.retry}
                      </button>
                    </p>
                  ) : (
                    items.length === 0 && <p>{t.empty}</p>
                  )}
                  {onCreate && status.category === "TODO" && (
                    <button
                      type="button"
                      disabled={locked}
                      onClick={() => onCreate(status.id)}
                      aria-label={`${t.newTask}: ${title}`}
                    >
                      + {t.newTask}
                    </button>
                  )}
                  {(column.page > 1 || column.total > column.page * 20) && (
                    <div className="task-order">
                      <button
                        type="button"
                        disabled={column.pending || column.page <= 1}
                        onClick={() => onPage(status.id, column.page - 1)}
                      >
                        {t.previous}
                      </button>
                      <button
                        type="button"
                        disabled={
                          column.pending || column.total <= column.page * 20
                        }
                        onClick={() => onPage(status.id, column.page + 1)}
                      >
                        {t.next}
                      </button>
                    </div>
                  )}
                </div>
              }
            >
              {items.map((task, index) => (
                <Card
                  key={task.id}
                  task={task}
                  locked={locked}
                  locale={locale}
                  now={now}
                  t={t}
                  onOpen={onOpen}
                  onDelete={onDelete}
                  actions={
                    task.canEdit && (
                      <div className="kanban-card-actions">
                        <select
                          aria-label={`${t.dragTask}: ${task.title}`}
                          disabled={locked}
                          value={task.workflowStatusId}
                          onChange={(event) => {
                            const target = statuses.find(
                              (item) => item.id === event.target.value,
                            );
                            if (target) onMove(task, target);
                          }}
                        >
                          {statuses
                            .filter(
                              (item) =>
                                item.id === status.id ||
                                ((item.category === task.status ||
                                  (taskTransitions[task.status] ?? []).includes(
                                    item.category,
                                  )) &&
                                  (task.canManage ||
                                    (item.category !== "DONE" &&
                                      task.status !== "DONE"))),
                            )
                            .map((item) => (
                              <option key={item.id} value={item.id}>
                                {workflowName(item, t)}
                              </option>
                            ))}
                        </select>
                        <button
                          type="button"
                          disabled={locked || !items[index - 1]}
                          aria-label={`${t.up}: ${task.title}`}
                          onClick={() => onMove(task, status, items[index - 1])}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          disabled={locked || !items[index + 1]}
                          aria-label={`${t.down}: ${task.title}`}
                          onClick={() => onMove(task, status, items[index + 1])}
                        >
                          ↓
                        </button>
                      </div>
                    )
                  }
                />
              ))}
            </Column>
          );
        })}
      </div>
    </DragDropProvider>
  );
}
