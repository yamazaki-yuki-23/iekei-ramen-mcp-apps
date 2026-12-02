import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { FeedbackApp } from "./FeedbackApp";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <FeedbackApp />
  </StrictMode>,
);
