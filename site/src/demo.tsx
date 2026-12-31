import { Tabs } from "@base-ui/react/tabs";
import { Fingerprint, Pause, Play, RotateCcw } from "lucide-react";
import { AnimatePresence, animate, useMotionValue, useTransform } from "motion/react";
import * as m from "motion/react-m";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { chime } from "./chime";
import { Mark } from "./mark";

const SCENES = [
  { id: "ask", tab: "Ask", text: "Deploy to production?", flags: '--choices "yes,no,other"' },
  { id: "listen", tab: "Listen", text: "Use this as the new sound?", flags: '--audio chime.wav --choices "keep,redo"' },
  { id: "confirm", tab: "Confirm", text: "terraform destroy -target=staging", flags: "--confirm" },
] as const;
type Scene = (typeof SCENES)[number];
type Answer = { choice: string; text: string };

const spring = { type: "spring", stiffness: 380, damping: 26 } as const;
const button = "h-11 flex-1 rounded-xl bg-white/12 px-3 font-medium transition-colors hover:bg-white/20";

export function Demo() {
  const [scene, setScene] = useState<Scene>(SCENES[0]);
  const [run, setRun] = useState(0); // counts notifications; the first one is part of the page
  const [answer, setAnswer] = useState<Answer | null>(null);
  const again = () => { setAnswer(null); setRun((n) => n + 1); };

  return (
    <Tabs.Root
      value={scene.id}
      onValueChange={(id) => { setScene(SCENES.find((s) => s.id === id)!); again(); }}
      className="relative grid overflow-hidden rounded-[2rem] bg-signal text-night lg:h-150 lg:grid-cols-[1.25fr_1fr]"
    >
      <div className="flex min-w-0 flex-col p-5 sm:p-10">
        <Tabs.List aria-label="Examples" className="relative flex gap-1 self-start">
          {SCENES.map((s) => (
            <Tabs.Tab key={s.id} value={s.id} className="z-1 h-11 rounded-full px-4 font-medium transition-colors data-active:text-white sm:px-5">{s.tab}</Tabs.Tab>
          ))}
          <Tabs.Indicator className="absolute top-0 left-0 h-11 w-(--active-tab-width) translate-x-(--active-tab-left) rounded-full bg-night transition-all duration-300 ease-out" />
        </Tabs.List>

        {SCENES.map((s) => (
          <Tabs.Panel key={s.id} value={s.id} className="my-auto pt-8 outline-none lg:pb-8">
            <div className="rounded-2xl bg-night p-5 font-mono text-sm leading-relaxed text-white sm:p-8 sm:text-lg sm:leading-relaxed">
              <p className="[overflow-wrap:anywhere]"><span className="text-white/45 select-none">$ </span>blip <span className="text-signal">"{s.text}"</span> {s.flags.split(" ").map((f) => <span key={f} className="inline-block text-white/65">{f}&nbsp;</span>)}</p>
              <div className="mt-4 flex h-7 items-center justify-between gap-4" aria-live="polite">
                {answer ? (
                  <>
                    <m.span className="truncate" initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }}>{JSON.stringify(answer)}</m.span>
                    <button type="button" onClick={again} aria-label="Send it again" className="-m-2 grid size-11 shrink-0 place-items-center rounded-full text-white/65 hover:text-white"><RotateCcw size={16} aria-hidden /></button>
                  </>
                ) : (
                  <span className="flex items-center gap-2 text-white/55"><span className="size-1.5 animate-pulse rounded-full bg-signal motion-reduce:animate-none" />waiting for you</span>
                )}
              </div>
            </div>
          </Tabs.Panel>
        ))}
      </div>

      <div className="flex justify-center px-5 lg:items-end lg:px-0 lg:pr-10">
        <div className="h-90 w-full max-w-90 rounded-t-[3rem] bg-night p-2.5 pb-0 lg:h-130">
          <div className="relative h-full overflow-hidden rounded-t-[2.5rem] bg-[#0f4a48] px-3 text-white">
            <div className="mx-auto mt-3 size-3 rounded-full bg-night" aria-hidden />
            <p className="mt-7 text-center text-7xl font-medium tracking-tighter tabular-nums lg:mt-10" aria-hidden>10:24</p>
            <div className="mt-7 lg:mt-10">
              <AnimatePresence mode="wait" initial={false}>
                {!answer && (
                  <m.div
                    key={run}
                    className={run === 0 ? "arrive" : ""}
                    initial={{ opacity: 0, y: -48, scale: 0.94 }}
                    animate={{ opacity: 1, y: 0, scale: 1, transition: spring }}
                    exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.15 } }}
                  >
                    <Notification scene={scene} onAnswer={(choice, text = "") => setAnswer({ choice, text })} />
                  </m.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </div>
      </div>
    </Tabs.Root>
  );
}

type OnAnswer = (choice: string, text?: string) => void;

