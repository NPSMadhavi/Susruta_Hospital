import { ViewerDocument, isViewerImage, isViewerPdf } from "./types";

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function createHiddenPrintFrame(): HTMLIFrameElement {
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.style.opacity = "0";
  iframe.style.pointerEvents = "none";
  document.body.appendChild(iframe);
  return iframe;
}

/**
 * Fetches and prints a PDF or image (JPG, JPEG, PNG) ViewerDocument.
 * Images are fitted cleanly to the printable page without cropping.
 */
export async function printViewerDocument(doc: ViewerDocument): Promise<void> {
  if (!doc.url) return;

  const res = await fetch(doc.url, { credentials: "include" });
  if (!res.ok) {
    throw new Error("Unable to load document for printing.");
  }

  const blob = await res.blob();
  const serverType = (blob.type || res.headers.get("content-type") || "")
    .split(";")[0]
    .trim()
    .toLowerCase();

  const resolvedDoc: ViewerDocument =
    serverType && (serverType === "application/pdf" || serverType.startsWith("image/"))
      ? { ...doc, contentType: serverType }
      : doc;

  const isImg = isViewerImage(resolvedDoc);
  const isPdf = !isImg && isViewerPdf(resolvedDoc);

  if (!isImg && !isPdf) {
    throw new Error("Printing is supported for PDF, JPG, JPEG, and PNG files.");
  }

  const objectUrl = URL.createObjectURL(
    isPdf && blob.type !== "application/pdf"
      ? new Blob([blob], { type: "application/pdf" })
      : blob
  );

  const iframe = createHiddenPrintFrame();
  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    setTimeout(() => {
      iframe.remove();
      URL.revokeObjectURL(objectUrl);
    }, 1000);
  };

  if (isImg) {
    await new Promise<void>((resolve, reject) => {
      const html = `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(doc.name || "Print Document")}</title>
    <style>
      @page { margin: 10mm; }
      html, body {
        margin: 0;
        padding: 0;
        width: 100%;
        height: 100%;
        display: flex;
        align-items: center;
        justify-content: center;
        background: #ffffff;
      }
      img {
        max-width: 100%;
        max-height: 100vh;
        width: auto;
        height: auto;
        object-fit: contain;
        display: block;
        page-break-inside: avoid;
      }
    </style>
  </head>
  <body>
    <img id="print-img" src="${objectUrl}" alt="" />
  </body>
</html>`;

      iframe.onload = () => {
        const win = iframe.contentWindow;
        const img = win?.document.getElementById("print-img") as HTMLImageElement | null;
        if (!win || !img) {
          cleanup();
          reject(new Error("Unable to prepare image for printing."));
          return;
        }

        const triggerPrint = () => {
          win.addEventListener("afterprint", cleanup, { once: true });
          setTimeout(cleanup, 60_000);
          win.focus();
          win.print();
          resolve();
        };

        if (img.complete && img.naturalWidth > 0) {
          triggerPrint();
        } else {
          img.onload = triggerPrint;
          img.onerror = () => {
            cleanup();
            reject(new Error("Unable to load image for printing."));
          };
        }
      };

      iframe.srcdoc = html;
    });
    return;
  }

  // PDF printing
  await new Promise<void>((resolve) => {
    iframe.onload = () => {
      const win = iframe.contentWindow;
      if (win) {
        win.addEventListener("afterprint", cleanup, { once: true });
        setTimeout(cleanup, 60_000);
        try {
          win.focus();
          win.print();
          resolve();
          return;
        } catch {
          // Fallback to opening PDF in a new tab if embedded PDF print is blocked
        }
      }
      cleanup();
      window.open(objectUrl, "_blank", "noopener");
      resolve();
    };
    iframe.src = objectUrl;
  });
}
