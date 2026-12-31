import { Check, Copy } from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { useEffect, useState } from "react";
import { PROMPT } from "./facts";

export function CopyPrompt() {
  const [copied, setCopied] = useState(0);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(0), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  const Icon = copied ? Check : Copy;

  return (
    <button
      type="button"
      onClick={() => navigator.clipboard.writeText(PROMPT).then(() => setCopied(Date.now()), () => prompt("Copy this:", PROMPT))}
      className="inline-flex h-13 items-center gap-3 rounded-full bg-ink pr-7 pl-6 font-medium text-page transition-transform active:scale-[.98]"
    >
      <AnimatePresence mode="wait" initial={false}>
        <m.span key={copied ? "done" : "copy"} initial={{ scale: 0.4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.4, opacity: 0 }} transition={{ duration: 0.12 }}>
          <Icon size={18} aria-hidden />
        </m.span>
      </AnimatePresence>
      <span aria-live="polite">{copied ? "Paste it to your agent" : "Copy prompt for your agent"}</span>
    </button>
  );
}
