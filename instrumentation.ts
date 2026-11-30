/** Starts loading the engine's data when the server boots, so the first request finds it ready. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { engineData } = await import("./lib/engine/node/engine-data");
  void engineData().catch(() => {});
}
