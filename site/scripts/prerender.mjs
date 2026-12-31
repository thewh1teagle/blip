// Puts the finished page into index.html, so that it can be read without JavaScript.
import { readFile, rm, writeFile } from "node:fs/promises";
import { render } from "../.ssr/server.js";
const html = await readFile("dist/index.html", "utf8");
if (!html.includes("<!--app-->")) throw new Error("index.html has no <!--app--> mark");
await writeFile("dist/index.html", html.replace("<!--app-->", () => render()));
await rm(".ssr", { recursive: true });
