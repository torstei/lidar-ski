/**
 * The loading screen over the game while the map downloads and the world is built. The work is
 * synchronous WebAssembly, so each step yields a frame first to let the screen show it.
 */
export function loadingScreen() {
  const el = document.getElementById("loading")!;
  const step = document.getElementById("loading-step")!;
  const bar = document.getElementById("loading-bar")!;
  // Errors thrown at a module's top level reach here as just "Script error.".
  const onError = (e: ErrorEvent) => fail(e.error?.message ?? "the page hit an error");
  const onRejection = (e: PromiseRejectionEvent) => fail(String(e.reason?.message ?? e.reason));
  addEventListener("error", onError);
  addEventListener("unhandledrejection", onRejection);

  function fail(why: string) {
    // The first failure is the one to report; what follows from it says less.
    if (el.classList.contains("failed")) return;
    el.hidden = false;
    el.classList.add("failed");
    step.textContent = `Something went wrong: ${why}.`;
  }

  return {
    fail,
    title(text: string) {
      document.getElementById("loading-title")!.textContent = text;
    },
    /** Shows `text`, with the bar at `done` (0 … 1) or moving to show work without a measure. */
    async step(text: string, done: number | null) {
      step.textContent = text;
      bar.classList.toggle("busy", done === null);
      bar.style.width = done === null ? "" : `${Math.round(done * 100)}%`;
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    },
    async done() {
      removeEventListener("error", onError);
      removeEventListener("unhandledrejection", onRejection);
      bar.style.width = "100%";
      await new Promise((r) => requestAnimationFrame(r));
      el.classList.add("gone");
      setTimeout(() => (el.hidden = true), 400);
    },
  };
}
