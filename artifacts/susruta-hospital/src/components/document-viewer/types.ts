export interface ViewerDocument {
  id: string;
  name: string;
  url: string;
  downloadUrl?: string;
  contentType?: string;
  size?: number;
  uploadedDate?: string;
  category?: string;
}

export function isViewerImage(doc: Pick<ViewerDocument, "name" | "url" | "contentType">): boolean {
  const ct = doc.contentType?.split(";")[0].trim().toLowerCase();
  if (ct) {
    if (ct.startsWith("image/")) return true;
    if (ct === "application/pdf") return false;
  }
  const target = (doc.name || doc.url || "").split("?")[0].toLowerCase();
  return /\.(jpg|jpeg|png|webp|gif|bmp|svg)$/i.test(target);
}

export function isViewerPdf(doc: Pick<ViewerDocument, "name" | "url" | "contentType">): boolean {
  const ct = doc.contentType?.split(";")[0].trim().toLowerCase();
  if (ct) {
    if (ct === "application/pdf") return true;
    if (ct.startsWith("image/")) return false;
  }
  const target = (doc.name || doc.url || "").split("?")[0].toLowerCase();
  return target.endsWith(".pdf");
}
