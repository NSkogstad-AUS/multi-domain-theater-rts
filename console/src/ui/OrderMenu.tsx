import { useEffect, useRef } from "react";
import type { Choice } from "../simulation/orders";

/** In-view right-click menu at the click point; Esc or a click elsewhere closes it. */
export function OrderMenu({
  x,
  y,
  title,
  choices,
  onChoose,
  onClose,
}: {
  x: number;
  y: number;
  title: string;
  choices: Choice[];
  onChoose: (c: Choice) => void;
  onClose: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  // World frames re-render the parent many times a second: keep the latest
  // onClose without re-running the effect (which would steal focus).
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onClose = () => close.current();
    menu.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const away = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", key, true);
    };
  }, []);
  // Keep the menu inside the window.
  const left = Math.min(x, window.innerWidth - 260),
    top = Math.min(y, window.innerHeight - 40 - 34 * choices.length);
  return (
    <div
      ref={menu}
      className="order-menu"
      role="menu"
      aria-label={`Orders: ${title}`}
      style={{ left, top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="order-menu-title">{title}</div>
      {choices.map((c) => (
        <button
          key={c.label}
          role="menuitem"
          disabled={!!c.disabled}
          title={c.disabled}
          onClick={() => onChoose(c)}
        >
          <span>{c.label}</span>
          {c.disabled && <small>{c.disabled}</small>}
        </button>
      ))}
    </div>
  );
}
