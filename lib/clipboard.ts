export interface ClipboardDocumentLike {
  body?: {
    appendChild: (node: HTMLTextAreaElement) => unknown;
    removeChild: (node: HTMLTextAreaElement) => unknown;
  } | null;
  createElement?: (tagName: "textarea") => HTMLTextAreaElement;
  execCommand?: (commandId: string) => boolean;
}

export interface ClipboardCopyDeps {
  clipboard?: Pick<Clipboard, "writeText"> | null;
  document?: ClipboardDocumentLike | null;
}

export interface ClipboardCopyResult {
  copied: boolean;
  method: "clipboard" | "execCommand" | "manual";
}

/**
 * Attempts to copy plain text to the system clipboard using the Clipboard API,
 * falling back to `document.execCommand("copy")` when available.
 * Returns `{ copied: false, method: "manual" }` if automated copying fails so
 * the caller can expose a manual-copy fallback.
 */
export async function copyTextToClipboard(
  text: string,
  deps?: ClipboardCopyDeps
): Promise<ClipboardCopyResult> {
  const clipboard =
    deps && "clipboard" in deps
      ? deps.clipboard
      : typeof navigator !== "undefined"
        ? navigator.clipboard
        : null;

  if (clipboard && typeof clipboard.writeText === "function") {
    try {
      await clipboard.writeText(text);
      return { copied: true, method: "clipboard" };
    } catch {
      // Fall through to legacy execCommand / manual fallback
    }
  }

  const doc: ClipboardDocumentLike | null | undefined =
    deps && "document" in deps
      ? deps.document
      : typeof document !== "undefined"
        ? (document as unknown as ClipboardDocumentLike)
        : null;

  if (
    doc &&
    doc.body &&
    typeof doc.createElement === "function" &&
    typeof doc.execCommand === "function"
  ) {
    let textarea: HTMLTextAreaElement | null = null;
    try {
      const created = doc.createElement("textarea");
      textarea = created;
      created.value = text;
      created.setAttribute("readonly", "");
      created.style.position = "fixed";
      created.style.top = "0";
      created.style.left = "-9999px";
      created.style.opacity = "0";
      doc.body.appendChild(created);
      created.focus();
      created.select();
      if (typeof created.setSelectionRange === "function") {
        created.setSelectionRange(0, text.length);
      }
      if (doc.execCommand("copy")) {
        return { copied: true, method: "execCommand" };
      }
    } catch {
      // Fall through to manual fallback
    } finally {
      if (textarea) {
        if (textarea.parentNode) {
          textarea.parentNode.removeChild(textarea);
        } else {
          try {
            doc.body.removeChild(textarea);
          } catch {
            // Ignore cleanup failure
          }
        }
      }
    }
  }

  return { copied: false, method: "manual" };
}
