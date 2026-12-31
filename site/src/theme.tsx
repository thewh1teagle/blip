import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";

const THEMES = [["system", "System theme", Monitor], ["light", "Light theme", Sun], ["dark", "Dark theme", Moon]] as const;

export function ThemePicker() {
  const [theme, setTheme] = useState("system");
  useEffect(() => setTheme(localStorage.theme ?? "system"), []);

  useEffect(() => {
    const system = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const saved = localStorage.theme;
      document.documentElement.classList.toggle("dark", saved ? saved === "dark" : system.matches);
    };
    apply();
    system.addEventListener("change", apply);
    return () => system.removeEventListener("change", apply);
  }, [theme]);

  const pick = ([next]: string[]) => {
    if (!next) return;
    if (next === "system") localStorage.removeItem("theme");
    else localStorage.theme = next;
    setTheme(next);
  };
  return (
    <ToggleGroup value={[theme]} onValueChange={pick} aria-label="Theme" className="flex rounded-full border border-line p-1">
      {THEMES.map(([id, label, Icon]) => (
        <Toggle key={id} value={id} aria-label={label} className="grid size-9 place-items-center rounded-full text-soft transition-colors hover:text-ink data-pressed:bg-raised data-pressed:text-ink">
          <Icon size={16} aria-hidden />
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
