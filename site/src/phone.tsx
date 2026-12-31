import { Camera, Flashlight, Fingerprint } from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import type { ReactNode } from "react";
import wallpaper from "./wallpaper.webp";

/** An Android phone on its lock screen. `children` is the notification, `quiet` means that there is none. */
export const Phone = ({ quiet, children }: { quiet: boolean; children: ReactNode }) => (
  <div className="phone relative h-173 w-80 shrink-0">
    <span className="absolute top-37 -right-[3px] h-12 w-1.5 rounded-r-[3px] bg-linear-to-r from-[#2a2d30] via-[#9da2a7] to-[#4a4e52]" />
    <span className="absolute top-55 -right-[3px] h-24 w-1.5 rounded-r-[3px] bg-linear-to-r from-[#2a2d30] via-[#9da2a7] to-[#4a4e52]" />
    <div className="phone-frame absolute inset-0 rounded-[3.4rem] p-[3.5px]">
      <div className="h-full rounded-[3.2rem] bg-black p-[8.5px] shadow-[inset_0_0_2px_1px_#3b3f43]">
        <div className="relative flex h-full flex-col overflow-hidden rounded-[2.7rem] bg-cover bg-center px-2.5 text-white" style={{ backgroundImage: `url(${wallpaper})` }}>
          <span className="absolute top-3 left-1/2 size-5 -translate-x-1/2 rounded-full bg-[radial-gradient(circle_at_42%_38%,#2b3f5c_0_12%,#0a0f17_30%,#000_62%)]" />
          <StatusBar />
          <div className="relative h-29 shrink-0" aria-hidden>
            <AnimatePresence initial={false}>
              {quiet ? (
                <m.div key="quiet" className="absolute inset-x-0 top-6 text-center" initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8 }} transition={{ duration: 0.25 }}>
                  <p className="font-medium text-white/90">Thu, Jan 1</p>
                  <p className="mt-3 text-[8.4rem] leading-[.84] font-semibold tracking-[-.05em] text-[#d5f0e8] tabular-nums">10<br />24</p>
                </m.div>
              ) : (
                <m.div key="busy" className="absolute top-4 left-3" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>
                  <p className="text-[3.4rem] leading-none font-medium tracking-tight text-[#d5f0e8] tabular-nums">10:24</p>
                  <p className="mt-1.5 text-sm font-medium text-white/90">Thu, Jan 1</p>
                </m.div>
              )}
            </AnimatePresence>
          </div>
          {children}
          <div className="absolute inset-x-5 bottom-7 flex items-end justify-between" aria-hidden>
            <span className="grid size-12 place-items-center rounded-full bg-[#dcefe9] text-[#0b2b28]"><Flashlight size={20} /></span>
            <Fingerprint size={38} strokeWidth={1.5} className="mb-8" />
            <span className="grid size-12 place-items-center rounded-full bg-[#dcefe9] text-[#0b2b28]"><Camera size={20} /></span>
          </div>
          <span className="absolute bottom-2 left-1/2 h-1 w-26 -translate-x-1/2 rounded-full bg-white/90" />
          <span className="pointer-events-none absolute inset-0 bg-[linear-gradient(112deg,rgb(255_255_255/.13),transparent_32%)]" />
        </div>
      </div>
    </div>
  </div>
);

const StatusBar = () => (
  <div className="flex h-11 shrink-0 items-center justify-between px-4 text-[.8rem] font-medium" aria-hidden>
    <span />
    <svg viewBox="0 0 58 16" className="h-3.5" fill="currentColor">
      <path d="M8.5 13.6 1 5.2a11.2 11.2 0 0 1 15 0Z" />
      <path d="M33 2v11.6H21.4Z" />
      <rect x="39" y="2.6" width="16" height="10.4" rx="3.2" opacity=".4" />
      <path d="M42.200 2.600h7.800v10.400h-7.800a3.200 3.200 0 0 1-3.200-3.200v-4a3.200 3.200 0 0 1 3.200-3.200Z" />
      <rect x="55.800" y="5.800" width="1.600" height="4" rx=".8" />
    </svg>
  </div>
);