function Notification({ scene, onAnswer }: { scene: Scene; onAnswer: OnAnswer }) {
  return (
    <div role="group" aria-label="Notification on the phone" className="rounded-3xl bg-night p-4">
      <p className="flex items-center gap-2 text-sm text-white/65">
        <span className="grid size-5 place-items-center rounded-md bg-signal text-night"><Mark className="h-3" /></span>Blip
      </p>
      {scene.id === "ask" && <Ask text={scene.text} onAnswer={onAnswer} />}
      {scene.id === "listen" && <Listen text={scene.text} onAnswer={onAnswer} />}
      {scene.id === "confirm" && <Confirm text={scene.text} onAnswer={onAnswer} />}
    </div>
  );
}

const Question = ({ children }: { children: ReactNode }) => <p className="mt-2.5 text-[1.05rem] font-medium">{children}</p>;

function Ask({ text, onAnswer }: { text: string; onAnswer: OnAnswer }) {
  const [other, setOther] = useState(false);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const reply = String(new FormData(e.currentTarget).get("reply")).trim();
    if (reply) onAnswer("other", reply);
  };
  return (
    <>
      <Question>{text}</Question>
      {other ? (
        <form onSubmit={submit} className="mt-4 flex gap-2">
          <input autoFocus name="reply" autoComplete="off" maxLength={60} aria-label="Your answer" placeholder="After lunch" className="h-11 min-w-0 flex-2 rounded-xl bg-white/12 px-3.5 text-base placeholder:text-white/45" />
          <button className="h-11 flex-1 rounded-xl bg-signal px-3 font-medium text-night">Send</button>
        </form>
      ) : (
        <div className="mt-4 flex gap-2">
          <button type="button" className={button} onClick={() => onAnswer("yes")}>Yes</button>
          <button type="button" className={button} onClick={() => onAnswer("no")}>No</button>
          <button type="button" className={button} onClick={() => setOther(true)}>Other</button>
        </div>
      )}
    </>
  );
}

const BARS = Array.from({ length: 30 }, (_, i) => 0.2 + 0.8 * Math.abs(Math.sin(i * 0.9) * Math.exp(-(i % 10) / 7)));

function Listen({ text, onAnswer }: { text: string; onAnswer: OnAnswer }) {
  const [playing, setPlaying] = useState(false);
  const stop = useRef(() => {});
  useEffect(() => () => stop.current(), []);
  const toggle = () => {
    if (playing) { stop.current(); setPlaying(false); return; }
    stop.current = chime(() => setPlaying(false));
    setPlaying(true);
  };
  const Icon = playing ? Pause : Play;
  return (
    <>
      <Question>{text}</Question>
      <div className="mt-3 flex items-center gap-3">
        <button type="button" onClick={toggle} aria-label={playing ? "Stop" : "Play the sound"} className="grid size-11 shrink-0 place-items-center rounded-full bg-signal text-night"><Icon size={18} fill="currentColor" aria-hidden /></button>
        <div className="flex h-9 flex-1 items-center justify-between" aria-hidden>
          {BARS.map((h, i) => (
            <m.span key={i} className="w-[3px] rounded-full bg-white" style={{ height: `${h * 100}%` }} initial={false} animate={{ opacity: playing ? 1 : 0.35 }} transition={{ duration: 0.1, delay: playing ? i * 0.055 : 0 }} />
          ))}
        </div>
      </div>
      <div className="mt-4 flex gap-2">
        <button type="button" className={button} onClick={() => onAnswer("keep")}>Keep</button>
        <button type="button" className={button} onClick={() => onAnswer("redo")}>Redo</button>
      </div>
    </>
  );
}

function Confirm({ text, onAnswer }: { text: string; onAnswer: OnAnswer }) {
  const held = useMotionValue(0);
  const ink = useTransform(held, [0.3, 0.6], ["#ffffff", "#16181d"]); // stays readable while the yellow passes under it
  const run = useRef<{ stop(): void } | null>(null);
  const press = () => { run.current?.stop(); run.current = animate(held, 1, { duration: 0.8, ease: "linear", onComplete: () => onAnswer("yes") }); };
  const release = () => { if (held.get() < 1) { run.current?.stop(); run.current = animate(held, 0, { duration: 0.2 }); } };
  useEffect(() => () => run.current?.stop(), []);
  return (
    <>
      <Question>Run this command?</Question>
      <p className="mt-2 rounded-xl bg-white/8 px-3 py-2.5 font-mono text-[.8rem] [overflow-wrap:anywhere]">{text}</p>
      <div className="mt-4 flex items-center gap-2">
        <button type="button" className={button} onClick={() => onAnswer("no")}>No</button>
        <button
          type="button"
          className="relative flex h-11 flex-2 touch-none items-center justify-center gap-2 overflow-hidden rounded-xl bg-white/12 font-medium select-none"
          onPointerDown={press} onPointerUp={release} onPointerLeave={release} onPointerCancel={release}
          onKeyDown={(e) => { if (!e.repeat && (e.key === "Enter" || e.key === " ")) press(); }} onKeyUp={release}
          onContextMenu={(e) => e.preventDefault()}
        >
          <m.span className="absolute inset-0 origin-left bg-signal" style={{ scaleX: held }} aria-hidden />
          <m.span className="relative flex items-center gap-2" style={{ color: ink }}><Fingerprint size={18} aria-hidden /> Hold to approve</m.span>
        </button>
      </div>
    </>
  );
}
