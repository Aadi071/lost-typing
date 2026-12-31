// ProseMirror, and the editors that are built on it, such as Tiptap.
export default {
  name: "prosemirror",
  selector: ".ProseMirror[contenteditable=true]",
  async fill(editor, text) {
    await editor.click();
    await editor.page().keyboard.insertText(text);
  },
  read: (editor) => editor.innerText(),
};
