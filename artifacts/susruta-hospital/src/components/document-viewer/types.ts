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
  if (doc.contentType && doc.contentType.startsWith("image/")) return true;
  const target = (doc.name || doc.url || "").split("?")[0].toLowerCase();
  return /\.(jpg|jpeg|png|webp|gif|bmp|svg)$/i.test(target);
}

export function isViewerPdf(doc: Pick<ViewerDocument, "name" | "url" | "contentType">): boolean {
  if (doc.contentType === "application/pdf") return true;
  const target = (doc.name || doc.url || "").split("?")[0].toLowerCase();
  return target.endsWith(".pdf");
}
