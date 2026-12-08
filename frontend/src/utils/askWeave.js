// Opens the Weave AI assistant with a question typed into its message box. Nothing is sent automatically: the user
// reviews the text and presses Send. Only the given text is passed; no records or files are attached.
export function askWeave(question) {
  window.dispatchEvent(new CustomEvent('trustweave:ask-weave', { detail: { question } }));
}
