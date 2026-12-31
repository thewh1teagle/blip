import { Check, Copy } from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { useEffect, useState } from "react";
import { PROMPT, REPO } from "./facts";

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
      className="group flex w-full max-w-110 items-center gap-3 rounded-2xl bg-raised p-2 pl-4 text-left ring-1 ring-line transition-shadow hover:ring-soft sm:pl-5"
    >
      <span className="min-w-0 flex-1 text-[.95rem] leading-snug">Set up Blip for me:<span className="block truncate text-soft">{REPO.replace("https://", "")}</span></span>
      <span className="inline-flex h-12 w-26 shrink-0 items-center justify-center gap-2 rounded-xl bg-ink font-medium text-page transition-transform group-active:scale-[.97]">
        <AnimatePresence mode="wait" initial={false}>
          <m.span key={copied ? "done" : "copy"} initial={{ scale: 0.4, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.4, opacity: 0 }} transition={{ duration: 0.12 }}>
            <Icon size={17} aria-hidden />
          </m.span>
        </AnimatePresence>
        <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
      </span>
    </button>
  );
}
