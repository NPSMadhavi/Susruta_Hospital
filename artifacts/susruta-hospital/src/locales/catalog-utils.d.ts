export interface CatalogManifest {
  modules: readonly string[];
  keyOrder: readonly string[];
}
export function flattenMessages(sections: object): Record<string, string>;
export function assembleCatalog(
  modules: Record<string, object>,
  manifest: CatalogManifest,
): Record<string, string>;
