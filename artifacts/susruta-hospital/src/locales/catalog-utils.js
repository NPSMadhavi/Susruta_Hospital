/**
 * Sections organize files for editors; leaf IDs remain the application's
 * existing translation keys. No namespace is added to a message ID at runtime.
 */
export function flattenMessages(sections) {
  const messages = {};
  function visit(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Translation sections must be JSON objects");
    }
    for (const [key, child] of Object.entries(value)) {
      if (typeof child === "string") {
        if (!key.trim()) throw new Error("Expected a nonempty translation ID");
        if (Object.hasOwn(messages, key)) throw new Error(`Duplicate translation ID: ${key}`);
        messages[key] = child;
      } else {
        visit(child);
      }
    }
  }
  visit(sections);
  return messages;
}

/** Preserve historical enumeration order for source-text/template reverse lookups. */
export function assembleCatalog(modules, manifest) {
  if (Object.keys(modules).length !== manifest.modules.length) {
    throw new Error("Translation module list does not match the manifest");
  }
  const collected = {};
  for (const name of manifest.modules) {
    if (!Object.hasOwn(modules, name)) throw new Error(`Missing translation module: ${name}`);
    for (const [key, value] of Object.entries(flattenMessages(modules[name]))) {
      if (Object.hasOwn(collected, key)) throw new Error(`Duplicate translation ID: ${key}`);
      collected[key] = value;
    }
  }
  const result = {};
  for (const key of manifest.keyOrder) {
    if (Object.hasOwn(result, key)) throw new Error(`Duplicate manifest translation ID: ${key}`);
    if (!Object.hasOwn(collected, key)) throw new Error(`Missing translation ID: ${key}`);
    result[key] = collected[key];
  }
  if (Object.keys(collected).length !== manifest.keyOrder.length) {
    throw new Error("Add new translation IDs to manifest.keyOrder");
  }
  return result;
}
