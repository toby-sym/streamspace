export function StreamspaceMark({ className = "size-9" }: { className?: string }) {
  return (
    <img
      aria-hidden="true"
      className={className}
      src="/streamspace-mark.svg"
      alt=""
      draggable={false}
    />
  )
}
