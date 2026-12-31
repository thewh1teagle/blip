import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import qrcode from "qrcode-generator";

const MARGIN = 4; // modules, as the QR standard asks

/** Rows of modules with the margin, true is dark. */
function modules(text: string): boolean[][] {
  const qr = qrcode(0, "L");
  qr.addData(text, "Byte");
  qr.make();
  const size = qr.getModuleCount();
  const inside = (n: number) => n >= 0 && n < size;
  const range = Array.from({ length: size + 2 * MARGIN }, (_, i) => i - MARGIN);
  return range.map((y) => range.map((x) => inside(x) && inside(y) && qr.isDark(y, x)));
}

/** Two rows per line, black on white whatever the colours of the terminal are. */
export function terminalQr(text: string): string {
  const rows = modules(text);
  const lines: string[] = [];
  for (let y = 0; y < rows.length; y += 2) {
    const line = rows[y].map((top, x) => (top ? (rows[y + 1]?.[x] ? "█" : "▀") : rows[y + 1]?.[x] ? "▄" : " "));
    lines.push(`\x1b[30;107m${line.join("")}\x1b[0m`);
  }
  return lines.join("\n");
}

export function pngQr(text: string, scale = 8): Buffer {
  const rows = modules(text);
  const size = rows.length * scale;
  const pixels = Buffer.alloc((size + 1) * size, 0xff);
  for (let y = 0; y < size; y++) {
    pixels[y * (size + 1)] = 0; // no filter
    for (let x = 0; x < size; x++) if (rows[Math.floor(y / scale)][Math.floor(x / scale)]) pixels[y * (size + 1) + 1 + x] = 0;
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bits per pixel, grayscale
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
}

/** Writes the QR to a file that only this user can read. */
export function writeQr(text: string): string {
  const file = join(mkdtempSync(join(tmpdir(), "blip-pair-")), "blip-qr.png");
  writeFileSync(file, pngQr(text), { mode: 0o600, flag: "wx" });
  return file;
}

/** Tries to show a file on this computer's screen. */
export async function openFile(file: string, env = process.env): Promise<boolean> {
  if (env.BLIP_NO_OPEN) return false;
  if (process.platform !== "darwin" && !env.DISPLAY && !env.WAYLAND_DISPLAY) return false;
  const viewer = spawn(process.platform === "darwin" ? "open" : "xdg-open", [file], { stdio: "ignore", detached: true });
  viewer.unref();
  return new Promise((done) => {
    const timer = setTimeout(() => done(true), 3000); // some viewers stay in the foreground
    const end = (ok: boolean) => {
      clearTimeout(timer);
      done(ok);
    };
    viewer.on("error", () => end(false));
    viewer.on("exit", (code) => end(code === 0));
  });
}
