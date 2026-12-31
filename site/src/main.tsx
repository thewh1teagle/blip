import { createRoot, hydrateRoot } from "react-dom/client";
import { App } from "./app";
import "./style.css";

const root = document.getElementById("app")!;
if (root.firstElementChild) hydrateRoot(root, <App />);
else createRoot(root).render(<App />);
