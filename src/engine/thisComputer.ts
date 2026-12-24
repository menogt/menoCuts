/** Whether the page runs on the computer that serves it, where FFmpeg and the exports folder can be reached */
export const onThisComputer = (): boolean =>
  typeof window !== "undefined" && ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
