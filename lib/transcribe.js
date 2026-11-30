const MODEL = "openai/gpt-4o-mini-transcribe";

export async function transcribeAudio(audio, mediaType) {
  if (typeof globalThis.__spielbergTranscribe === "function") {
    return globalThis.__spielbergTranscribe(audio, mediaType);
  }
  let ai;
  try {
    ai = await import("ai");
  } catch {
    const error = new Error("Transcription isn't available.");
    error.code = "unavailable";
    throw error;
  }
  const transcribe = ai.transcribe || ai.experimental_transcribe;
  if (typeof transcribe !== "function") {
    const error = new Error("Transcription isn't available.");
    error.code = "unavailable";
    throw error;
  }
  const result = await transcribe({
    model: MODEL,
    audio,
  });
  return typeof result?.text === "string" ? result.text : "";
}
