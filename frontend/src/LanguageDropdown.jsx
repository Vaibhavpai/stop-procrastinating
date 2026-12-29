import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, ChevronDown, Globe } from "lucide-react";

export default function LanguageDropdown({ languages = [], value = "en-IN", onChange, disabled = false }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    const onDocClick = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  const current = languages.find((l) => l.code === value) || {
    code: "en-IN",
    name: "English",
    native: "English (India)",
  };

  return (
    <div className="lang-dd" ref={wrapRef}>
      <button
        type="button"
        className={`lang-dd-trigger${open ? " open" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        <Globe size={14} />
        <span className="lang-dd-current">
          {current.name} <small>({current.native})</small>
        </span>
        <ChevronDown
          size={14}
          style={{
            transition: "transform 0.2s ease",
            transform: open ? "rotate(180deg)" : "rotate(0deg)",
          }}
        />
      </button>

      <AnimatePresence>
        {open && (
          <motion.ul
            role="listbox"
            className="lang-dd-menu"
            initial={{ opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.97 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
          >
            {languages.map((l) => {
              const active = l.code === value;
              return (
                <li key={l.code}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={`lang-dd-item${active ? " active" : ""}`}
                    onClick={() => {
                      setOpen(false);
                      if (l.code !== value) onChange(l.code);
                    }}
                  >
                    <span className="lang-dd-names">
                      <strong>{l.name}</strong>
                      <small>{l.native}</small>
                    </span>
                    {active && <Check size={14} strokeWidth={2.8} />}
                  </button>
                </li>
              );
            })}
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  );
}
