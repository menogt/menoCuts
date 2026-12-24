/** Lets the page react in between long work. Timers run once a second at most in a hidden tab, messages do not */
export function breathe(): Promise<void> {
  if (typeof document === "undefined" || !document.hidden) return new Promise((r) => setTimeout(r, 0));
  return new Promise((r) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      r();
    };
    port2.postMessage(0);
  });
}
