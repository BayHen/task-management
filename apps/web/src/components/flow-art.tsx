/** Abstract brand artwork. Not task data or a preview of an unimplemented feature. */
export function FlowArt({ compact = false }: { compact?: boolean }) {
  return (
    <div
      className={compact ? "flow-art flow-art-compact" : "flow-art"}
      aria-hidden="true"
    >
      <span className="flow-loop loop-back" />
      <span className="flow-loop loop-front" />
      <span className="flow-sphere" />
    </div>
  );
}
