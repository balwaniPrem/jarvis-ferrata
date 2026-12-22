/** The caller validates the active prompt before accepting confirmation. Everything that changes the desktop still needs a model plan. */
export function voiceControl(text: string) {
  const words = text.trim().replace(/^((hey )?jarvis[, ]+)?/i, "").replace(/[.!?]+$/, "").trim();
  if (/^(stop|stop now|stop it|cancel|cancel that|that['’]?s enough|never mind|nevermind)$/i.test(words)) return "stop";
  if (/^(repeat (that|the question)|say that again)$/i.test(words)) return "repeat";
  if (/^(pause|pause it|pause that|hold on|wait)$/i.test(words)) return "pause";
  if (/^(confirm|continue|go ahead|resume)$/i.test(words)) return "confirm";
  if (/^(no|deny|not now|don't|do not allow)$/i.test(words)) return "deny";
  return "request";
}
