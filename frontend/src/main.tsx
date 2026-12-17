import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { installEinkNoMotionRuntime } from "./lib/themes";
import "./index.css";

installEinkNoMotionRuntime();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
