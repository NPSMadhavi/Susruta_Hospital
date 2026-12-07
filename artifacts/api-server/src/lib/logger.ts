type LogLevel = "INFO" | "WARN" | "ERROR" | "DEBUG";

const sensitiveKey = /(name|email|phone|mobile|address|patient|appointment|prescription|condition|password|token|cookie|authorization|secret|api.?key|credential|payment|body|query|params)/i;
const redactText = (value: string) => {
  if (/failed query:\s*[\s\S]*(?:select|insert|update|delete|create|alter)\b/i.test(value)) return "[database query failed]";
  return value
  .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[REDACTED_EMAIL]")
  .replace(/\b(?:\+?\d[\d\s().-]{7,}\d)\b/g, "[REDACTED_PHONE]")
  .replace(/(Bearer\s+)\S+/gi, "$1[REDACTED]")
  .replace(/((?:password|token|secret|authorization|cookie|api[_-]?key)\s*[=:]\s*)[^\s,;]+/gi, "$1[REDACTED]");
};

function sanitize(value: unknown, key = ""): unknown {
  if (sensitiveKey.test(key)) return "[REDACTED]";
  if (value instanceof Error) {
    const error = value as Error & { code?: string };
    return { name: error.name, ...(error.code ? { code: redactText(error.code) } : {}), message: /failed query:/i.test(error.message) ? "[database query failed]" : redactText(error.message) };
  }
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map((item) => sanitize(item));
  if (value && typeof value === "object") return Object.fromEntries(
    Object.entries(value).map(([childKey, child]) => [childKey, sanitize(child, childKey)]),
  );
  return value;
}

export function log(level: LogLevel, event: string, details?: unknown) {
  if (level === "DEBUG" && process.env.NODE_ENV === "production") return;
  const record = { timestamp: new Date().toISOString(), level, event: redactText(event), ...(details === undefined ? {} : { details: sanitize(details) }) };
  const output = JSON.stringify(record);
  if (level === "ERROR") process.stderr.write(`${output}\n`);
  else process.stdout.write(`${output}\n`);
}

export const logger = {
  info: (event: string, details?: unknown) => log("INFO", event, details),
  warn: (event: string, details?: unknown) => log("WARN", event, details),
  error: (event: string, details?: unknown) => log("ERROR", event, details),
  debug: (event: string, details?: unknown) => log("DEBUG", event, details),
};

// Route all legacy console calls through the same redaction and structured output.
const originalWrite = process.stdout.write.bind(process.stdout);
const originalErrorWrite = process.stderr.write.bind(process.stderr);
let writingLog = false;
function installConsoleBridge() {
  const emit = (level: LogLevel, args: unknown[]) => {
    if (level === "DEBUG" && process.env.NODE_ENV === "production") return;
    if (writingLog) return;
    writingLog = true;
    try {
      const safe = args.map((arg) => sanitize(arg));
      const event = safe.map((arg) => typeof arg === "string" ? arg : JSON.stringify(arg)).join(" ").slice(0, 2000);
      const output = JSON.stringify({ timestamp: new Date().toISOString(), level, event });
      (level === "ERROR" ? originalErrorWrite : originalWrite)(`${output}\n`);
    } finally { writingLog = false; }
  };
  console.log = (...args) => emit("INFO", args);
  console.info = (...args) => emit("INFO", args);
  console.warn = (...args) => emit("WARN", args);
  console.error = (...args) => emit("ERROR", args);
  console.debug = (...args) => emit("DEBUG", args);
}
installConsoleBridge();
