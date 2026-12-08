import { ChevronDown, ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";

// Collapsed titles survive switching between assets for this session.
const collapsed = new Set<string>([
  "Platform profile",
  "Terrain and map scale",
  "Details & sources",
]);

/** Inspector section with a disclosure header; `aside` stays clickable. */
export function Section({
  title,
  aside,
  className = "",
  children,
}: {
  title: string;
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(!collapsed.has(title));
  const toggle = () => {
    if (open) collapsed.add(title);
    else collapsed.delete(title);
    setOpen(!open);
  };
  return (
    <section className={`inspector-section ${className}`}>
      <div className="section-label">
        <button
          type="button"
          className="section-toggle"
          aria-expanded={open}
          onClick={toggle}
        >
          {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          <h3>{title}</h3>
        </button>
        {open && aside}
      </div>
      {open && children}
    </section>
  );
}
