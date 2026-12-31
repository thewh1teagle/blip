import { LazyMotion, MotionConfig, domAnimation } from "motion/react";
import { Agents } from "./agents";
import { CopyPrompt } from "./copy";
import { Demo } from "./demo";
import { REPO } from "./facts";
import { Mark } from "./mark";
import { ThemePicker } from "./theme";

const FACTS = [
  ["Any agent, any script", "If it can run a command, it can ask you. The answer comes back as one line of JSON."],
  ["No answer means no", "Nothing is approved while you are away. Risky commands also need your fingerprint."],
  ["Only you can read it", "Messages are encrypted from your computer to your phone, and never pass through Google push."],
];

export function App() {
  return (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig reducedMotion="user">
        <div className="mx-auto max-w-300 px-5 sm:px-8">
          <header className="flex h-14 lg:h-20 items-center justify-between">
            <a href="./" className="flex items-center gap-2 text-xl font-semibold tracking-tight">
              <Mark className="h-6" /> Blip
            </a>
            <a href={REPO} className="flex h-11 items-center text-soft transition-colors hover:text-ink">GitHub</a>
          </header>

          <main>
            <section className="grid gap-x-16 gap-y-5 pt-2 lg:h-[calc(100svh-6.5rem)] lg:max-h-215 lg:min-h-140 lg:grid-cols-[1fr_1.05fr] lg:pt-0">
              <div className="self-center">
                <h1 className="text-[clamp(2.5rem,5.4vw,4.4rem)] leading-[.98] font-semibold tracking-[-.045em] text-balance">Let your agents ask you.</h1>
                <p className="mt-3 max-w-[34ch] text-[1.05rem] leading-snug text-soft sm:text-xl sm:leading-relaxed lg:mt-6">A question lands on your Android phone. You tap an answer, and the work goes on.</p>
                <p className="mt-5 mb-2.5 text-sm font-medium lg:mt-10">Paste this to your agent</p>
                <CopyPrompt />
                <div className="mt-4 lg:mt-5"><Agents /></div>
              </div>
              <Demo />
            </section>

            <section className="grid gap-x-12 gap-y-10 py-20 sm:py-28 md:grid-cols-3">
              {FACTS.map(([title, text]) => (
                <div key={title}>
                  <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
                  <p className="mt-2 max-w-[38ch] leading-relaxed text-soft">{text}</p>
                </div>
              ))}
            </section>
          </main>

          <footer className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4 border-t border-line py-8 text-sm text-soft">
            <nav aria-label="Footer" className="flex flex-wrap gap-x-6">
              <a className="flex h-11 items-center hover:text-ink" href={REPO}>Source</a>
              <a className="flex h-11 items-center hover:text-ink" href={`${REPO}/releases/latest`}>Download</a>
              <a className="flex h-11 items-center hover:text-ink" href={`${REPO}/blob/main/docs/protocol.md`}>Protocol</a>
              <a className="flex h-11 items-center hover:text-ink" href="llms.txt">llms.txt</a>
            </nav>
            <ThemePicker />
          </footer>
        </div>
      </MotionConfig>
    </LazyMotion>
  );
}
