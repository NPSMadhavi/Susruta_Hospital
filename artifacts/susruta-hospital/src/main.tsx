import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { installApiDiagnostics } from "./lib/api-fetch";

installApiDiagnostics();
createRoot(document.getElementById("root")!).render(<App />);
