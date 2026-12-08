import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "./styles.css";
import "./reference.css";
import "./themes.css";
import { App } from "./ui/App";
import { applyTheme, readTheme } from "./ui/theme";

applyTheme(readTheme());
createRoot(document.getElementById("root")!).render(<App />);
